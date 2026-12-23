// Provider-independent AI service: routing per task, privacy gate for book
// content, daily budget, timeouts, retries, concurrency limits, response
// cache, usage logging and JSON validation.
import { and, eq, gte, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { schema, type DB } from '../db/client.js';
import type { Config } from '../config.js';
import { istDate, istToUtc } from '../lib/time.js';
import { anthropicProvider, claudeCliProvider, ollamaProvider, openAiCompatibleProvider, ProviderError, type ChatRequest, type Provider } from './providers.js';

export type Task = 'explain' | 'translate' | 'summarize' | 'newspaper' | 'flashcards' | 'memory' | 'agent';
export const TASKS: Task[] = ['explain', 'translate', 'summarize', 'newspaper', 'flashcards', 'memory', 'agent'];

export interface Route {
  task: Task;
  demo: boolean;
  reason?: string; // why demo mode was chosen
  provider?: Provider;
  model?: string;
  // Tried when the provider fails (e.g. Claude plan limit) — usually local Ollama
  fallback?: Route;
  note?: string; // e.g. "Claude is resting after a plan limit"
}

export interface CallResult {
  text: string;
  provider: string;
  model: string;
}

export class AiUnavailable extends Error {}

// Minimal FIFO semaphore so a CPU-bound local model only runs one request at a time.
class Gate {
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(private readonly limit: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

export class AiService {
  readonly providers = new Map<string, Provider>();
  private gates = new Map<string, Gate>();
  // In-flight work keyed by cache key, so a Kindle "Check again" joins the same request.
  private inflight = new Map<string, Promise<unknown>>();
  private failures = new Map<string, { message: string; at: number }>();
  // Providers resting after a plan limit: name -> until (ms)
  private resting = new Map<string, number>();

  constructor(private readonly db: DB, private readonly cfg: Config, extra: Provider[] = []) {
    if (cfg.OLLAMA_BASE_URL) this.add(ollamaProvider(cfg.OLLAMA_BASE_URL));
    if (cfg.OPENAI_COMPAT_BASE_URL)
      this.add(
        openAiCompatibleProvider({
          label: cfg.OPENAI_COMPAT_LABEL,
          baseUrl: cfg.OPENAI_COMPAT_BASE_URL,
          apiKey: cfg.OPENAI_COMPAT_API_KEY,
          isLocal: cfg.OPENAI_COMPAT_IS_LOCAL,
          priceIn: cfg.OPENAI_COMPAT_PRICE_IN,
          priceOut: cfg.OPENAI_COMPAT_PRICE_OUT,
        }),
      );
    if (cfg.ANTHROPIC_API_KEY)
      this.add(anthropicProvider({ apiKey: cfg.ANTHROPIC_API_KEY, baseUrl: cfg.ANTHROPIC_BASE_URL, priceIn: cfg.ANTHROPIC_PRICE_IN, priceOut: cfg.ANTHROPIC_PRICE_OUT }));
    if (cfg.CLAUDE_BRIDGE_URL && cfg.CLAUDE_BRIDGE_TOKEN)
      this.add(claudeCliProvider({ baseUrl: cfg.CLAUDE_BRIDGE_URL, token: cfg.CLAUDE_BRIDGE_TOKEN, effort: cfg.CLAUDE_BRIDGE_EFFORT, agentEffort: cfg.CLAUDE_BRIDGE_AGENT_EFFORT }));
    for (const p of extra) this.add(p); // tests inject mock providers
  }

  add(p: Provider) {
    this.providers.set(p.name, p);
    this.gates.set(p.name, new Gate(p.maxConcurrent));
  }

  private routeSpec(task: Task): string {
    const map: Record<Task, string> = {
      explain: this.cfg.AI_ROUTE_EXPLAIN,
      translate: this.cfg.AI_ROUTE_TRANSLATE,
      summarize: this.cfg.AI_ROUTE_SUMMARIZE,
      newspaper: this.cfg.AI_ROUTE_NEWSPAPER,
      flashcards: this.cfg.AI_ROUTE_FLASHCARDS,
      memory: this.cfg.AI_ROUTE_MEMORY,
      agent: this.cfg.AI_ROUTE_AGENT,
    };
    return map[task] || this.cfg.AI_ROUTE_DEFAULT;
  }

  // Decide which provider/model serves a task. `bookContent` marks prompts that
  // contain private book text or notes; those stay local unless explicitly allowed.
  route(task: Task, opts: { bookContent: boolean }): Route {
    const primary = this.resolve(task, this.routeSpec(task), opts);
    const fbSpec = this.cfg.AI_ROUTE_FALLBACK;
    // The agent needs web research, which only Claude has: no fallback for it
    if (!fbSpec || fbSpec === this.routeSpec(task) || task === 'agent') return primary;
    const fallback = this.resolve(task, fbSpec, opts);
    if (fallback.demo) return primary;
    if (primary.demo) return { ...fallback, note: primary.reason };
    if (this.isResting(primary.provider!.name)) return { ...fallback, note: `${primary.provider!.name} is resting after a plan limit` };
    return { ...primary, fallback };
  }

  isResting(name: string) {
    const until = this.resting.get(name);
    if (!until) return false;
    if (Date.now() < until) return true;
    this.resting.delete(name);
    return false;
  }

  restingUntil(name: string) {
    return this.isResting(name) ? this.resting.get(name) : undefined;
  }

  private resolve(task: Task, spec: string, opts: { bookContent: boolean }): Route {
    if (!spec || spec === 'demo') return { task, demo: true, reason: 'No AI provider is configured.' };
    const i = spec.indexOf(':');
    const providerName = i < 0 ? spec : spec.slice(0, i);
    const model = i < 0 ? '' : spec.slice(i + 1);
    const provider = this.providers.get(providerName);
    if (!provider) return { task, demo: true, reason: `Provider "${providerName}" is not configured.` };
    if (opts.bookContent && !provider.isLocal && !this.cfg.AI_ALLOW_EXTERNAL_BOOK_CONTENT) {
      return { task, demo: true, reason: 'Book content stays on Aviato. Set AI_ALLOW_EXTERNAL_BOOK_CONTENT=true to use an external provider.' };
    }
    if (!provider.isLocal && this.spentToday() >= this.cfg.AI_DAILY_BUDGET_USD) {
      return { task, demo: true, reason: 'Daily AI spending limit reached.' };
    }
    return { task, demo: false, provider, model };
  }

  spentToday(): number {
    const since = istToUtc(istDate(), 0, 0);
    return (
      this.db
        .select({ c: sql<number>`coalesce(sum(${schema.aiUsage.costUsd}), 0)` })
        .from(schema.aiUsage)
        .where(gte(schema.aiUsage.createdAt, since))
        .get()?.c ?? 0
    );
  }

  // One provider call with timeout, retries, concurrency gate and usage logging.
  async call(route: Route, req: ChatRequest): Promise<CallResult> {
    try {
      return await this.callOne(route, req);
    } catch (e) {
      if (!(e instanceof AiUnavailable) || !route.fallback) throw e;
      return this.callOne(route.fallback, req);
    }
  }

  private async callOne(route: Route, req: ChatRequest): Promise<CallResult> {
    if (route.demo || !route.provider || !route.model) throw new AiUnavailable(route.reason ?? 'AI unavailable');
    if (req.agent && !route.provider.supportsAgent) throw new AiUnavailable(`${route.provider.name} cannot do web research`);
    const provider = route.provider;
    const model = route.model;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.cfg.AI_MAX_RETRIES; attempt++) {
      const started = Date.now();
      try {
        const timeout = req.agent?.timeoutMs ? req.agent.timeoutMs + 30_000 : this.cfg.AI_TIMEOUT_MS;
        const res = await this.gates.get(provider.name)!.run(() => provider.chat(model, req, AbortSignal.timeout(timeout)));
        const cost = (res.inputTokens * provider.priceIn + res.outputTokens * provider.priceOut) / 1_000_000;
        this.logUsage({ task: route.task, provider: provider.name, model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: cost, latencyMs: Date.now() - started, ok: true });
        return { text: res.text, provider: provider.name, model };
      } catch (e) {
        lastErr = e;
        const msg = e instanceof Error ? e.message : String(e);
        this.logUsage({ task: route.task, provider: provider.name, model, latencyMs: Date.now() - started, ok: false, error: msg.slice(0, 200) });
        if (e instanceof ProviderError && e.kind === 'rate_limit') {
          this.resting.set(provider.name, Date.now() + this.cfg.CLAUDE_BRIDGE_COOLDOWN_MIN * 60_000);
          break;
        }
        const retryable = e instanceof ProviderError ? e.retryable : (e as Error)?.name !== 'TimeoutError';
        if (!retryable || attempt === this.cfg.AI_MAX_RETRIES) break;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
    const msg = (lastErr as Error)?.name === 'TimeoutError' ? 'The AI took too long to answer.' : `AI request failed: ${(lastErr as Error)?.message ?? 'unknown error'}`;
    throw new AiUnavailable(msg);
  }

  // Ask for JSON and validate it against a schema; one corrective retry.
  async callJson<T>(route: Route, req: ChatRequest, shape: z.ZodType<T>): Promise<{ value: T; provider: string; model: string }> {
    let user = req.user;
    for (let i = 0; i < 2; i++) {
      const res = await this.call(route, { ...req, user, json: true });
      const value = extractJson(res.text);
      const parsed = shape.safeParse(value);
      if (parsed.success) return { value: parsed.data, provider: res.provider, model: res.model };
      user = `${req.user}\n\nYour previous reply was not valid JSON for the required format. Reply with JSON only.`;
    }
    throw new AiUnavailable('The AI returned an answer in the wrong format.');
  }

  logUsage(row: Partial<typeof schema.aiUsage.$inferInsert> & { task: string; provider: string; model: string }) {
    this.db.insert(schema.aiUsage).values({ createdAt: Date.now(), ...row }).run();
  }

  // ---- response cache -----------------------------------------------------
  getCached(cacheKey: string) {
    return this.db.select().from(schema.aiResponses).where(eq(schema.aiResponses.cacheKey, cacheKey)).get();
  }

  putCached(row: Omit<typeof schema.aiResponses.$inferInsert, 'createdAt'>) {
    return this.db
      .insert(schema.aiResponses)
      .values({ ...row, createdAt: Date.now() })
      .onConflictDoUpdate({ target: schema.aiResponses.cacheKey, set: { output: row.output, meta: row.meta, provider: row.provider, model: row.model, isDemo: row.isDemo, createdAt: Date.now() } })
      .returning()
      .get();
  }

  // Run `work` once per key; concurrent callers share the same promise.
  runOnce<T>(key: string, work: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;
    this.failures.delete(key);
    const p = work()
      .catch((e) => {
        this.failures.set(key, { message: e instanceof Error ? e.message : String(e), at: Date.now() });
        throw e;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  isInflight(key: string) {
    return this.inflight.has(key);
  }

  waitFor<T>(key: string): Promise<T> | undefined {
    return this.inflight.get(key) as Promise<T> | undefined;
  }

  failureFor(key: string) {
    const f = this.failures.get(key);
    return f && Date.now() - f.at < 30 * 60_000 ? f.message : undefined;
  }

  async health() {
    const out: { name: string; local: boolean; ok: boolean; detail: string }[] = [];
    for (const p of this.providers.values()) {
      const h = await p.health();
      out.push({ name: p.name, local: p.isLocal, ok: h.ok, detail: h.detail });
    }
    return out;
  }

  routesSummary() {
    return TASKS.map((t) => {
      const r = this.route(t, { bookContent: t !== 'newspaper' && t !== 'agent' });
      const fb = r.fallback ? ` (fallback ${r.fallback.provider!.name}:${r.fallback.model})` : '';
      return { task: t, spec: (this.routeSpec(t) || '(none)') + fb, demo: r.demo, reason: r.reason ?? r.note, local: r.provider?.isLocal ?? true };
    });
  }

  usageSince(ms: number) {
    return this.db
      .select({
        task: schema.aiUsage.task,
        provider: schema.aiUsage.provider,
        model: schema.aiUsage.model,
        calls: sql<number>`count(*)`,
        failures: sql<number>`sum(case when ${schema.aiUsage.ok} then 0 else 1 end)`,
        inTok: sql<number>`sum(${schema.aiUsage.inputTokens})`,
        outTok: sql<number>`sum(${schema.aiUsage.outputTokens})`,
        cost: sql<number>`sum(${schema.aiUsage.costUsd})`,
        avgMs: sql<number>`avg(${schema.aiUsage.latencyMs})`,
      })
      .from(schema.aiUsage)
      .where(and(gte(schema.aiUsage.createdAt, ms)))
      .groupBy(schema.aiUsage.task, schema.aiUsage.provider, schema.aiUsage.model)
      .all();
  }
}

// Pull the first JSON object/array out of a model reply (models sometimes wrap it in prose or fences).
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // fall through to bracket matching
  }
  const start = cleaned.search(/[[{]/);
  if (start < 0) return undefined;
  const open = cleaned[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) {
      try {
        return JSON.parse(cleaned.slice(start, i + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

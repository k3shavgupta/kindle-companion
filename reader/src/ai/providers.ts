// Provider adapters. Each one turns a (system, user) prompt into text.
// All of them run on Aviato: the Kindle never talks to a model directly and
// never sees an API key.

export interface ChatRequest {
  system: string;
  user: string;
  maxTokens: number;
  temperature?: number;
  json?: boolean;
  // Web research: only the Claude bridge supports it (WebSearch + WebFetch, no code or file tools)
  agent?: { maxTurns: number; timeoutMs?: number };
}

export interface ChatResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface Provider {
  name: string; // ollama | litellm | anthropic | ...
  isLocal: boolean; // true = data never leaves Aviato
  priceIn: number; // USD per million input tokens
  priceOut: number;
  maxConcurrent: number;
  supportsAgent?: boolean;
  chat(model: string, req: ChatRequest, signal: AbortSignal): Promise<ChatResult>;
  health(): Promise<{ ok: boolean; detail: string; models?: string[] }>;
}

export class ProviderError extends Error {
  // kind "rate_limit" = plan limit reached; the service then rests the provider for a while
  constructor(message: string, public readonly retryable: boolean, public readonly kind = '') {
    super(message);
  }
}

async function postJson(url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  } catch (e) {
    throw new ProviderError(`Network error: ${(e as Error).message}`, true);
  }
  const text = await res.text();
  if (!res.ok) {
    // Error bodies may echo the request, so keep only a short prefix and no prompt text
    const brief = text.slice(0, 160).replace(/\s+/g, ' ');
    throw new ProviderError(`HTTP ${res.status}: ${brief}`, res.status === 429 || res.status >= 500);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError('Provider returned invalid JSON', true);
  }
}

// Rough token estimate for providers that do not report usage (~4 chars/token).
const estimate = (s: string) => Math.ceil(s.length / 4);

export function ollamaProvider(baseUrl: string): Provider {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    name: 'ollama',
    isLocal: true,
    priceIn: 0,
    priceOut: 0,
    maxConcurrent: 1, // CPU-only server: one generation at a time
    async chat(model, req, signal) {
      const data = await postJson(
        `${base}/api/chat`,
        {
          model,
          stream: false,
          keep_alive: '10m',
          format: req.json ? 'json' : undefined,
          options: { num_predict: req.maxTokens, temperature: req.temperature ?? 0.2, num_ctx: 4096 },
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
        },
        {},
        signal,
      );
      const text = String(data?.message?.content ?? '').trim();
      if (!text) throw new ProviderError('Empty response from Ollama', true);
      return { text, inputTokens: data.prompt_eval_count ?? estimate(req.system + req.user), outputTokens: data.eval_count ?? estimate(text) };
    },
    async health() {
      try {
        const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(4000) });
        if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
        const data = (await res.json()) as { models?: { name: string }[] };
        const models = (data.models ?? []).map((m) => m.name);
        return { ok: true, detail: `${models.length} local models`, models };
      } catch (e) {
        return { ok: false, detail: (e as Error).message };
      }
    },
  };
}

export function openAiCompatibleProvider(opts: { label: string; baseUrl: string; apiKey: string; isLocal: boolean; priceIn: number; priceOut: number }): Provider {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};
  return {
    name: opts.label,
    isLocal: opts.isLocal,
    priceIn: opts.priceIn,
    priceOut: opts.priceOut,
    maxConcurrent: opts.isLocal ? 1 : 4,
    async chat(model, req, signal) {
      const data = await postJson(
        `${base}/chat/completions`,
        {
          model,
          max_tokens: req.maxTokens,
          temperature: req.temperature ?? 0.2,
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
        },
        headers,
        signal,
      );
      const text = String(data?.choices?.[0]?.message?.content ?? '').trim();
      if (!text) throw new ProviderError('Empty response', true);
      return { text, inputTokens: data?.usage?.prompt_tokens ?? estimate(req.system + req.user), outputTokens: data?.usage?.completion_tokens ?? estimate(text) };
    },
    async health() {
      try {
        const res = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(5000) });
        if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
        const data = (await res.json()) as { data?: { id: string }[] };
        const models = (data.data ?? []).map((m) => m.id);
        return { ok: true, detail: `${models.length} models listed (upstream credentials are only tested by a real request)`, models };
      } catch (e) {
        return { ok: false, detail: (e as Error).message };
      }
    },
  };
}

export function anthropicProvider(opts: { apiKey: string; baseUrl: string; priceIn: number; priceOut: number }): Provider {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const headers = { 'x-api-key': opts.apiKey, 'anthropic-version': '2023-06-01' };
  return {
    name: 'anthropic',
    isLocal: false,
    priceIn: opts.priceIn,
    priceOut: opts.priceOut,
    maxConcurrent: 4,
    async chat(model, req, signal) {
      const data = await postJson(
        `${base}/v1/messages`,
        { model, max_tokens: req.maxTokens, temperature: req.temperature ?? 0.2, system: req.system, messages: [{ role: 'user', content: req.user }] },
        headers,
        signal,
      );
      const text = (data?.content ?? [])
        .filter((b: { type: string }) => b.type === 'text')
        .map((b: { text: string }) => b.text)
        .join('')
        .trim();
      if (!text) throw new ProviderError('Empty response', true);
      return { text, inputTokens: data?.usage?.input_tokens ?? 0, outputTokens: data?.usage?.output_tokens ?? 0 };
    },
    async health() {
      try {
        const res = await fetch(`${base}/v1/models`, { headers, signal: AbortSignal.timeout(5000) });
        return res.ok ? { ok: true, detail: 'API key accepted' } : { ok: false, detail: `HTTP ${res.status}` };
      } catch (e) {
        return { ok: false, detail: (e as Error).message };
      }
    },
  };
}

// Claude through the Claude CLI on the Aviato host (scripts/claude-bridge.py).
// Uses the host's claude.ai subscription, so calls have no per-token price here;
// plan limits show up as kind "rate_limit" errors and trigger the fallback route.
export function claudeCliProvider(opts: { baseUrl: string; token: string; effort: string; agentEffort: string }): Provider {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const headers = { authorization: `Bearer ${opts.token}` };
  return {
    name: 'claude',
    isLocal: false, // prompts go to Anthropic
    priceIn: 0,
    priceOut: 0,
    maxConcurrent: 2, // the bridge also caps itself at 2 CLI processes
    supportsAgent: true,
    async chat(model, req, signal) {
      const system = req.json ? `${req.system}\nReply with JSON only, no prose and no code fences.` : req.system;
      const body = {
        model,
        system,
        user: req.user,
        max_tokens: req.maxTokens,
        effort: req.agent ? opts.agentEffort : opts.effort,
        mode: req.agent ? 'agent' : 'chat',
        max_turns: req.agent?.maxTurns,
        timeout_s: Math.round((req.agent?.timeoutMs ?? 170_000) / 1000),
      };
      let res: Response;
      try {
        res = await fetch(`${base}/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
      } catch (e) {
        if ((e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError') throw e;
        throw new ProviderError(`Claude bridge unreachable: ${(e as Error).message}`, true);
      }
      let data: { text?: string; input_tokens?: number; output_tokens?: number; error?: string; kind?: string; retryable?: boolean };
      try {
        data = (await res.json()) as typeof data;
      } catch {
        throw new ProviderError(`Claude bridge returned HTTP ${res.status} without JSON`, res.status >= 500);
      }
      if (!res.ok) {
        // The bridge never echoes prompt text in errors
        throw new ProviderError(`Claude: ${String(data.error ?? res.status).slice(0, 160)}`, !!data.retryable, data.kind ?? '');
      }
      const text = String(data.text ?? '').trim();
      if (!text) throw new ProviderError('Empty response from Claude', true);
      return { text, inputTokens: data.input_tokens ?? estimate(req.system + req.user), outputTokens: data.output_tokens ?? estimate(text) };
    },
    async health() {
      try {
        const res = await fetch(`${base}/health`, { headers, signal: AbortSignal.timeout(20_000) });
        if (!res.ok) return { ok: false, detail: `Claude bridge HTTP ${res.status}` };
        const h = (await res.json()) as { ok: boolean; version?: string; logged_in?: boolean; plan?: string };
        return { ok: h.ok, detail: h.logged_in ? `Claude CLI ${h.version ?? ''} signed in (${h.plan || 'claude.ai'})` : 'Claude CLI is not signed in on Aviato' };
      } catch (e) {
        return { ok: false, detail: `Claude bridge: ${(e as Error).message}` };
      }
    },
  };
}

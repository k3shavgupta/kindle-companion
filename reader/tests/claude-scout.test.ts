// Claude CLI provider (via the host bridge), fallback to local models, and the opportunity scout.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeCliProvider, ProviderError, type ChatRequest } from '../src/ai/providers.js';
import { parsePicks, runScout, latestScout } from '../src/agent/opportunities.js';
import { generateEdition, editionByDate } from '../src/news/pipeline.js';
import { editionText } from '../src/news/export.js';
import { makeApp, mockProvider, pairBrowser, type MockProvider } from './helpers.js';

const PICKS = {
  picks: [
    { kind: 'tool', title: 'Tiny local inference engine', summary: 'An open-source engine that runs small models on a laptop CPU.', why: 'You build with local models.', action: 'Try it on Aviato.', url: 'https://example.com/engine', source: 'Example' },
    { kind: 'job', title: 'Remote AI fellowship', summary: 'A paid three-month fellowship for builders working on AI tools.', url: 'https://jobs.example.org/fellowship', deadline: '2027-01-15' },
    { kind: 'idea', title: 'Kirana shelf scanner', summary: 'Phone app that reads shelf photos and suggests reorders for small shops.', url: 'https://news.example.in/retail-ai' },
    { kind: 'learn', title: 'How tokenizers work', summary: 'A clear long read on tokenizers, with diagrams and small code examples.', url: 'http://insecure.example.com/tok' },
    { kind: 'crypto', title: 'Buy this coin', summary: 'Not a valid kind and should be dropped by validation.', url: 'https://scam.example.com' },
  ],
};

// A mock "claude" provider: external, can do web research, scripted replies
function mockClaude(respond: (req: ChatRequest) => string | Error): MockProvider {
  const base = mockProvider(() => '', 'claude');
  return {
    ...base,
    isLocal: false,
    supportsAgent: true,
    async chat(_model, req) {
      base.calls.push(req);
      const out = respond(req);
      if (out instanceof Error) throw out;
      return { text: out, inputTokens: 10, outputTokens: 10 };
    },
  };
}

describe('Claude CLI bridge provider', () => {
  let server: http.Server | undefined;
  afterEach(() => server?.close());

  async function bridge(handler: (body: Record<string, unknown>, auth: string | undefined) => [number, unknown]) {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const [code, obj] = handler(raw ? JSON.parse(raw) : {}, req.headers.authorization);
        res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(obj));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  it('sends the token, chat mode and effort, and reads the answer', async () => {
    let seen: Record<string, unknown> = {};
    let auth: string | undefined;
    const url = await bridge((b, a) => {
      seen = b;
      auth = a;
      return [200, { text: 'Liminal means in-between.', input_tokens: 600, output_tokens: 12 }];
    });
    const p = claudeCliProvider({ baseUrl: url, token: 'secret-token', effort: 'low', agentEffort: 'medium' });
    const res = await p.chat('sonnet', { system: 'Be brief.', user: 'What is liminal?', maxTokens: 300 }, AbortSignal.timeout(5000));
    expect(res.text).toBe('Liminal means in-between.');
    expect(auth).toBe('Bearer secret-token');
    expect(seen).toMatchObject({ model: 'sonnet', mode: 'chat', effort: 'low', max_tokens: 300 });
  });

  it('asks for agent mode with the agent effort and turn limit', async () => {
    let seen: Record<string, unknown> = {};
    const url = await bridge((b) => ((seen = b), [200, { text: '{}' }]));
    const p = claudeCliProvider({ baseUrl: url, token: 't', effort: 'low', agentEffort: 'medium' });
    await p.chat('sonnet', { system: 's', user: 'u', maxTokens: 100, agent: { maxTurns: 12, timeoutMs: 60_000 } }, AbortSignal.timeout(5000));
    expect(seen).toMatchObject({ mode: 'agent', effort: 'medium', max_turns: 12, timeout_s: 60 });
  });

  it('turns a plan limit into a non-retryable rate_limit error', async () => {
    const url = await bridge(() => [502, { error: '5-hour limit reached', kind: 'rate_limit', retryable: false }]);
    const p = claudeCliProvider({ baseUrl: url, token: 't', effort: 'low', agentEffort: 'medium' });
    const err = await p.chat('sonnet', { system: 's', user: 'u', maxTokens: 10 }, AbortSignal.timeout(5000)).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe('rate_limit');
    expect(err.retryable).toBe(false);
  });
});

describe('fallback to the local model', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  afterEach(async () => built?.cleanup());

  it('uses the fallback when Claude hits a plan limit, then rests Claude', async () => {
    const claude = mockClaude(() => new ProviderError('limit reached', false, 'rate_limit'));
    const local = mockProvider(() => 'Local answer.', 'ollama');
    built = await makeApp({ env: { AI_ROUTE_DEFAULT: 'claude:sonnet', AI_ROUTE_FALLBACK: 'ollama:qwen', AI_ALLOW_EXTERNAL_BOOK_CONTENT: 'true' } });
    built.ctx.ai.add(claude);
    built.ctx.ai.add(local);
    const route = built.ctx.ai.route('explain', { bookContent: true });
    expect(route.provider?.name).toBe('claude');
    expect(route.fallback?.provider?.name).toBe('ollama');
    const res = await built.ctx.ai.call(route, { system: 's', user: 'u', maxTokens: 10 });
    expect(res.provider).toBe('ollama');
    expect(claude.calls).toHaveLength(1);
    // While resting, routing goes straight to the local model: no wasted Claude call
    const next = built.ctx.ai.route('explain', { bookContent: true });
    expect(next.provider?.name).toBe('ollama');
    expect(next.note).toMatch(/resting/);
  });

  it('keeps book text local when external book content is not allowed', async () => {
    built = await makeApp({ env: { AI_ROUTE_DEFAULT: 'claude:sonnet', AI_ROUTE_FALLBACK: 'ollama:qwen' } });
    built.ctx.ai.add(mockClaude(() => 'x'));
    built.ctx.ai.add(mockProvider(() => 'Local answer.', 'ollama'));
    expect(built.ctx.ai.route('explain', { bookContent: true }).provider?.name).toBe('ollama');
    expect(built.ctx.ai.route('newspaper', { bookContent: false }).provider?.name).toBe('claude');
  });

  it('never falls back for the scout, which needs web research', async () => {
    built = await makeApp({ env: { AI_ROUTE_DEFAULT: 'ollama:qwen', AI_ROUTE_FALLBACK: 'ollama:qwen' } });
    built.ctx.ai.add(mockProvider(() => '{}', 'ollama'));
    const route = built.ctx.ai.route('agent', { bookContent: false });
    await expect(built.ctx.ai.call(route, { system: 's', user: 'u', maxTokens: 10, agent: { maxTurns: 4 } })).rejects.toThrow(/web research/);
  });
});

describe('opportunity scout', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  afterEach(async () => built?.cleanup());

  it('keeps only valid https picks, drops repeats and caps each kind', () => {
    const picks = parsePicks(PICKS, new Set(['https://jobs.example.org/fellowship']));
    expect(picks.map((p) => p.kind)).toEqual(['tool', 'idea']);
    const many = parsePicks({ picks: Array.from({ length: 6 }, (_, i) => ({ kind: 'tool', title: `Tool number ${i}`, summary: 'A useful tool worth a try this week.', url: `https://t.example/${i}` })) });
    expect(many).toHaveLength(4);
  });

  it('runs as a read-only web agent, stores picks and shows them on the Kindle and in the Daily', async () => {
    const claude = mockClaude((req) => (req.agent ? `Here you go:\n${JSON.stringify(PICKS)}` : 'Story text'));
    built = await makeApp({ env: { AI_ROUTE_DEFAULT: 'claude:sonnet', AI_ROUTE_AGENT: 'claude:sonnet' } });
    built.ctx.ai.add(claude);
    built.ctx.db.update((await import('../src/db/client.js')).schema.newsSources).set({ enabled: false }).run();

    const picks = await runScout(built.ctx.db, built.ctx.ai, built.cfg);
    expect(picks.map((p) => p.kind)).toEqual(['tool', 'job', 'idea']);
    expect(claude.calls[0].agent?.maxTurns).toBe(built.cfg.SCOUT_MAX_TURNS);
    expect(claude.calls[0].system).toMatch(/untrusted data/);
    expect(claude.calls[0].system).toMatch(/Never recommend stocks, crypto/);
    expect(latestScout(built.ctx.db)?.picks).toHaveLength(3);

    const cookie = await pairBrowser(built);
    const page = await built.app.inject({ url: '/scout', headers: { cookie } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Tiny local inference engine');
    const home = await built.app.inject({ url: '/', headers: { cookie } });
    expect(home.body).toContain('3 picks for you');

    await generateEdition(built.ctx.db, built.ctx.ai, built.cfg);
    const ed = editionByDate(built.ctx.db, (await import('../src/lib/time.js')).istDate())!;
    const sec = ed.sections.find((s) => s.key === 'opportunities');
    expect(sec?.data.picks).toHaveLength(3);
    expect(editionText(ed, '5')).toContain('Remote AI fellowship');
  });

  it('repairs a non-JSON agent reply with a cheap no-tools call', async () => {
    const claude = mockClaude((req) => (req.agent ? 'I found a tool at https://example.com/engine and more.' : JSON.stringify(PICKS)));
    built = await makeApp({ env: { AI_ROUTE_DEFAULT: 'claude:sonnet' } });
    built.ctx.ai.add(claude);
    const picks = await runScout(built.ctx.db, built.ctx.ai, built.cfg);
    expect(picks.length).toBe(3);
    expect(claude.calls).toHaveLength(2);
    expect(claude.calls[1].agent).toBeUndefined();
  });
});

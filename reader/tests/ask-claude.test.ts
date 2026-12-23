// "Ask Claude": free questions from the Kindle, follow-ups, slow answers and errors.
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatRequest } from '../src/ai/providers.js';
import { ProviderError } from '../src/ai/providers.js';
import { createPin } from '../src/auth/auth.js';
import { makeApp, mockProvider, type MockProvider } from './helpers.js';

type Built = Awaited<ReturnType<typeof makeApp>>;
let built: Built | undefined;
afterEach(async () => {
  await built?.cleanup();
  built = undefined;
});

function claude(respond: (req: ChatRequest) => Promise<string>): MockProvider {
  const base = mockProvider(() => '', 'claude');
  return {
    ...base, isLocal: false, supportsAgent: true,
    async chat(_m, req) {
      base.calls.push(req);
      return { text: await respond(req), inputTokens: 1, outputTokens: 1 };
    },
  };
}

async function setup(provider: MockProvider, env: Record<string, string> = {}) {
  built = await makeApp({ provider, env: { AI_ROUTE_AGENT: 'claude:sonnet', ...env } });
  const pin = createPin(built.ctx.db);
  const pair = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { pin, name: 'KOReader' } });
  const headers = { authorization: `Bearer ${pair.json().token}` };
  return (payload: object) => built!.app.inject({ method: 'POST', url: '/api/claude', headers, payload });
}

describe('Ask Claude', () => {
  it('answers with web research allowed and strips markdown', async () => {
    const p = claude(async () => '## Answer\n**Blue** light scatters most.');
    const ask = await setup(p);
    const res = await ask({ id: 'q-000001', question: 'Why is the sky blue?' });
    expect(res.statusCode).toBe(200);
    expect(res.json().answer).toBe('Answer\nBlue light scatters most.');
    expect(p.calls[0].agent).toBeTruthy();
    expect(p.calls[0].user).toBe('Why is the sky blue?');
  });

  it('sends earlier turns with a follow-up', async () => {
    const p = claude(async () => 'Because violet is absorbed.');
    const ask = await setup(p);
    await ask({ id: 'q-000002', question: 'And why not violet?', history: [{ q: 'Why is the sky blue?', a: 'Scattering.' }] });
    expect(p.calls[0].user).toContain('Person: Why is the sky blue?\nYou: Scattering.');
    expect(p.calls[0].user.endsWith('And why not violet?')).toBe(true);
  });

  it('same id returns the stored answer; a new id asks again', async () => {
    let n = 0;
    const p = claude(async () => `Answer ${++n}`);
    const ask = await setup(p);
    const q = { question: 'Gold price today?' };
    expect((await ask({ id: 'q-000003', ...q })).json().answer).toBe('Answer 1');
    expect((await ask({ id: 'q-000003', ...q })).json().answer).toBe('Answer 1');
    expect((await ask({ id: 'q-000004', ...q })).json().answer).toBe('Answer 2');
  });

  it('slow answer: 202 first, then the answer from one single run', async () => {
    const p = claude(() => new Promise((r) => setTimeout(() => r('Late answer'), 1300)));
    const ask = await setup(p, { AI_SYNC_WAIT_MS: '1000' });
    const body = { id: 'q-000005', question: 'Slow one?' };
    expect((await ask(body)).statusCode).toBe(202);
    const second = await ask(body);
    expect(second.json().answer).toBe('Late answer');
    expect(p.calls).toHaveLength(1);
  });

  it('reports a plan limit and does not rerun the failed question', async () => {
    const p = claude(async () => { throw new ProviderError('Claude: limit reached, resets 3pm', false, 'rate_limit'); });
    const ask = await setup(p);
    const body = { id: 'q-000006', question: 'Anything?' };
    const res = await ask(body);
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toContain('resets 3pm');
    expect((await ask(body)).statusCode).toBe(503);
    expect(p.calls).toHaveLength(1);
  });

  it('rejects empty questions, bad ids and unpaired devices', async () => {
    const p = claude(async () => 'x');
    const ask = await setup(p);
    expect((await ask({ id: 'q-000007', question: '   ' })).statusCode).toBe(400);
    expect((await ask({ id: '../x', question: 'Hi' })).statusCode).toBe(400);
    const anon = await built!.app.inject({ method: 'POST', url: '/api/claude', payload: { id: 'q-000008', question: 'Hi' } });
    expect(anon.statusCode).toBeGreaterThanOrEqual(300);
    expect(p.calls).toHaveLength(0);
  });
});

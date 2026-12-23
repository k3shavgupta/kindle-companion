import { beforeEach, afterEach, describe, it, expect } from 'vitest';
import { createPin, redeemPin } from '../src/auth/auth.js';
import { schema } from '../src/db/client.js';
import { importBook } from '../src/library/import.js';
import { makeApp, mockProvider, pairBrowser, importFixture } from './helpers.js';

describe('Kindle library questions', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let output: string, authorization: string;
  const ai = mockProvider(() => output);
  const url = '/api/koreader/library';
  const ask = (payload: object, headers: Record<string, string> = { authorization }) =>
    app.app.inject({ method: 'POST', url, payload, headers });
  const all = { scope: 'all', question: 'What do my books say about inflation?' };
  const h = { title: 'Notebook', page: 7, text: 'Inflation reduces purchasing power.' };
  beforeEach(async () => {
    output = JSON.stringify({ points: [{ text: 'Prices go up.', ids: [1] }] });
    ai.calls.length = 0;
    app = await makeApp({ provider: ai });
    const { db } = app.ctx;
    authorization = 'Bearer ' + redeemPin(db, createPin(db), 'Test', 'koreader');
    await importFixture(app, 'pocket-economics.md');
  });
  afterEach(async () => app.cleanup());
  it('requires pairing and a deliberate scope', async () => {
    expect((await ask(all, {})).statusCode).toBe(401);
    expect((await ask(all, { cookie: await pairBrowser(app) })).statusCode).toBe(403);
    expect((await ask({ question: 'Test' })).statusCode).toBe(400);
    expect((await ask({ ...all, highlights: Array(13).fill(h) })).statusCode).toBe(400);
    expect(ai.calls).toHaveLength(0);
  });
  it('returns real passages from separate books, with stable source numbers', async () => {
    await importBook(app.ctx.db, app.cfg, { filename: 'costs.md', permissionConfirmed: true,
      data: Buffer.from('---\ntitle: Costs\n---\n\n# Rising costs\n\nInflation raises prices for consumers and changes what they can buy.') });
    output = JSON.stringify({ points: [{ text: 'Prices rise.', ids: [1,2,3] }, { text: 'Bad citation.', ids: [97] }] });
    const r = (await ask(all)).json();
    expect(r.generated).toBe(true);
    expect(r.answer).toBe('Prices rise. [1] [2] [3]');
    expect(new Set(r.sources.map((s: any) => s.title)).size).toBe(2);
    expect(r.sources[0].location).toMatch(/passage \d+/);
    expect(r.sources[0].text.toLowerCase()).toContain('inflation');
  });
  it('isolates highlights, including on-device selections, without saving uploaded text', async () => {
    app.ctx.db.insert(schema.highlights).values({ userId: 1, text: 'Inflation changed my budget.', sourceTitle: 'Budget', dedupeKey: 'example' }).run();
    output = JSON.stringify({ points: [{ text: 'Less buying power.', ids: [1,2] }] });
    const r = (await ask({ ...all, scope: 'highlights', highlights: [h,h] })).json();
    expect(r.sources.map((s: any) => s.title)).toEqual(['Notebook','Budget']);
    expect(r.sources[0].location).toContain('p. 7');
    expect(ai.calls[0].user).not.toContain('Pocket Economics');
    expect(app.ctx.db.select().from(schema.highlights).all()).toHaveLength(1);
  });
  it('avoids a model call on empty results and falls back to original sources on invalid output', async () => {
    expect((await ask({ ...all, scope: 'highlights' })).json().sources).toHaveLength(0);
    expect((await ask({ ...all, question: 'zyxwvut' })).json().sources).toHaveLength(0);
    expect(ai.calls).toHaveLength(0);
    output = 'unverified';
    const r = (await ask(all)).json();
    expect(r.generated).toBe(false);
    expect(r.answer).not.toContain(output);
    expect(r.sources[0].title).toBe('Pocket Economics');
  });
});

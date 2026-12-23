import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPin, listDevices, redeemPin, revokeDevice } from '../src/auth/auth.js';
import { nightlyFlashcards } from '../src/jobs/tasks.js';
import { DAY_MS } from '../src/lib/time.js';
import { makeApp, mockProvider, pairBrowser } from './helpers.js';

const page = {
  book: 'book-hash', title: 'The Letter', chapter: 'Chapter 1', page: 4,
  text: 'Mira found a letter from her brother. Mira placed the letter in a red box.',
  highlighted: false,
};
const highlight = { ...page, highlighted: true, text: 'Mira placed the letter in a red box.' };

describe('KOReader captures', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  let headers: { authorization: string };
  let output: string;
  const provider = mockProvider(() => output);
  const url = '/api/koreader/capture';
  const submit = (items: unknown[]) => built.app.inject({ method: 'POST', url, payload: { items }, headers });
  const count = () => built.ctx.sqlite.prepare('SELECT count(*) FROM koreader_captures WHERE passage IS NOT NULL').pluck().get();
  const due = async () => (await built.app.inject({ method: 'GET', url: '/api/revision/due', headers })).json().cards;

  beforeEach(async () => {
    output = JSON.stringify({ question: 'Where did Mira place the letter?', answer: 'a red box' });
    provider.calls.length = 0;
    built = await makeApp({ provider });
    const { db } = built.ctx;
    const token = redeemPin(db, createPin(db), 'Test reader', 'koreader');
    headers = { authorization: 'Bearer ' + token };
  });
  afterEach(async () => built.cleanup());

  it('requires a valid paired plugin and rejects invalid batches atomically', async () => {
    const payload = { items: [page] };
    expect((await built.app.inject({ method: 'POST', url, payload })).statusCode).toBe(401);
    const cookie = await pairBrowser(built);
    expect((await built.app.inject({ method: 'POST', url, payload, headers: { cookie } })).statusCode).toBe(403);
    for (const items of [[], Array(9).fill(page), [page, { ...page, page: 0 }], [{ ...page, text: 'a'.repeat(4501) }]]) {
      expect((await submit(items)).statusCode).toBe(400);
    }
    const reader = listDevices(built.ctx.db).find((d) => d.kind === 'koreader')!;
    revokeDevice(built.ctx.db, reader.id);
    expect((await submit([page])).statusCode).toBe(401);
    expect(count()).toBe(0);
  });

  it('prioritises highlights across retries, creates a single shared card and drops the original text', async () => {
    for (const items of [[page], [highlight], [highlight, page]]) {
      expect((await submit(items)).json()).toEqual({ ok: true });
    }
    expect(count()).toBe(1);
    expect(provider.calls).toHaveLength(0);
    expect(await due()).toEqual([]);
    const { ctx } = built;
    ctx.jobs.enqueue('flashcards_nightly', {});
    await ctx.jobs.tick();
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0].user).not.toContain('brother');
    expect(count()).toBe(0);
    const cards = await due();
    expect(cards).toEqual([expect.objectContaining({ answer: 'a red box', source: 'KOReader · The Letter · Chapter 1 · p. 4' })]);
    expect(ctx.sqlite.prepare('SELECT count(*) FROM notes').pluck().get()).toBe(0);
    expect(ctx.sqlite.prepare('SELECT count(*) FROM books').pluck().get()).toBe(0);
    await submit([highlight, page]);
    expect(count()).toBe(0);
    expect(await nightlyFlashcards(ctx)).toBe(0);
    expect((await built.app.inject({ method: 'POST', url: '/api/revision/' + cards[0].id + '/review', payload: { rating: 3 }, headers })).json().ok).toBe(true);
    expect(await due()).toEqual([]);
  });

  it('uses a passage cloze for an invented answer or malformed response, including Hindi', async () => {
    output = JSON.stringify({ question: 'Where did Mira place the letter?', answer: 'a blue purse' });
    await submit([page]);
    expect(await nightlyFlashcards(built.ctx)).toBe(1);
    output = 'broken';
    const text = 'पौधे भोजन बनाने के लिए सूर्य की रोशनी का उपयोग करते हैं।';
    await submit([{ ...page, page: 5, text }]);
    expect(await nightlyFlashcards(built.ctx)).toBe(1);
    const cards = await due();
    expect(cards).toHaveLength(2);
    for (const c of cards) {
      expect(c.question).toContain('_____');
      expect(page.text + text).toContain(c.question.replaceAll('_____', c.answer));
    }
  });

  it('honours the nightly budget and the five-card cap on retries and concurrent jobs', async () => {
    output = '{}';
    const lines = ['Monsoon rain replenishes the aquifer.', 'Copper conducts electricity efficiently.',
      'An envelope contains a birthday message.', 'Plants grow through photosynthesis.',
      'Calcium strengthens human bones.', 'Birds migrate in winter.', 'Saturn has visible rings.'];
    await submit(lines.map((text, i) => ({ ...page, page: i + 1, text })));
    expect(await nightlyFlashcards(built.ctx, 2)).toBe(2);
    expect(count()).toBe(5);
    await Promise.all([nightlyFlashcards(built.ctx), nightlyFlashcards(built.ctx)]);
    expect((await due()).length).toBe(5);
    expect(count()).toBe(2);
    expect(await nightlyFlashcards(built.ctx)).toBe(0);
  });

  it('caps the queue at 80, preserves highlights and expires week-old text before inference', async () => {
    await submit([highlight]);
    for (let i = 0; i < 11; i++) {
      const response = await submit(Array.from({ length: 8 }, (_, j) => ({ ...page, page: 10 + 8*i + j, text: page.text + ' ' + i + j })));
      expect(response.statusCode).toBe(200);
    }
    expect(count()).toBe(80);
    built.ctx.sqlite.prepare('UPDATE koreader_captures SET added = ? WHERE marked = 0').run(Date.now() - 7 * DAY_MS);
    expect(await nightlyFlashcards(built.ctx)).toBe(1);
    expect(provider.calls).toHaveLength(1);
    expect(count()).toBe(0);
    expect((await due())[0].answer).toBe('a red box');
  });
});

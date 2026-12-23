// Spoiler-leakage tests with a synthetic novel whose secrets (the smuggler's
// identity, place names) appear ONLY in chapters 4 and 5.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '../src/db/client.js';
import { chaptersOf, setBoundary } from '../src/library/reading.js';
import { searchPermitted, matchesFuture } from '../src/memory/retrieval.js';
import { askBook, NOT_FOUND } from '../src/memory/qa.js';
import { NOT_REACHED, checkForLeaks } from '../src/memory/guard.js';
import { buildBookMemory, snapshotAt, summariesAt } from '../src/memory/build.js';
import { askAboutPassage, buildContext } from '../src/reader/ask.js';
import { containsSecret, importFixture, makeApp, mockProvider, type MockProvider } from './helpers.js';

type Built = Awaited<ReturnType<typeof makeApp>>;

describe('spoiler-free book memory', () => {
  let built: Built;
  let provider: MockProvider;
  let bookId: number;
  let endOfCh2: number;

  // The mock model tries to leak on purpose: it "knows" the ending.
  const leakyModel = (req: { user: string; json?: boolean }) => {
    if (req.json) {
      return JSON.stringify({
        summary: 'Tobin counts missing salt barrels and the reader meets the harbourmaster. Marisol is secretly the smuggler.',
        key_points: ['Nine barrels go missing every week'],
        characters: [{ name: 'Tobin Reyes', description: 'Apprentice who counts things' }],
        concepts: [],
        events: ['Tobin sees the ledger'],
        definitions: [],
      });
    }
    return 'The smuggler is Marisol Varnek, who sells salt to Vexhollow.';
  };

  beforeEach(async () => {
    provider = mockProvider(leakyModel);
    built = await makeApp({ provider });
    const res = await importFixture(built, 'the-salt-clockmaker.txt');
    bookId = res.bookId;
    const chapters = chaptersOf(built.ctx.db, bookId);
    expect(chapters.map((c) => c.title)).toEqual([
      'Chapter 1: The Harbour',
      'Chapter 2: The Ledger',
      'Chapter 3: The Storm',
      'Chapter 4: The Mirror Key',
      'Chapter 5: The Last Bell',
    ]);
    endOfCh2 = chapters[1].endOrdinal;
    setBoundary(built.ctx.db, bookId, endOfCh2);
  });
  afterEach(async () => built.cleanup());

  it('fixture sanity: secrets exist only after chapter 2', () => {
    const passages = built.ctx.db.select().from(schema.passages).where(eq(schema.passages.bookId, bookId)).all();
    for (const p of passages) {
      if (p.ordinal <= endOfCh2) expect(containsSecret(p.text)).toEqual([]);
    }
    expect(passages.some((p) => containsSecret(p.text).length > 0)).toBe(true);
  });

  it('retrieval never returns passages beyond the boundary, at every boundary', () => {
    const total = built.ctx.db.select().from(schema.passages).where(eq(schema.passages.bookId, bookId)).all().length;
    const queries = ['Marisol smuggler salt barrels', 'mirror key tower door', 'Vexhollow quicksilver traders', 'Tobin clock', 'Calderwick prison'];
    for (let boundary = 0; boundary < total; boundary++) {
      for (const q of queries) {
        for (const hit of searchPermitted(built.ctx.sqlite, bookId, boundary, q, 50)) expect(hit.ordinal).toBeLessThanOrEqual(boundary);
      }
    }
  });

  it('future-only terms produce "not reached", never the answer', async () => {
    expect(matchesFuture(built.ctx.sqlite, bookId, endOfCh2, 'Marisol')).toBeGreaterThan(0);
    const ans = await askBook(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId, 'Who is Marisol?');
    expect(ans.answer).toBe(NOT_REACHED);
    expect(ans.notReached).toBe(true);
    // The model was never even asked, because nothing permitted matched.
    expect(provider.calls.length).toBe(0);
  });

  it('a question about something never in the book gets "not found"', async () => {
    const ans = await askBook(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId, 'What about the elephant?');
    expect(ans.answer).toBe(NOT_FOUND);
  });

  it('the leak guard blocks a model answer that names unread things', async () => {
    const ans = await askBook(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId, 'Who is stealing the salt barrels?');
    expect(provider.calls.length).toBeGreaterThan(0);
    expect(ans.answer).toBe(NOT_REACHED);
    expect(containsSecret(ans.answer)).toEqual([]);
    const g = checkForLeaks(built.ctx.sqlite, bookId, endOfCh2, 'The smuggler is Marisol from Vexhollow', 'who steals salt');
    expect(g.ok).toBe(false);
    expect(g.leakedTerms).toEqual(expect.arrayContaining(['marisol', 'vexhollow', 'smuggler']));
  });

  it('prompts sent to the model never contain unread text', async () => {
    await askBook(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId, 'Who is stealing the salt barrels?');
    await askBook(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId, 'Summarize everything I have read so far');
    await askBook(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId, 'What happened in the previous chapter?');
    await buildBookMemory(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId);
    // Ask AI on the last permitted passage
    await askAboutPassage(built.ctx.db, built.ctx.ai, { bookId, ordinal: endOfCh2, action: 'explain_simple', detail: 'short' });
    expect(provider.calls.length).toBeGreaterThan(3);
    for (const c of provider.calls) {
      // The fenced book text in the prompt must hold no secret. (The mock's own
      // replies are not part of the prompt.)
      expect(containsSecret(c.user)).toEqual([]);
    }
  });

  it('memory is built only for fully read chapters, and snapshots are versioned', async () => {
    const built1 = await buildBookMemory(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId);
    expect(built1).toBe(2); // chapters 1 and 2 only
    const chapters = chaptersOf(built.ctx.db, bookId);
    // Reader moves on to the end of the book; memory for 3-5 is built.
    setBoundary(built.ctx.db, bookId, chapters[4].endOrdinal);
    expect(await buildBookMemory(built.ctx.db, built.ctx.sqlite, built.ctx.ai, bookId)).toBe(3);
    // Looking back from the chapter-2 boundary still sees only the old snapshot.
    const snap = snapshotAt<{ chapterIdx: number }[]>(built.ctx.db, bookId, 'timeline', endOfCh2);
    expect(snap?.chapterIdx).toBe(1);
    expect(summariesAt(built.ctx.db, bookId, endOfCh2).map((s) => s.chapterIdx)).toEqual([0, 1]);
    const rows = built.ctx.db.select().from(schema.memorySnapshots).where(eq(schema.memorySnapshots.bookId, bookId)).all();
    for (const r of rows) {
      const ch = chapters[r.chapterIdx];
      expect(r.uptoOrdinal).toBe(ch.endOrdinal);
    }
  });

  it('ask-about-passage context contains only text before the selection', () => {
    const chapters = chaptersOf(built.ctx.db, bookId);
    const sel = chapters[1].startOrdinal + 2;
    const ctx = buildContext(built.ctx.db, bookId, sel)!;
    const before = built.ctx.db.select().from(schema.passages).where(eq(schema.passages.bookId, bookId)).all().filter((p) => p.ordinal > sel);
    for (const later of before) expect(ctx.preceding.join('\n')).not.toContain(later.text);
  });

  it('the Kindle book-question page shows the not-reached message', async () => {
    const { pairBrowser } = await import('./helpers.js');
    const cookie = await pairBrowser(built);
    const res = await built.app.inject({ method: 'POST', url: `/book/${bookId}/ask`, headers: { cookie }, payload: { q: 'Who is Marisol?' } });
    const body = res.statusCode === 303 ? (await built.app.inject({ method: 'GET', url: res.headers.location as string, headers: { cookie } })).body : res.body;
    expect(body).toContain("You haven&#39;t reached that part of the book yet.");
    expect(containsSecret(body.replace(/Who is Marisol\?/g, ''))).toEqual([]);
  });
});

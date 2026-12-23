// Job handlers and the time-based scheduler (all times in READER_TIMEZONE).
import { and, desc, eq, gte, notInArray, sql } from 'drizzle-orm';
import { schema, type DB, type Sqlite, OWNER_ID } from '../db/client.js';
import type { Config } from '../config.js';
import type { AiService } from '../ai/service.js';
import type { JobQueue } from './queue.js';
import { buildBookMemory } from '../memory/build.js';
import { fetchAllSources, generateEdition, editionByDate } from '../news/pipeline.js';
import { writeEditionFiles } from '../news/export.js';
import { generateCards } from '../revision/cards.js';
import { koreaderCards } from '../reader/koreader.js';
import { createBackup } from '../ops/backup.js';
import { istDate, istParts, istToUtc, DAY_MS } from '../lib/time.js';
import { chapterAt } from '../library/reading.js';
import { scanLibrary } from '../library/scan.js';
import { runScout } from '../agent/opportunities.js';

export interface Ctx {
  db: DB;
  sqlite: Sqlite;
  cfg: Config;
  ai: AiService;
  jobs: JobQueue;
}

export function registerJobs(ctx: Ctx) {
  const { db, sqlite, cfg, ai, jobs } = ctx;

  jobs.register('book_memory', async (p: { bookId: number }) => {
    await buildBookMemory(db, sqlite, ai, p.bookId);
  });

  jobs.register('news_fetch', async () => {
    await fetchAllSources(db, cfg);
  });

  jobs.register('newspaper', async (p: { date: string }) => {
    // Fresh articles first, then build the edition and its files.
    await fetchAllSources(db, cfg);
    await generateEdition(db, ai, cfg, { date: p.date });
    const ed = editionByDate(db, p.date);
    if (ed) for (const mode of ['5', '15', 'deep'] as const) writeEditionFiles(cfg.editionsDir, ed, mode);
  });

  jobs.register('scout', async (p: { date: string }) => {
    await runScout(db, ai, cfg, { date: p.date });
  });

  jobs.register('flashcards_nightly', async () => {
    await nightlyFlashcards(ctx);
  });

  jobs.register('library_scan', async (p: { force?: boolean }) => scanLibrary(db, cfg, { force: p?.force }));

  jobs.register('backup', async () => {
    await createBackup(sqlite, cfg, 'scheduled');
  });
}

// Generates a bounded number of cards from yesterday's highlights, saved
// explanations, notes and opened newspaper articles that have no cards yet.
export async function nightlyFlashcards(ctx: Ctx, maxCards = 12) {
  const { db, ai } = ctx;
  let made = await koreaderCards(ctx, maxCards);
  const since = Date.now() - 3 * DAY_MS;
  const usedHighlightOrdinals = db
    .select({ o: schema.flashcards.ordinal })
    .from(schema.flashcards)
    .where(and(eq(schema.flashcards.userId, OWNER_ID), eq(schema.flashcards.sourceType, 'highlight')))
    .all()
    .map((r) => r.o ?? -1);
  const highlights = db
    .select({ h: schema.highlights, title: schema.books.title })
    .from(schema.highlights)
    .leftJoin(schema.books, eq(schema.books.id, schema.highlights.bookId))
    .where(and(eq(schema.highlights.userId, OWNER_ID), gte(schema.highlights.createdAt, since), usedHighlightOrdinals.length ? notInArray(sql`coalesce(${schema.highlights.ordinal}, -2)`, usedHighlightOrdinals) : undefined))
    .orderBy(desc(schema.highlights.createdAt))
    .limit(6)
    .all();
  for (const { h, title } of highlights) {
    if (made >= maxCards) break;
    const ch = h.bookId && h.ordinal !== null ? chapterAt(db, h.bookId, h.ordinal) : undefined;
    const label = `${title ?? h.sourceTitle ?? 'Highlight'}${ch ? ` · ${ch.title}` : ''}`;
    try {
      const r = await generateCards(db, ai, { text: h.text, context: label, bookContent: true, max: Math.min(2, maxCards - made), base: { sourceType: 'highlight', bookId: h.bookId, ordinal: h.ordinal, sourceLabel: label } });
      made += r.created.length;
    } catch {
      // keep going with the other sources
    }
  }
  const notes = db.select().from(schema.notes).where(and(eq(schema.notes.userId, OWNER_ID), gte(schema.notes.createdAt, since))).orderBy(desc(schema.notes.createdAt)).limit(4).all();
  for (const n of notes) {
    if (made >= maxCards) break;
    const exists = db.select({ id: schema.flashcards.id }).from(schema.flashcards).where(and(eq(schema.flashcards.sourceType, 'note'), eq(schema.flashcards.sourceLabel, `Note: ${n.title}`))).get();
    if (exists) continue;
    try {
      const r = await generateCards(db, ai, { text: n.body, context: n.title, bookContent: true, max: 1, base: { sourceType: 'note', bookId: n.bookId, ordinal: n.ordinal, sourceLabel: `Note: ${n.title}` } });
      made += r.created.length;
    } catch {
      // ignore
    }
  }
  const articles = db
    .select({ a: schema.newsArticles, s: schema.newsSources.name })
    .from(schema.newsArticles)
    .innerJoin(schema.newsSources, eq(schema.newsSources.id, schema.newsArticles.sourceId))
    .where(and(gte(schema.newsArticles.openedAt, since)))
    .orderBy(desc(schema.newsArticles.openedAt))
    .limit(3)
    .all();
  for (const { a, s } of articles) {
    if (made >= maxCards) break;
    const exists = db.select({ id: schema.flashcards.id }).from(schema.flashcards).where(eq(schema.flashcards.articleId, a.id)).get();
    if (exists || a.summaryText.length < 120) continue;
    try {
      const r = await generateCards(db, ai, { text: `${a.title}\n${a.summaryText}`, context: s, bookContent: false, max: 1, base: { sourceType: 'article', articleId: a.id, sourceLabel: `${s} · ${a.title.slice(0, 80)}` } });
      made += r.created.length;
    } catch {
      // ignore
    }
  }
  return made;
}

// Queue book memory whenever a page view completes one or more chapters.
export function onChaptersCompleted(jobs: JobQueue, bookId: number, completed: number[]) {
  if (!completed.length) return;
  jobs.enqueue('book_memory', { bookId }, { dedupeKey: `book_memory:${bookId}:${Math.max(...completed)}` });
}

// Every minute: queue anything whose time has come. Dedupe keys make this idempotent.
export function schedulerTick(ctx: Ctx, now = Date.now()) {
  const { jobs, cfg } = ctx;
  const date = istDate(now);
  const p = istParts(now);

  const paperAt = istToUtc(date, cfg.NEWSPAPER_HOUR_IST, cfg.NEWSPAPER_MINUTE_IST);
  if (now >= paperAt) jobs.enqueue('newspaper', { date }, { runAt: paperAt, dedupeKey: `newspaper:${date}`, maxAttempts: 4 });

  const slot = Math.floor(p.hour / Math.max(1, cfg.NEWS_FETCH_EVERY_HOURS));
  jobs.enqueue('news_fetch', {}, { dedupeKey: `news_fetch:${date}:${slot}`, maxAttempts: 2 });

  if (cfg.LIBRARY_DIR) {
    const libSlot = Math.floor(p.hour / cfg.LIBRARY_SCAN_EVERY_HOURS);
    jobs.enqueue('library_scan', {}, { dedupeKey: `library_scan:${date}:${libSlot}`, maxAttempts: 2 });
  }

  // Scout before the paper so the Daily can include its picks (the queue runs one job at a time)
  const scoutAt = istToUtc(date, cfg.SCOUT_HOUR_IST, cfg.SCOUT_MINUTE_IST);
  if (now >= scoutAt) jobs.enqueue('scout', { date }, { runAt: scoutAt, dedupeKey: `scout:${date}`, maxAttempts: 2 });

  const cardsAt = istToUtc(date, 3, 30);
  if (now >= cardsAt) jobs.enqueue('flashcards_nightly', {}, { runAt: cardsAt, dedupeKey: `flashcards:${date}`, maxAttempts: 2 });

  const backupAt = istToUtc(date, cfg.BACKUP_HOUR_IST, 0);
  if (now >= backupAt) jobs.enqueue('backup', {}, { runAt: backupAt, dedupeKey: `backup:${date}`, maxAttempts: 3 });
}

export function startScheduler(ctx: Ctx) {
  schedulerTick(ctx);
  const t = setInterval(() => schedulerTick(ctx), 60_000);
  t.unref();
  return () => clearInterval(t);
}


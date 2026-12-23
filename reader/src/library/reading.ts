// Server-side pagination and reading progress.
// Pages are computed on the fly from passage ordinals and the reader's font
// settings, so the stable location is always the passage ordinal, never a
// page number.
import { and, asc, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { schema, type DB, OWNER_ID } from '../db/client.js';
import type { Prefs } from '../lib/prefs.js';

type Passage = typeof schema.passages.$inferSelect;
type Chapter = typeof schema.chapters.$inferSelect;

export const FONT_PX = { S: 17, M: 20, L: 23, XL: 27 } as const;
export const LINE_HEIGHT = { tight: 1.3, normal: 1.5, loose: 1.75 } as const;

// Text area on a 600x800 Kindle after the browser bar, page header and the
// Previous/Next bar. Measured as a starting point; prefs.pageFill fine-tunes it.
const TEXT_WIDTH_PX = 560;
const TEXT_HEIGHT_PX = 560;

// How many "lines" a passage occupies at the given settings.
function passageLines(p: Pick<Passage, 'charCount' | 'kind' | 'cont'>, cpl: number) {
  const scale = p.kind === 'h' ? 1.35 : 1;
  const lines = Math.ceil((p.charCount * scale) / cpl);
  const gap = p.cont ? 0.1 : p.kind === 'h' ? 1.2 : 0.6; // paragraph spacing
  return lines + gap;
}

export function pageCapacity(prefs: Pick<Prefs, 'fontSize' | 'lineSpacing' | 'pageFill'>) {
  const px = FONT_PX[prefs.fontSize];
  const lh = LINE_HEIGHT[prefs.lineSpacing];
  const cpl = Math.max(20, Math.floor(TEXT_WIDTH_PX / (px * 0.5))); // ~0.5em average glyph width for a serif face
  const maxLines = Math.max(6, Math.floor((TEXT_HEIGHT_PX / (px * lh)) * prefs.pageFill));
  return { cpl, maxLines };
}

export interface Page {
  passages: Passage[];
  start: number;
  end: number;
  prevStart: number | null;
  nextStart: number | null;
  chapter: Chapter | undefined;
  total: number;
}

const WINDOW = 80; // passages fetched around the requested position

export function getPage(db: DB, bookId: number, at: number, prefs: Prefs): Page {
  const book = db.select({ total: schema.books.totalPassages }).from(schema.books).where(eq(schema.books.id, bookId)).get();
  const total = book?.total ?? 0;
  const start = Math.max(0, Math.min(at, Math.max(0, total - 1)));
  const { cpl, maxLines } = pageCapacity(prefs);

  const forward = db
    .select()
    .from(schema.passages)
    .where(and(eq(schema.passages.bookId, bookId), gte(schema.passages.ordinal, start)))
    .orderBy(asc(schema.passages.ordinal))
    .limit(WINDOW)
    .all();

  // Fill forward. A new chapter always starts a new page.
  const passages: Passage[] = [];
  let used = 0;
  for (const p of forward) {
    if (passages.length && p.chapterIdx !== passages[0].chapterIdx) break;
    const need = passageLines(p, cpl);
    if (passages.length && used + need > maxLines) break;
    passages.push(p);
    used += need;
  }
  const end = passages.length ? passages[passages.length - 1].ordinal : start;
  const nextStart = end + 1 < total ? end + 1 : null;

  // Previous page: walk backwards from start-1 with the same budget.
  let prevStart: number | null = null;
  if (start > 0) {
    const backward = db
      .select()
      .from(schema.passages)
      .where(and(eq(schema.passages.bookId, bookId), lte(schema.passages.ordinal, start - 1)))
      .orderBy(desc(schema.passages.ordinal))
      .limit(WINDOW)
      .all();
    let back = 0;
    prevStart = start - 1;
    const chapterIdx = backward[0]?.chapterIdx;
    for (const p of backward) {
      if (p.chapterIdx !== chapterIdx) break;
      const need = passageLines(p, cpl);
      if (back && back + need > maxLines) break;
      back += need;
      prevStart = p.ordinal;
    }
  }

  const chapter = passages.length
    ? db
        .select()
        .from(schema.chapters)
        .where(and(eq(schema.chapters.bookId, bookId), eq(schema.chapters.idx, passages[0].chapterIdx)))
        .get()
    : undefined;
  return { passages, start, end, prevStart, nextStart, chapter, total };
}

export function getProgress(db: DB, bookId: number) {
  return db
    .select()
    .from(schema.readingProgress)
    .where(and(eq(schema.readingProgress.userId, OWNER_ID), eq(schema.readingProgress.bookId, bookId)))
    .get();
}

// The spoiler boundary: the furthest passage the reader has seen or marked as read.
export function readBoundary(db: DB, bookId: number): number {
  return getProgress(db, bookId)?.furthestOrdinal ?? -1;
}

const SESSION_GAP_MS = 15 * 60_000;

export interface PageViewResult {
  completedChapters: number[]; // chapter indexes newly finished by this view
  furthest: number;
}

// Called whenever a page is shown. Updates position, boundary and sessions.
export function recordPageView(db: DB, bookId: number, start: number, end: number, deviceId: number | null, nowMs = Date.now()): PageViewResult {
  return db.transaction((tx) => {
    const book = tx.select({ total: schema.books.totalPassages }).from(schema.books).where(eq(schema.books.id, bookId)).get();
    const total = Math.max(1, book?.total ?? 1);
    const prev = tx
      .select()
      .from(schema.readingProgress)
      .where(and(eq(schema.readingProgress.userId, OWNER_ID), eq(schema.readingProgress.bookId, bookId)))
      .get();
    const oldFurthest = prev?.furthestOrdinal ?? -1;
    const furthest = Math.max(oldFurthest, end);
    const percent = Math.min(100, ((end + 1) / total) * 100);
    const finishedAt = end + 1 >= total ? prev?.finishedAt ?? nowMs : prev?.finishedAt ?? null;
    if (prev) {
      tx.update(schema.readingProgress)
        .set({ currentOrdinal: start, furthestOrdinal: furthest, percent, lastOpenedAt: nowMs, updatedAt: nowMs, finishedAt })
        .where(eq(schema.readingProgress.id, prev.id))
        .run();
    } else {
      tx.insert(schema.readingProgress)
        .values({ userId: OWNER_ID, bookId, currentOrdinal: start, furthestOrdinal: furthest, percent, lastOpenedAt: nowMs, updatedAt: nowMs, finishedAt })
        .run();
    }

    // Extend the current reading session or start a new one after a 15-minute gap
    const last = tx
      .select()
      .from(schema.readingSessions)
      .where(and(eq(schema.readingSessions.userId, OWNER_ID), eq(schema.readingSessions.bookId, bookId)))
      .orderBy(desc(schema.readingSessions.endedAt))
      .limit(1)
      .get();
    if (last && nowMs - last.endedAt < SESSION_GAP_MS) {
      tx.update(schema.readingSessions)
        .set({ endedAt: nowMs, endOrdinal: Math.max(last.endOrdinal, end), startOrdinal: Math.min(last.startOrdinal, start), pagesViewed: last.pagesViewed + 1 })
        .where(eq(schema.readingSessions.id, last.id))
        .run();
    } else {
      tx.insert(schema.readingSessions)
        .values({ userId: OWNER_ID, bookId, deviceId, startedAt: nowMs, endedAt: nowMs, startOrdinal: start, endOrdinal: end, pagesViewed: 1 })
        .run();
    }

    // Chapters whose last passage was crossed by this view
    const completed = furthest > oldFurthest
      ? tx
          .select({ idx: schema.chapters.idx })
          .from(schema.chapters)
          .where(and(eq(schema.chapters.bookId, bookId), sql`${schema.chapters.endOrdinal} > ${oldFurthest}`, lte(schema.chapters.endOrdinal, furthest)))
          .all()
          .map((c) => c.idx)
      : [];
    return { completedChapters: completed, furthest };
  });
}

// Explicitly mark everything up to `ordinal` as read (moves the boundary forward or back).
export function setBoundary(db: DB, bookId: number, ordinal: number) {
  const prev = getProgress(db, bookId);
  const total = db.select({ total: schema.books.totalPassages }).from(schema.books).where(eq(schema.books.id, bookId)).get()?.total ?? 1;
  const percent = Math.min(100, ((ordinal + 1) / Math.max(1, total)) * 100);
  if (prev) db.update(schema.readingProgress).set({ furthestOrdinal: ordinal, percent, updatedAt: Date.now() }).where(eq(schema.readingProgress.id, prev.id)).run();
  else db.insert(schema.readingProgress).values({ userId: OWNER_ID, bookId, currentOrdinal: Math.max(0, ordinal), furthestOrdinal: ordinal, percent, updatedAt: Date.now() }).run();
}

export function chaptersOf(db: DB, bookId: number) {
  return db.select().from(schema.chapters).where(eq(schema.chapters.bookId, bookId)).orderBy(asc(schema.chapters.idx)).all();
}

export function chapterAt(db: DB, bookId: number, ordinal: number) {
  return db
    .select()
    .from(schema.chapters)
    .where(and(eq(schema.chapters.bookId, bookId), lte(schema.chapters.startOrdinal, ordinal), gte(schema.chapters.endOrdinal, ordinal)))
    .get();
}

export function passageAt(db: DB, bookId: number, ordinal: number) {
  return db.select().from(schema.passages).where(and(eq(schema.passages.bookId, bookId), eq(schema.passages.ordinal, ordinal))).get();
}

// Reading statistics for the stats page.
export function readingStats(db: DB, nowMs = Date.now()) {
  const sessions = db.select().from(schema.readingSessions).where(eq(schema.readingSessions.userId, OWNER_ID)).all();
  const minutes = (s: (typeof sessions)[number]) => Math.max(1, Math.round((s.endedAt - s.startedAt) / 60_000) || 1);
  const weekAgo = nowMs - 7 * 86_400_000;
  const byDay = new Set(sessions.map((s) => new Date(s.startedAt + 19_800_000).toISOString().slice(0, 10)));
  let streak = 0;
  for (let d = 0; d < 365; d++) {
    const day = new Date(nowMs + 19_800_000 - d * 86_400_000).toISOString().slice(0, 10);
    if (byDay.has(day)) streak++;
    else if (d > 0) break;
  }
  const finished = db.select({ n: sql<number>`count(*)` }).from(schema.readingProgress).where(sql`${schema.readingProgress.finishedAt} IS NOT NULL`).get()?.n ?? 0;
  return {
    totalMinutes: sessions.reduce((a, s) => a + minutes(s), 0),
    weekMinutes: sessions.filter((s) => s.startedAt >= weekAgo).reduce((a, s) => a + minutes(s), 0),
    pagesWeek: sessions.filter((s) => s.startedAt >= weekAgo).reduce((a, s) => a + s.pagesViewed, 0),
    sessions: sessions.length,
    streakDays: streak,
    booksFinished: finished,
  };
}

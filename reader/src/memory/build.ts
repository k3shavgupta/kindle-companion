// Builds per-chapter memory once a chapter has been fully read:
// a summary, key points, characters/concepts, events and definitions, then
// versioned snapshots (entities / timeline / learned) that are each derived
// only from chapters at or before their `upto_ordinal`.
import { and, asc, desc, eq, lt, lte } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type DB, type Sqlite } from '../db/client.js';
import type { AiService } from '../ai/service.js';
import { fence, STYLE, UNTRUSTED } from '../ai/prompts.js';
import { sentences, tokens } from '../lib/text.js';
import { readBoundary } from '../library/reading.js';

const memorySchema = z.object({
  summary: z.string().min(1).max(2000),
  key_points: z.array(z.string().max(300)).max(8).default([]),
  characters: z.array(z.object({ name: z.string().min(1).max(80), description: z.string().max(300) })).max(15).default([]),
  concepts: z.array(z.object({ name: z.string().min(1).max(80), description: z.string().max(300) })).max(15).default([]),
  events: z.array(z.string().max(300)).max(12).default([]),
  definitions: z.array(z.object({ term: z.string().min(1).max(80), meaning: z.string().max(300) })).max(12).default([]),
});
type ChapterMemory = z.infer<typeof memorySchema>;

export interface EntityNote {
  name: string;
  kind: 'character' | 'concept';
  notes: { chapterIdx: number; text: string }[];
}

const CHUNK = 5000;

// ---- demo (no model): extractive summaries and heuristic entities ---------
function demoMemory(text: string): ChapterMemory {
  const sents = sentences(text);
  const freq = new Map<string, number>();
  for (const t of tokens(text)) freq.set(t, (freq.get(t) ?? 0) + 1);
  const scored = sents.map((s, i) => ({ s, i, score: tokens(s).reduce((a, t) => a + (freq.get(t) ?? 0), 0) / Math.sqrt(tokens(s).length + 1) }));
  const top = scored.sort((a, b) => b.score - a.score).slice(0, 5).sort((a, b) => a.i - b.i);
  // Names: capitalised words that are not sentence-initial and recur
  const caps = new Map<string, number>();
  for (const s of sents) {
    const words = s.split(/\s+/).slice(1);
    for (const w of words) {
      const m = w.match(/^([A-Z][a-z]{2,})[^a-zA-Z]*$/);
      if (m) caps.set(m[1], (caps.get(m[1]) ?? 0) + 1);
    }
  }
  const characters = [...caps.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name]) => ({ name, description: sents.find((s) => s.includes(name)) ?? '' }));
  const definitions = sents
    .map((s) => s.match(/^(?:The |An? )?([A-Za-z][A-Za-z -]{2,40}?) (?:is|are|means) (?:the |a |an )?(.{10,200})$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .slice(0, 6)
    .map((m) => ({ term: m[1], meaning: m[2] }));
  return {
    summary: top.slice(0, 3).map((t) => t.s).join(' '),
    key_points: top.slice(3).map((t) => t.s),
    characters,
    concepts: definitions.map((d) => ({ name: d.term, description: d.meaning })),
    events: top.slice(0, 3).map((t) => t.s),
    definitions,
  };
}

async function modelMemory(ai: AiService, bookTitle: string, chapterTitle: string, text: string): Promise<{ mem: ChapterMemory; model: string } | null> {
  const route = ai.route('memory', { bookContent: true });
  if (route.demo) return null;
  const system = [
    'You maintain spoiler-free reading notes for one chapter of a book.',
    'Use only the chapter text given. Do not add knowledge from outside the text, even if you recognise the book.',
    STYLE,
    UNTRUSTED,
  ].join(' ');
  // Long chapters: summarise chunks first, then combine the chunk notes.
  let material = text;
  if (text.length > CHUNK) {
    const parts: string[] = [];
    for (let i = 0; i < text.length; i += CHUNK) {
      const res = await ai.call(route, { system, user: `Summarise this part of "${chapterTitle}" in at most 120 words, keeping names and key facts.\n${fence(text.slice(i, i + CHUNK))}`, maxTokens: 260 });
      parts.push(res.text);
    }
    material = parts.join('\n\n');
  }
  const user = [
    `Book: ${bookTitle}`,
    `Chapter: ${chapterTitle}`,
    `Chapter text${text.length > CHUNK ? ' (as summarised notes)' : ''}:\n${fence(material)}`,
    'Reply with JSON only, in this shape:',
    '{"summary":"80-150 words","key_points":["..."],"characters":[{"name":"...","description":"who they are in this chapter"}],"concepts":[{"name":"...","description":"..."}],"events":["..."],"definitions":[{"term":"...","meaning":"..."}]}',
    'Use empty arrays when something does not apply (for example no characters in a non-fiction chapter).',
  ].join('\n\n');
  const res = await ai.callJson(route, { system, user, maxTokens: 900 }, memorySchema);
  return { mem: res.value, model: `${res.provider}:${res.model}` };
}

// Process every fully-read chapter that has no memory yet, in order.
export async function buildBookMemory(db: DB, sqlite: Sqlite, ai: AiService, bookId: number): Promise<number> {
  const book = db.select().from(schema.books).where(eq(schema.books.id, bookId)).get();
  if (!book) return 0;
  const boundary = readBoundary(db, bookId);
  // Only chapters entirely within the boundary are eligible: never summarise unread text.
  const chapters = db
    .select()
    .from(schema.chapters)
    .where(and(eq(schema.chapters.bookId, bookId), lte(schema.chapters.endOrdinal, boundary)))
    .orderBy(asc(schema.chapters.idx))
    .all();
  let built = 0;
  for (const ch of chapters) {
    const exists = db
      .select({ id: schema.chapterSummaries.id })
      .from(schema.chapterSummaries)
      .where(and(eq(schema.chapterSummaries.bookId, bookId), eq(schema.chapterSummaries.chapterIdx, ch.idx), eq(schema.chapterSummaries.uptoOrdinal, ch.endOrdinal)))
      .get();
    if (exists) continue;
    const rows = sqlite.prepare('SELECT text FROM passages WHERE book_id = ? AND ordinal BETWEEN ? AND ? ORDER BY ordinal').all(bookId, ch.startOrdinal, ch.endOrdinal) as { text: string }[];
    const text = rows.map((r) => r.text).join('\n\n');
    let mem: ChapterMemory;
    let model: string | null = null;
    let isDemo = false;
    try {
      const res = await modelMemory(ai, book.title, ch.title, text);
      if (res) ({ mem, model } = res);
      else {
        mem = demoMemory(text);
        isDemo = true;
      }
    } catch {
      // Model failed: keep the reading experience working with an extractive fallback.
      mem = demoMemory(text);
      isDemo = true;
    }
    saveChapterMemory(db, sqlite, bookId, ch, mem, model, isDemo);
    built++;
  }
  return built;
}

function saveChapterMemory(
  db: DB,
  sqlite: Sqlite,
  bookId: number,
  ch: typeof schema.chapters.$inferSelect,
  mem: ChapterMemory,
  model: string | null,
  isDemo: boolean,
) {
  db.transaction((tx) => {
    tx.insert(schema.chapterSummaries)
      .values({ bookId, chapterIdx: ch.idx, uptoOrdinal: ch.endOrdinal, summary: mem.summary, keyPoints: JSON.stringify(mem.key_points), isDemo, model, createdAt: Date.now() })
      .onConflictDoNothing()
      .run();

    // Entities with the first passage (inside this chapter or earlier) that mentions them
    const addEntity = (kind: 'character' | 'concept', name: string) => {
      const norm = name.toLowerCase().trim();
      const q = `"${norm.replace(/"/g, '')}"`;
      let first = ch.startOrdinal;
      try {
        const row = sqlite
          .prepare(
            `SELECT min(p.ordinal) AS o FROM passages_fts f JOIN passages p ON p.id = f.rowid WHERE passages_fts MATCH ? AND p.book_id = ? AND p.ordinal <= ?`,
          )
          .get(q, bookId, ch.endOrdinal) as { o: number | null };
        first = row.o ?? ch.startOrdinal;
      } catch {
        // unusual characters in a name can make an invalid FTS query; keep the chapter start
      }
      tx.insert(schema.bookEntities).values({ bookId, kind, name, normalizedName: norm, firstSeenOrdinal: first }).onConflictDoNothing().run();
    };
    mem.characters.forEach((c) => addEntity('character', c.name));
    mem.concepts.forEach((c) => addEntity('concept', c.name));

    // Snapshot chain: previous snapshot (strictly earlier) + this chapter.
    const prevSnap = (kind: string) =>
      tx
        .select()
        .from(schema.memorySnapshots)
        .where(and(eq(schema.memorySnapshots.bookId, bookId), eq(schema.memorySnapshots.kind, kind), lt(schema.memorySnapshots.uptoOrdinal, ch.endOrdinal)))
        .orderBy(desc(schema.memorySnapshots.uptoOrdinal))
        .limit(1)
        .get();
    const save = (kind: string, content: unknown) =>
      tx.insert(schema.memorySnapshots)
        .values({ bookId, kind, chapterIdx: ch.idx, uptoOrdinal: ch.endOrdinal, content: JSON.stringify(content), isDemo, createdAt: Date.now() })
        .onConflictDoNothing()
        .run();

    const entities: Record<string, EntityNote> = JSON.parse(prevSnap('entities')?.content ?? '{}');
    for (const c of mem.characters) {
      const k = c.name.toLowerCase();
      entities[k] ??= { name: c.name, kind: 'character', notes: [] };
      if (c.description) entities[k].notes.push({ chapterIdx: ch.idx, text: c.description });
    }
    for (const c of mem.concepts) {
      const k = c.name.toLowerCase();
      entities[k] ??= { name: c.name, kind: 'concept', notes: [] };
      if (c.description) entities[k].notes.push({ chapterIdx: ch.idx, text: c.description });
    }
    save('entities', entities);

    const timeline: { chapterIdx: number; text: string }[] = JSON.parse(prevSnap('timeline')?.content ?? '[]');
    timeline.push(...mem.events.map((e) => ({ chapterIdx: ch.idx, text: e })));
    save('timeline', timeline);

    const learned: { chapterIdx: number; text: string }[] = JSON.parse(prevSnap('learned')?.content ?? '[]');
    learned.push(...mem.key_points.map((k) => ({ chapterIdx: ch.idx, text: k })));
    learned.push(...mem.definitions.map((d) => ({ chapterIdx: ch.idx, text: `${d.term}: ${d.meaning}` })));
    save('learned', learned);
  });
}

// Latest snapshot that is allowed at this boundary (upto_ordinal <= boundary).
export function snapshotAt<T>(db: DB, bookId: number, kind: string, boundary: number): { content: T; chapterIdx: number; isDemo: boolean } | null {
  const row = db
    .select()
    .from(schema.memorySnapshots)
    .where(and(eq(schema.memorySnapshots.bookId, bookId), eq(schema.memorySnapshots.kind, kind), lte(schema.memorySnapshots.uptoOrdinal, boundary)))
    .orderBy(desc(schema.memorySnapshots.uptoOrdinal))
    .limit(1)
    .get();
  return row ? { content: JSON.parse(row.content) as T, chapterIdx: row.chapterIdx, isDemo: row.isDemo } : null;
}

export function summariesAt(db: DB, bookId: number, boundary: number) {
  return db
    .select()
    .from(schema.chapterSummaries)
    .where(and(eq(schema.chapterSummaries.bookId, bookId), lte(schema.chapterSummaries.uptoOrdinal, boundary)))
    .orderBy(asc(schema.chapterSummaries.chapterIdx))
    .all();
}

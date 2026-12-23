// Imports Kindle "My Clippings.txt" (copied from the Kindle's documents folder
// over USB). Entries are separated by "==========" lines:
//   Book Title (Author Name)
//   - Your Highlight on page 12 | Location 170-172 | Added on Monday, 1 January 2024 10:00:00
//   <blank>
//   highlighted text
import { and, eq, sql } from 'drizzle-orm';
import { schema, type DB, OWNER_ID } from '../db/client.js';
import { dedupeKey, tokenSet, jaccard } from '../lib/text.js';

export interface Clipping {
  title: string;
  author: string;
  kind: 'highlight' | 'note' | 'bookmark';
  location: string;
  text: string;
}

export function parseClippings(raw: string): Clipping[] {
  const out: Clipping[] = [];
  for (const entry of raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/^==========\s*$/m)) {
    const lines = entry.split('\n').map((l) => l.replace(/^\uFEFF/, '').trim());
    while (lines.length && !lines[0]) lines.shift();
    if (lines.length < 2) continue;
    const head = lines[0];
    const m = head.match(/^(.*)\(([^()]*)\)\s*$/);
    const title = (m ? m[1] : head).trim();
    const author = (m ? m[2] : '').trim();
    const metaLine = lines[1];
    const kind: Clipping['kind'] = /note|नोट/i.test(metaLine) ? 'note' : /bookmark|बुकमार्क/i.test(metaLine) ? 'bookmark' : 'highlight';
    const location = (metaLine.match(/(?:Location|Loc\.|location)\s+([\d-]+)/)?.[1] ?? metaLine.match(/page\s+([\d-]+)/i)?.[1] ?? '').trim();
    const text = lines.slice(2).join('\n').trim();
    if (kind !== 'bookmark' && text) out.push({ title, author, kind, location, text });
  }
  return out;
}

// Stores clippings as highlights. Each is linked to a library book with a
// matching title when possible, and to the closest passage within it.
export function importClippings(db: DB, sqlite: import('better-sqlite3').Database, raw: string) {
  const clippings = parseClippings(raw);
  const books = db.select({ id: schema.books.id, title: schema.books.title }).from(schema.books).where(eq(schema.books.userId, OWNER_ID)).all();
  let added = 0;
  let linked = 0;
  for (const c of clippings) {
    const ts = tokenSet(c.title);
    const book = books.map((b) => ({ b, s: jaccard(ts, tokenSet(b.title)) })).sort((a, z) => z.s - a.s)[0];
    const bookId = book && book.s >= 0.6 ? book.b.id : null;
    let ordinal: number | null = null;
    if (bookId) {
      // Find the passage containing the most distinctive words of the clipping
      const words = [...tokenSet(c.text)].filter((w) => w.length > 3).slice(0, 8);
      if (words.length) {
        const q = words.map((w) => `"${w.replace(/"/g, '')}"`).join(' OR ');
        const row = sqlite
          .prepare(
            `SELECT p.ordinal FROM passages_fts f JOIN passages p ON p.id = f.rowid
             WHERE passages_fts MATCH ? AND p.book_id = ? ORDER BY bm25(passages_fts) LIMIT 1`,
          )
          .get(q, bookId) as { ordinal: number } | undefined;
        ordinal = row?.ordinal ?? null;
      }
    }
    const key = dedupeKey('clip', c.title, c.text);
    const res = db
      .insert(schema.highlights)
      .values({
        userId: OWNER_ID,
        bookId,
        ordinal,
        text: c.kind === 'note' ? c.text : c.text,
        note: c.kind === 'note' ? 'Kindle note' : null,
        source: 'kindle_clippings',
        sourceTitle: c.author ? `${c.title} (${c.author})` : c.title,
        dedupeKey: key,
        createdAt: Date.now(),
      })
      .onConflictDoNothing()
      .run();
    if (res.changes) {
      added++;
      if (bookId) linked++;
    }
  }
  return { found: clippings.length, added, linked };
}

export function countHighlights(db: DB, bookId?: number) {
  const where = bookId ? and(eq(schema.highlights.userId, OWNER_ID), eq(schema.highlights.bookId, bookId)) : eq(schema.highlights.userId, OWNER_ID);
  return db.select({ n: sql<number>`count(*)` }).from(schema.highlights).where(where).get()?.n ?? 0;
}

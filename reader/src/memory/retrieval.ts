// Spoiler-safe retrieval.
// 1. FILTER: candidates come only from passages with ordinal <= boundary.
// 2. RANK: BM25 is computed in JS with corpus statistics (document count,
//    document frequencies, average length) taken ONLY from the permitted
//    passages, so unread text cannot even influence ranking weights.
import type { Sqlite } from '../db/client.js';
import { tokens } from '../lib/text.js';

export interface Hit {
  id: number;
  ordinal: number;
  chapterIdx: number;
  text: string;
  score: number;
}

// Build an FTS5 query of OR'ed quoted terms (quotes neutralise FTS syntax in user input).
export function ftsQuery(terms: string[]): string | null {
  const clean = [...new Set(terms.map((t) => t.replace(/["*^:()]/g, '').trim()).filter((t) => t.length > 1))].slice(0, 12);
  if (!clean.length) return null;
  return clean.map((t) => `"${t}"*`).join(' OR ');
}

export function searchPermitted(sqlite: Sqlite, bookId: number, boundary: number, query: string, limit = 8): Hit[] {
  const terms = tokens(query);
  const q = ftsQuery(terms);
  if (!q || boundary < 0) return [];
  // Filtering happens here, in the same statement as the match, before any ranking.
  const candidates = sqlite
    .prepare(
      `SELECT p.id, p.ordinal, p.chapter_idx AS chapterIdx, p.text
         FROM passages_fts f JOIN passages p ON p.id = f.rowid
        WHERE passages_fts MATCH ? AND p.book_id = ? AND p.ordinal <= ?
        LIMIT 400`,
    )
    .all(q, bookId, boundary) as Omit<Hit, 'score'>[];
  if (!candidates.length) return [];

  // Corpus statistics restricted to the permitted range.
  const stats = sqlite
    .prepare('SELECT count(*) AS n, avg(char_count) AS avgLen FROM passages WHERE book_id = ? AND ordinal <= ?')
    .get(bookId, boundary) as { n: number; avgLen: number };
  const df = new Map<string, number>();
  const dfStmt = sqlite.prepare(
    `SELECT count(*) AS c FROM passages_fts f JOIN passages p ON p.id = f.rowid
      WHERE passages_fts MATCH ? AND p.book_id = ? AND p.ordinal <= ?`,
  );
  const uniq = [...new Set(terms)].slice(0, 12);
  for (const t of uniq) {
    const tq = ftsQuery([t]);
    df.set(t, tq ? (dfStmt.get(tq, bookId, boundary) as { c: number }).c : 0);
  }

  const k1 = 1.2;
  const b = 0.75;
  const scored = candidates.map((c) => {
    const toks = tokens(c.text);
    const len = c.text.length;
    let score = 0;
    for (const t of uniq) {
      const tf = toks.filter((x) => x === t || x.startsWith(t)).length;
      if (!tf) continue;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (stats.n - n + 0.5) / (n + 0.5));
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * len) / (stats.avgLen || 1))));
    }
    return { ...c, score };
  });
  return scored.sort((a, z) => z.score - a.score).slice(0, limit);
}

// Does the query match anything AFTER the boundary? Only a count is returned;
// future text is never read into memory or sent anywhere.
export function matchesFuture(sqlite: Sqlite, bookId: number, boundary: number, query: string): number {
  const q = ftsQuery(tokens(query));
  if (!q) return 0;
  return (
    sqlite
      .prepare(
        `SELECT count(*) AS c FROM passages_fts f JOIN passages p ON p.id = f.rowid
          WHERE passages_fts MATCH ? AND p.book_id = ? AND p.ordinal > ?`,
      )
      .get(q, bookId, boundary) as { c: number }
  ).c;
}

// Count permitted vs future passages containing an exact term (used by the leak guard).
export function termPresence(sqlite: Sqlite, bookId: number, boundary: number, term: string) {
  const q = `"${term.replace(/"/g, '')}"`;
  const row = sqlite
    .prepare(
      `SELECT sum(CASE WHEN p.ordinal <= ? THEN 1 ELSE 0 END) AS seen,
              sum(CASE WHEN p.ordinal > ? THEN 1 ELSE 0 END) AS future
         FROM passages_fts f JOIN passages p ON p.id = f.rowid
        WHERE passages_fts MATCH ? AND p.book_id = ?`,
    )
    .get(boundary, boundary, q, bookId) as { seen: number | null; future: number | null };
  return { seen: row.seen ?? 0, future: row.future ?? 0 };
}

export function passagesInRange(sqlite: Sqlite, bookId: number, from: number, to: number, maxChars: number) {
  const rows = sqlite
    .prepare('SELECT id, ordinal, chapter_idx AS chapterIdx, text FROM passages WHERE book_id = ? AND ordinal BETWEEN ? AND ? ORDER BY ordinal')
    .all(bookId, from, to) as Omit<Hit, 'score'>[];
  // Evenly sample long ranges so the evidence covers the whole stretch.
  const total = rows.reduce((a, r) => a + r.text.length, 0);
  if (total <= maxChars) return rows;
  const keepEvery = Math.ceil(total / maxChars);
  return rows.filter((_, i) => i % keepEvery === 0);
}

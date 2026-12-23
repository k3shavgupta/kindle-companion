// KOReader pages are layout-dependent. Keep excerpts separate from the imported
// book's progress and notes, and let the existing nightly job create FSRS cards.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { fence, NO_SPOILERS, UNTRUSTED } from '../ai/prompts.js';
import type { Sqlite } from '../db/client.js';
import type { Ctx } from '../jobs/tasks.js';
import { sentences, sha256, tokenSet } from '../lib/text.js';
import { DAY_MS } from '../lib/time.js';
import { createCard, dayStart, qualityProblem } from '../revision/cards.js';

const clean = (max: number) => z.string().max(max).regex(/^[^\0]*$/).transform((s) => s.replace(/\s+/g, ' ').trim());
const batch = z.object({
  items: z.array(z.object({
    book: clean(256).pipe(z.string().min(1)),
    title: clean(300),
    chapter: clean(300),
    page: z.number().int().min(1).max(99_999_999),
    text: clean(4500).pipe(z.string().min(1)),
    highlighted: z.boolean(),
  })).min(1).max(8),
});

interface Capture {
  digest: string;
  label: string;
  passage: string;
}

function trim(sqlite: Sqlite) {
  sqlite.prepare('DELETE FROM koreader_captures WHERE added <= ?').run(Date.now() - 7 * DAY_MS);
  sqlite.exec(`DELETE FROM koreader_captures WHERE rowid IN (
    SELECT rowid FROM koreader_captures WHERE passage IS NOT NULL
    ORDER BY marked DESC, added DESC, rowid DESC LIMIT -1 OFFSET 80
  )`);
}

export function registerKoreader(app: FastifyInstance, { sqlite }: Ctx) {
  // Holds only short-lived work. A processed item keeps a receipt for offline
  // retries, with no retained text or label beyond what is on the card itself.
  sqlite.exec(`CREATE TABLE IF NOT EXISTS koreader_captures (
    digest TEXT PRIMARY KEY, location TEXT NOT NULL, label TEXT, passage TEXT,
    marked INTEGER NOT NULL, added INTEGER NOT NULL, created INTEGER
  )`);
  trim(sqlite);
  const store = sqlite.transaction((items: z.infer<typeof batch>['items']) => {
    trim(sqlite);
    const save = sqlite.prepare(`INSERT INTO koreader_captures (digest, location, label, passage, marked, added)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(digest) DO UPDATE SET marked = max(marked, excluded.marked)`);
    const removePage = sqlite.prepare('DELETE FROM koreader_captures WHERE location = ? AND marked = 0 AND passage IS NOT NULL');
    const marked = sqlite.prepare('SELECT 1 FROM koreader_captures WHERE location = ? AND marked = 1');
    for (const item of items) {
      // Skip headings and page numbers without blocking the rest of an offline batch.
      if (!/\S+\s+\S+\s+\S+/.test(item.text)) continue;
      const location = sha256(item.book + '\0' + item.page);
      if (item.highlighted) removePage.run(location);
      else if (marked.get(location)) continue;
      const label = ['KOReader', item.title, item.chapter, 'p. ' + item.page].filter(Boolean).join(' · ');
      save.run(sha256(item.book + '\0' + item.text.toLowerCase()), location, label, item.text, Number(item.highlighted), Date.now());
    }
    trim(sqlite);
  });
  app.post('/api/koreader/capture', { bodyLimit: 128 * 1024 }, async (req, reply) => {
    if (req.device?.kind !== 'koreader') return reply.code(403).send({ error: 'Pair the KOReader plugin first.' });
    const data = batch.safeParse(req.body);
    if (!data.success) return reply.code(400).send({ error: 'Invalid KOReader excerpts.' });
    store.immediate(data.data.items);
    return { ok: true };
  });
}

const qa = z.object({ question: z.string().trim().min(8).max(280), answer: z.string().trim().min(1).max(180) });
const word = /[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu;

function cloze(text: string) {
  const candidates = sentences(text).filter((s) => s.length <= 370).sort((a, b) => b.length - a.length);
  for (const line of candidates) {
    const words = line.match(word) ?? [];
    if (words.length < 3) continue;
    const answer = words.sort((a, b) => b.length - a.length)[0];
    if (!answer || answer.length < 3) continue;
    const question = line.replace(word, (w) => w.toLowerCase() === answer.toLowerCase() ? '_____' : w);
    if (!qualityProblem(question, answer, 'cloze')) return { kind: 'cloze' as const, question, answer };
  }
}

async function draft({ ai }: Ctx, text: string) {
  const route = ai.route('flashcards', { bookContent: true });
  // route() keeps book text local unless AI_ALLOW_EXTERNAL_BOOK_CONTENT=true
  if (!route.demo) {
    try {
      const { value } = await ai.callJson(route, {
        system: [UNTRUSTED, NO_SPOILERS, 'Write a single, self-contained recall question about the main idea in the same language as the text. Copy the short answer verbatim from the text.'].join(' '),
        user: fence(text.slice(0, 2400)) + '\nReturn JSON only: {"question":"...?", "answer":"..."}',
        maxTokens: 150,
      }, qa);
      const { question, answer } = value;
      const source = tokenSet(text);
      const exact = new RegExp('(?<![\\p{L}\\p{M}\\p{N}])' + answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{M}\\p{N}])', 'iu').exec(text);
      if (exact && /[\p{L}\p{N}]/u.test(answer) && question.endsWith('?') &&
          [...tokenSet(question)].some((w) => source.has(w)) &&
          (question.match(/\d+/g) ?? []).every((n) => text.includes(n)) &&
          !qualityProblem(question, answer, 'qa')) {
        return { kind: 'qa' as const, question, answer: exact[0] };
      }
    } catch {
      // A failed local model must not block the other sources in the nightly job.
    }
  }
  return cloze(text);
}

export async function koreaderCards(ctx: Ctx, budget: number) {
  const { sqlite, db } = ctx;
  trim(sqlite);
  const today = sqlite.prepare('SELECT count(*) FROM koreader_captures WHERE created >= ?').pluck();
  const remaining = () => Math.max(0, 5 - Number(today.get(dayStart())));
  const queue = sqlite.prepare(`SELECT digest, label, passage FROM koreader_captures
    WHERE passage IS NOT NULL ORDER BY marked DESC, added DESC, rowid DESC LIMIT ?`)
    .all(Math.min(remaining(), Math.max(0, budget))) as Capture[];
  let made = 0;
  for (const item of queue) {
    // Never hold a write transaction while waiting for the model. A second
    // worker, a new highlight or expiration can invalidate the queued page.
    const card = await draft(ctx, item.passage);
    const save = sqlite.transaction(() => {
      if (!remaining()) return false;
      const claimed = sqlite.prepare(`UPDATE koreader_captures SET passage = NULL, label = NULL
        WHERE digest = ? AND passage IS NOT NULL AND added > ?`).run(item.digest, Date.now() - 7 * DAY_MS);
      if (!claimed.changes) return false;
      const result = card && createCard(db, { ...card, sourceType: 'book', sourceLabel: item.label });
      if (!result?.ok) {
        sqlite.prepare('DELETE FROM koreader_captures WHERE digest = ?').run(item.digest);
        return false;
      }
      sqlite.prepare('UPDATE koreader_captures SET created = ?, added = ? WHERE digest = ?')
        .run(Date.now(), Date.now(), item.digest);
      return true;
    });
    if (save.immediate()) made++;
  }
  return made;
}

// Explicit whole-library search. Never use this for a current-book recap.
// Source names, locations and quotations are assembled here, never by the model.
import { z } from 'zod';
import { OWNER_ID } from '../db/client.js';
import { FAITHFUL, STYLE, UNTRUSTED, fence } from '../ai/prompts.js';
import { extractJson } from '../ai/service.js';
import type { Ctx } from '../jobs/tasks.js';
import { tokens } from '../lib/text.js';

const mark = z.object({
  title: z.string().trim().min(1).max(300),
  page: z.number().int().positive().max(99999999).optional(),
  text: z.string().trim().min(1).max(1400),
});
export const libraryQuery = z.object({
  question: z.string().trim().min(2).max(480),
  scope: z.enum(['highlights', 'all']),
  highlights: z.array(mark).max(12).default([]),
});
type Query = z.infer<typeof libraryQuery>;
type Source = { title: string; location: string; text: string };
const ignore = new Set('books read reading author authors library highlights highlighted highlight across say says said learned learn teach explain compare find show ideas advice give examples discuss'.split(' '));
const line = (s: string) => s.replace(/\s+/g, ' ').trim();
const textWindow = (text: string, terms: string[]) => {
  const s = line(text);
  if (s.length <= 650) return s;
  const index = terms.map(t => s.toLowerCase().indexOf(t)).find(i => i >= 0) ?? 0;
  const start = Math.max(0, Math.min(index - 130, s.length - 650));
  return (start ? '…' : '') + s.slice(start, start + 650) + (start + 650 < s.length ? '…' : '');
};

export function sourcesFor({ sqlite }: Ctx, query: Query): Source[] {
  const terms = [...new Set(tokens(query.question).filter(t => !ignore.has(t)))].slice(0, 8);
  const seen = new Set<string>();
  const sources: Source[] = [];
  function add(s: Source) {
    const key = line(s.text).toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    sources.push({ title: line(s.title), location: line(s.location), text: textWindow(s.text, terms) });
  }
  const marks = query.highlights.map(h => ({ title: h.title, location: 'Kindle highlight' + (h.page ? ' · p. ' + h.page : ''), text: h.text }));
  const saved = sqlite.prepare(`SELECT coalesce(b.title, h.source_title, 'Saved highlight') title, h.text,
    'Highlight' || CASE WHEN h.ordinal IS NULL THEN '' ELSE ' · passage ' || (h.ordinal + 1) END location
    FROM highlights h LEFT JOIN books b ON b.id=h.book_id WHERE h.user_id=? ORDER BY h.created_at DESC`).all(OWNER_ID) as Source[];
  const ranked = [...marks, ...saved].map(s => {
    const words = tokens(s.text + ' ' + s.title);
    return { s, n: terms.filter(t => words.some(w => w.startsWith(t))).length };
  }).filter(m => m.n || !terms.length).sort((a, b) => b.n - a.n);
  for (const { s } of ranked) {
    if (sources.length >= (query.scope === 'all' ? 3 : 10)) break;
    add(s);
  }
  if (query.scope !== 'all' || !terms.length) return sources;
  // First try all terms. Broaden if there are too few matches. Use exact
  // indexed tokens for common terms so a broad query stays inexpensive.
  const words = terms.map(t => '"' + t.replaceAll('"', '') + '"');
  const search = sqlite.prepare(`SELECT b.id, b.title, p.text, p.ordinal, c.title chapter
    FROM passages_fts JOIN passages p ON p.id=passages_fts.rowid
    JOIN books b ON b.id=p.book_id
    LEFT JOIN chapters c ON c.book_id=b.id AND c.idx=p.chapter_idx
    WHERE passages_fts MATCH ? AND b.user_id=? AND b.status='ready' AND p.char_count >= 40
    ORDER BY rank LIMIT 90`);
  const counts = new Map<number, number>();
  const searches = [words.join(' AND ')];
  if (words.length > 1) searches.push(words.join(' OR '));
  if (words.length === 1 && terms[0].length >= 4) searches.push(words[0] + '*');
  for (const match of searches) {
    const hits = search.all(match, OWNER_ID) as { id: number; title: string; chapter: string; ordinal: number; text: string }[];
    for (const h of hits) {
      if ((counts.get(h.id) ?? 0) >= 2) continue;
      const before = sources.length;
      add({ title: h.title, location: [h.chapter, 'passage ' + (h.ordinal + 1)].filter(Boolean).join(' · '), text: h.text });
      if (sources.length > before) counts.set(h.id, (counts.get(h.id) ?? 0) + 1);
      if (sources.length >= 10) return sources;
    }
    if (counts.size >= 3) break;
  }
  return sources;
}

const synthesis = z.object({ points: z.array(z.object({
  text: z.string().trim().min(1).max(420).regex(/^[^\[\]\r\n]+$/),
  ids: z.array(z.number().int().positive()).min(1).max(3),
})).max(4) });

export async function askLibrary(ctx: Ctx, query: Query) {
  const found = sourcesFor(ctx, query);
  const none = query.scope === 'highlights'
    ? 'No matching highlights. Highlight a passage in a book or try a different keyword.'
    : 'No matching passages. Try a name or a specific topic.';
  if (!found.length) return { answer: none, sources: [], generated: false };
  const fallback = { answer: 'Matching passages · no AI summary available', sources: found.slice(0, 5), generated: false };
  let timer: NodeJS.Timeout | undefined;
  try {
    const route = ctx.ai.route('memory', { bookContent: true });
    if (route.demo) return fallback;
    const result = await Promise.race([
      ctx.ai.call(route, {
        system: [STYLE, FAITHFUL, UNTRUSTED,
          'Use only the supplied passages. Answer in the language of the question. Compare sources when relevant.',
          'Return JSON only, {"points":[{"text":"one short claim","ids":[1]}]}. At most 4 claims. Each needs the IDs of its supporting passages. No citations in text. If unsupported return {"points":[]}.'].join(' '),
        user: fence(JSON.stringify({ question: query.question, sources: found.map((s, i) => ({ id: i + 1, ...s })) })),
        json: true, maxTokens: 500, temperature: 0,
      }),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), Math.min(ctx.cfg.AI_SYNC_WAIT_MS, 21000)); }),
    ]);
    if (!result) return fallback;
    const parsed = synthesis.safeParse(extractJson(result.text));
    if (!parsed.success) return fallback;
    const sources: Source[] = [];
    const points: string[] = [];
    for (const p of parsed.data.points) {
      if (p.ids.some(id => !found[id - 1])) continue;
      const refs = [...new Set(p.ids)].map(id => {
        const s = found[id - 1];
        if (!sources.includes(s)) sources.push(s);
        return '[' + (sources.indexOf(s) + 1) + ']';
      });
      points.push(p.text + ' ' + refs.join(' '));
    }
    if (!points.length) return { ...fallback, answer: 'I couldn’t verify an answer. Here are the closest matches.' };
    return { answer: points.join('\n\n'), sources, generated: true };
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

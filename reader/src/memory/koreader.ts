import { NO_SPOILERS, UNTRUSTED, fence } from '../ai/prompts.js';
import { extractJson } from '../ai/service.js';
import type { Ctx } from '../jobs/tasks.js';
import { tokenSet } from '../lib/text.js';

type Excerpt = { page: number; order: number; text: string; matches: string[] };
const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const notFound = "I couldn't find that in the earlier passages. Try a name or a page number.";

// The device sends one line of text per page. Discard malformed blocks in
// full so a missing separator can't attach later text to an earlier page.
function shortlist(previous: string, question: string, cutoff: number): Excerpt[] {
  if (!Number.isSafeInteger(cutoff) || cutoff <= 1) return [];
  const wanted = question.match(/(?:\bpage|पृष्ठ)\s+(\d+)/iu)?.[1];
  const terms = tokenSet(question);
  const frequency = new Map<string, number>();
  const candidates: Excerpt[] = [];
  for (const block of previous.replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    const record = /^\[Page ([1-9]\d{0,7})\]\n(.+)$/u.exec(block.trim());
    if (!record) continue;
    const page = Number(record[1]);
    if (page >= cutoff || (wanted && page !== Number(wanted))) continue;
    if (/\[Page \d+\]/i.test(record[2])) continue;
    for (const { segment } of segmenter.segment(record[2])) {
      const text = segment.trim();
      if (!/[\p{L}\p{N}]/u.test(text)) continue;
      const matches = [...tokenSet(text)].filter((term) => terms.has(term));
      for (const term of matches) frequency.set(term, (frequency.get(term) ?? 0) + 1);
      candidates.push({ page, order: candidates.length, text, matches });
    }
  }
  // Favour distinctive names, then recent pages. Share the prompt budget
  // across pages when the reader asks for a general recap.
  const score = (item: Excerpt) => item.matches.reduce((n, term) => n + 1 / frequency.get(term)!, 0);
  candidates.sort((a, b) => score(b) - score(a) || b.page - a.page);
  const choices: Excerpt[] = [];
  const counts = new Map<number, number>();
  let space = 3900;
  for (const item of candidates) {
    const count = counts.get(item.page) ?? 0;
    if (!item.matches.length && count >= 4) continue;
    const bytes = Buffer.byteLength(item.text);
    if (bytes > space) continue;
    choices.push(item);
    space -= bytes;
    counts.set(item.page, count + 1);
    if (choices.length >= 22) break;
  }
  return choices;
}

function render(heading: string, selected: Excerpt[]) {
  selected.sort((a, b) => a.page - b.page || a.order - b.order);
  return [heading, ...selected.map((s) => `Page ${s.page}\n${s.text}`)].join('\n\n');
}

/** Use this device's current page, even if a browser has read further. */
export async function recallEarlier(ctx: Ctx, previous: string, question: string, page: number): Promise<string> {
  const choices = shortlist(previous, question, page);
  if (!choices.length) return 'No earlier text is available for this request. Try a previous page with selectable text.';
  const fallback = () => render('Earlier excerpts · AI selection unavailable', choices.slice(0, 3));
  const { ai } = ctx;
  let timer: NodeJS.Timeout | undefined;
  try {
    const route = ai.route('memory', { bookContent: true });
    // route() already keeps book text local unless AI_ALLOW_EXTERNAL_BOOK_CONTENT=true
    if (route.demo) return fallback();
    const system = [
      NO_SPOILERS, UNTRUSTED,
      'Choose up to three sentence IDs that answer the question, or the main events for a recap.',
      'Return only JSON like {"ids":[1,2]}. If the answer is absent return {"ids":[]}.',
    ].join(' ');
    const user = fence(JSON.stringify({
      question: question.trim() || 'Recap earlier events.',
      sentences: choices.map((s, i) => ({ id: i + 1, text: s.text })),
    }));
    // A busy CPU should not keep the reader waiting past the Kindle timeout.
    const reply = await Promise.race([
      ai.call(route, { system, user, maxTokens: 60, temperature: 0, json: true }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.min(20_000, ctx.cfg.AI_SYNC_WAIT_MS)); }),
    ]);
    if (!reply) return fallback();
    const result = extractJson(reply.text);
    if (!result || typeof result !== 'object' || !('ids' in result) || !Array.isArray(result.ids)) return fallback();
    if (!result.ids.length) {
      // An empty pick is the model's real answer, not an outage, so never call it "unavailable".
      // A question it can't answer gets the plain "couldn't find" reply.
      if (question.trim()) return notFound;
      // For a recap near the start of a book (front matter, notes), nothing stands out as an event.
      // Show the last few lines before this page instead, labelled for what they are.
      return render('Earlier pages · the last few lines before this page', choices.slice(0, 3));
    }
    // Treat the reply as untrusted indices. Only the original excerpts can be
    // rendered, never the model's prose, page labels or invented quotations.
    const selected = new Set<Excerpt>();
    for (const id of result.ids) {
      const n = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) selected.add(choices[n - 1]);
      if (selected.size === 3) break;
    }
    return selected.size ? render('From earlier pages', [...selected]) : fallback();
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
  }
}

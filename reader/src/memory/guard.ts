// Spoiler leak guard for model answers.
// A model's pretrained knowledge can contain spoilers for well-known books,
// and an answer may also echo something it inferred. Before showing an
// answer we look for distinctive words (names, rare terms) that appear in
// the UNREAD part of this book but nowhere in the part the reader has seen,
// nor in their question. Any such word blocks the answer.
import type { Sqlite } from '../db/client.js';
import { termPresence } from './retrieval.js';

export const NOT_REACHED = "You haven't reached that part of the book yet.";

// Candidate words: capitalised words and longer words, deduplicated.
function distinctiveWords(answer: string): string[] {
  const words = answer.normalize('NFKC').match(/[\p{L}\p{M}][\p{L}\p{M}'’-]{3,}/gu) ?? [];
  const out = new Set<string>();
  for (const w of words) {
    const clean = w.replace(/['’]s$/, '').replace(/['’-]+$/, '');
    if (clean.length >= 4) out.add(clean.toLowerCase());
  }
  return [...out].slice(0, 80);
}

export interface GuardResult {
  ok: boolean;
  leakedTerms: string[];
}

export function checkForLeaks(sqlite: Sqlite, bookId: number, boundary: number, answer: string, question: string): GuardResult {
  const asked = new Set(distinctiveWords(question));
  const leaked: string[] = [];
  for (const w of distinctiveWords(answer)) {
    if (asked.has(w)) continue;
    const { seen, future } = termPresence(sqlite, bookId, boundary, w);
    // Appears only in unread text -> the answer knows something the reader does not.
    if (future > 0 && seen === 0) leaked.push(w);
  }
  return { ok: leaked.length === 0, leakedTerms: leaked };
}

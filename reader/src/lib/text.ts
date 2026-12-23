// Text utilities shared by retrieval, deduplication and the spoiler guard.
import crypto from 'node:crypto';

export const sha256 = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');

const STOP = new Set(
  (
    'a an the and or but if then else of to in on at by for with from as is are was were be been being ' +
    'it its this that these those he she they them his her their we our you your i me my mine what which ' +
    'who whom whose when where why how does did do done has have had having not no yes so than too very can ' +
    'could should would will shall may might must about into over under after before again more most some ' +
    'such only own same other any each few both all just also there here up down out off once during while ' +
    'chapter chapters book page pages tell explain happened happen remind me please summary summarize'
  ).split(' '),
);

// Lowercased word tokens (Latin + Devanagari), stopwords removed.
export function tokens(text: string): string[] {
  const m = text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu) || [];
  return m.map((w) => w.replace(/['’]s$/, '').replace(/['’-]+$/, '')).filter((w) => w.length > 1 && !STOP.has(w));
}

export function tokenSet(text: string): Set<string> {
  return new Set(tokens(text));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

// Collapse whitespace but keep explicit line breaks (poetry, addresses).
export function normalizeSpace(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Split long text into chunks of at most `max` chars at sentence (then word) boundaries.
export function splitAtSentences(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?।]+(?:[.!?।]+["'”’)\]]*\s*|$)/g) || [text];
  const out: string[] = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = '';
  };
  for (const s of sentences) {
    if (s.length > max) {
      // A single huge sentence: fall back to word boundaries
      push();
      let piece = '';
      for (const w of s.split(/(\s+)/)) {
        if ((piece + w).length > max && piece.trim()) {
          out.push(piece.trim());
          piece = '';
        }
        piece += w;
      }
      cur = piece;
      continue;
    }
    if ((cur + s).length > max) push();
    cur += s;
  }
  push();
  return out;
}

// Sentences, for extractive summaries in demo mode.
export function sentences(text: string): string[] {
  return (text.match(/[^.!?।]+[.!?।]+["'”’)]*|[^.!?।]+$/g) || []).map((s) => s.trim()).filter((s) => s.length > 2);
}

export function truncateWords(text: string, maxWords: number): string {
  const words = text.split(/\s+/);
  if (words.length <= maxWords) return text;
  return words.slice(0, maxWords).join(' ') + '…';
}

export const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

export const hasDevanagari = (s: string) => /[\u0900-\u097F]/.test(s);

// Normalised key used for duplicate detection of cards/highlights.
export function dedupeKey(...parts: (string | number | null | undefined)[]): string {
  return sha256(
    parts
      .map((p) => String(p ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim())
      .join('|'),
  ).slice(0, 32);
}

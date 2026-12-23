// Spoiler-free questions about the book ("What happened in the previous
// chapter?", "Who is X?", ...). Every piece of evidence is restricted to
// passages <= the reading boundary, answers are grounded in that evidence,
// and the leak guard checks the final answer against unread text.
import { and, desc, eq } from 'drizzle-orm';
import { schema, type DB, type Sqlite, OWNER_ID } from '../db/client.js';
import type { AiService } from '../ai/service.js';
import { STYLE, UNTRUSTED, fence, LANGUAGE_RULE, NO_SPOILERS } from '../ai/prompts.js';
import { sha256, tokens, truncateWords } from '../lib/text.js';
import { getPrefs } from '../lib/prefs.js';
import { chapterAt, chaptersOf, readBoundary } from '../library/reading.js';
import { matchesFuture, passagesInRange, searchPermitted, type Hit } from './retrieval.js';
import { snapshotAt, summariesAt, type EntityNote } from './build.js';
import { checkForLeaks, NOT_REACHED } from './guard.js';

export const NOT_FOUND = "I couldn't find that in what you've read so far.";
export const SUGGESTED_QUESTIONS = [
  'What happened in the previous chapter?',
  'Remind me what happened last time.',
  'Summarize everything I have read.',
  'What have I learned so far?',
  'What should I remember from this chapter?',
  'What is the author trying to explain?',
];

type Intent = 'prev_chapter' | 'last_session' | 'summary_all' | 'who' | 'learned' | 'remember_chapter' | 'author_intent' | 'generic';

export function detectIntent(q: string): { intent: Intent; subject?: string } {
  const s = q.toLowerCase();
  if (/(previous|last|earlier) chapter|chapter before/.test(s)) return { intent: 'prev_chapter' };
  if (/last time|where (was|did) i|remind me/.test(s)) return { intent: 'last_session' };
  if (/summari[sz]e (everything|all|the book|what i)|everything i('ve| have) read|so far\??$/.test(s) && !/learn/.test(s)) return { intent: 'summary_all' };
  if (/learn(ed|t)? so far|what have i learn/.test(s)) return { intent: 'learned' };
  if (/remember from this chapter|key points|this chapter/.test(s)) return { intent: 'remember_chapter' };
  if (/author (trying|want|mean|argu)|author's (point|argument|message)|main (idea|argument)/.test(s)) return { intent: 'author_intent' };
  const who = q.match(/\b(?:who(?:'s| is| was| are)|tell me about|why is|why was|what about)\s+(.+?)(?:\s+important)?\s*\??$/i);
  if (who) return { intent: 'who', subject: who[1].replace(/^(the|a|an)\s+/i, '').trim() };
  return { intent: 'generic' };
}

export interface Evidence {
  label: string; // e.g. "Ch 3: The Storm"
  chapterIdx: number;
  text: string;
}

export interface QaAnswer {
  answer: string;
  refs: { chapterIdx: number; title: string }[];
  isDemo: boolean;
  notReached: boolean;
  boundary: number;
  reason?: string;
}

function gatherEvidence(db: DB, sqlite: Sqlite, bookId: number, boundary: number, question: string): { evidence: Evidence[]; intent: Intent } {
  const chapters = chaptersOf(db, bookId);
  const title = (idx: number) => chapters.find((c) => c.idx === idx)?.title ?? `Chapter ${idx + 1}`;
  const label = (idx: number) => `Ch ${idx + 1}: ${title(idx)}`;
  const fromHits = (hits: Pick<Hit, 'chapterIdx' | 'text'>[]) => hits.map((h) => ({ label: label(h.chapterIdx), chapterIdx: h.chapterIdx, text: h.text }));
  const summaries = summariesAt(db, bookId, boundary);
  const summaryEv = (s: (typeof summaries)[number]) => ({ label: `${label(s.chapterIdx)} (chapter summary)`, chapterIdx: s.chapterIdx, text: s.summary });
  const current = chapterAt(db, bookId, Math.max(0, boundary));
  const { intent, subject } = detectIntent(question);
  const ev: Evidence[] = [];

  switch (intent) {
    case 'prev_chapter': {
      if (!current) break;
      // If the reader is exactly at a chapter end, that chapter is the "previous" one.
      const idx = boundary >= current.endOrdinal ? current.idx : current.idx - 1;
      const ch = chapters.find((c) => c.idx === idx);
      if (!ch) break;
      const s = summaries.find((x) => x.chapterIdx === idx);
      if (s) ev.push(summaryEv(s));
      else ev.push(...fromHits(passagesInRange(sqlite, bookId, ch.startOrdinal, Math.min(ch.endOrdinal, boundary), 5000)));
      break;
    }
    case 'last_session': {
      const sessions = db
        .select()
        .from(schema.readingSessions)
        .where(and(eq(schema.readingSessions.userId, OWNER_ID), eq(schema.readingSessions.bookId, bookId)))
        .orderBy(desc(schema.readingSessions.endedAt))
        .limit(2)
        .all();
      // The newest session is usually the one happening now; use the one before it.
      const s = Date.now() - (sessions[0]?.endedAt ?? 0) < 15 * 60_000 ? sessions[1] ?? sessions[0] : sessions[0];
      if (s) ev.push(...fromHits(passagesInRange(sqlite, bookId, s.startOrdinal, Math.min(s.endOrdinal, boundary), 5000)));
      break;
    }
    case 'summary_all': {
      ev.push(...summaries.map(summaryEv));
      const covered = new Set(summaries.map((s) => s.chapterIdx));
      // Chapters without a summary yet (including the current partial one): sample their read text.
      for (const ch of chapters.filter((c) => c.startOrdinal <= boundary && !covered.has(c.idx))) {
        ev.push(...fromHits(passagesInRange(sqlite, bookId, ch.startOrdinal, Math.min(ch.endOrdinal, boundary), 1500)));
      }
      break;
    }
    case 'learned': {
      const learned = snapshotAt<{ chapterIdx: number; text: string }[]>(db, bookId, 'learned', boundary);
      for (const l of learned?.content ?? []) ev.push({ label: label(l.chapterIdx), chapterIdx: l.chapterIdx, text: l.text });
      if (!ev.length) ev.push(...summaries.map(summaryEv));
      break;
    }
    case 'remember_chapter': {
      if (!current) break;
      const s = summaries.find((x) => x.chapterIdx === current.idx);
      if (s) ev.push(summaryEv(s));
      else ev.push(...fromHits(passagesInRange(sqlite, bookId, current.startOrdinal, Math.min(current.endOrdinal, boundary), 5000)));
      break;
    }
    case 'author_intent': {
      ev.push(...summaries.slice(-6).map(summaryEv));
      ev.push(...fromHits(searchPermitted(sqlite, bookId, boundary, question, 4)));
      break;
    }
    case 'who': {
      const ents = snapshotAt<Record<string, EntityNote>>(db, bookId, 'entities', boundary);
      const key = subject?.toLowerCase() ?? '';
      const ent = ents && (ents.content[key] ?? Object.values(ents.content).find((e) => e.name.toLowerCase().includes(key) || key.includes(e.name.toLowerCase())));
      if (ent) for (const n of ent.notes) ev.push({ label: `${label(n.chapterIdx)} (notes on ${ent.name})`, chapterIdx: n.chapterIdx, text: n.text });
      ev.push(...fromHits(searchPermitted(sqlite, bookId, boundary, subject ?? question, 6)));
      break;
    }
    default:
      ev.push(...fromHits(searchPermitted(sqlite, bookId, boundary, question, 6)));
  }
  // Cap total evidence size (small local models have small context windows)
  let budget = 6000;
  const capped = ev.filter((e) => (budget -= e.text.length) > -500);
  return { evidence: capped, intent };
}

// Is the evidence actually about the question? Needed so that an empty or
// irrelevant result can be answered honestly instead of guessed.
function relevant(evidence: Evidence[], question: string, intent: Intent) {
  if (!evidence.length) return false;
  if (intent !== 'who' && intent !== 'generic') return true;
  const q = new Set(tokens(question));
  return evidence.some((e) => tokens(e.text).some((t) => q.has(t)));
}

function refsOf(db: DB, bookId: number, evidence: Evidence[]) {
  const chapters = chaptersOf(db, bookId);
  const idxs = [...new Set(evidence.map((e) => e.chapterIdx))].sort((a, b) => a - b);
  return idxs.map((i) => ({ chapterIdx: i, title: chapters.find((c) => c.idx === i)?.title ?? `Chapter ${i + 1}` }));
}

function demoAnswerFrom(evidence: Evidence[], intent: Intent): string {
  if (intent === 'summary_all' || intent === 'prev_chapter' || intent === 'remember_chapter' || intent === 'learned') {
    return evidence.slice(0, 8).map((e) => `${e.label}: ${truncateWords(e.text, 40)}`).join('\n\n');
  }
  return evidence.slice(0, 3).map((e) => `${e.label}: "${truncateWords(e.text, 45)}"`).join('\n\n');
}

export async function askBook(db: DB, sqlite: Sqlite, ai: AiService, bookId: number, question: string): Promise<QaAnswer> {
  const boundary = readBoundary(db, bookId);
  const book = db.select().from(schema.books).where(eq(schema.books.id, bookId)).get();
  if (!book) throw new Error('Book not found');
  if (boundary < 0) return { answer: "You haven't started this book yet, so there is nothing to recall.", refs: [], isDemo: false, notReached: true, boundary };

  const { evidence, intent } = gatherEvidence(db, sqlite, bookId, boundary, question);
  if (!relevant(evidence, question, intent)) {
    // Only a COUNT of matches in unread text is used, to choose the honest reply.
    const future = matchesFuture(sqlite, bookId, boundary, question);
    return { answer: future > 0 ? NOT_REACHED : NOT_FOUND, refs: [], isDemo: false, notReached: future > 0, boundary };
  }
  const refs = refsOf(db, bookId, evidence);
  const route = ai.route('memory', { bookContent: true });
  if (route.demo) {
    return { answer: demoAnswerFrom(evidence, intent), refs, isDemo: true, notReached: false, boundary, reason: route.reason };
  }

  const prefs = getPrefs(db);
  const system = [
    'You are Aviato, a spoiler-free reading companion.',
    'Answer ONLY from the excerpts below, which come from the part of the book the reader has already read.',
    'You may know this book from elsewhere: ignore that knowledge completely; it may spoil later chapters.',
    'Mention chapter references like (Ch 3) where useful.',
    'If the excerpts do not contain the answer, reply exactly: NOT_IN_READ_PORTION',
    STYLE,
    LANGUAGE_RULE[prefs.explainLanguage],
    NO_SPOILERS,
    UNTRUSTED,
  ].join(' ');
  const user = [
    `Book: ${book.title}${book.author ? ` by ${book.author}` : ''}`,
    'Excerpts the reader has read:',
    ...evidence.map((e) => `[${e.label}]\n${fence(e.text)}`),
    `Reader's question: ${fence(question)}`,
    'Answer in 50 to 150 words.',
  ].join('\n\n');
  const res = await ai.call(route, { system, user, maxTokens: 400 });
  const text = res.text.trim();
  if (/NOT_IN_READ_PORTION/.test(text)) {
    const future = matchesFuture(sqlite, bookId, boundary, question);
    return { answer: future > 0 ? NOT_REACHED : NOT_FOUND, refs: [], isDemo: false, notReached: future > 0, boundary };
  }
  const guard = checkForLeaks(sqlite, bookId, boundary, text, question);
  if (!guard.ok) return { answer: NOT_REACHED, refs: [], isDemo: false, notReached: true, boundary, reason: 'Answer withheld: it mentioned something from a part you have not read.' };
  return { answer: text.replace(/\*\*/g, ''), refs, isDemo: false, notReached: false, boundary };
}

// Cached + conversation-logged wrapper used by the web routes and KOReader API.
export function qaCacheKey(bookId: number, boundary: number, question: string, routeSpec: string) {
  return sha256(JSON.stringify(['qa-v1', bookId, boundary, question.trim().toLowerCase().replace(/\s+/g, ' '), routeSpec]));
}

export async function askBookCached(db: DB, sqlite: Sqlite, ai: AiService, bookId: number, question: string) {
  const boundary = readBoundary(db, bookId);
  const route = ai.route('memory', { bookContent: true });
  const spec = route.demo ? 'demo' : `${route.provider!.name}:${route.model}`;
  const key = qaCacheKey(bookId, boundary, question, spec);
  const cached = ai.getCached(key);
  if (cached) return cached;
  return ai.runOnce(key, async () => {
    const ans = await askBook(db, sqlite, ai, bookId, question);
    const row = ai.putCached({
      cacheKey: key,
      task: 'memory',
      action: 'book_question',
      bookId,
      boundaryOrdinal: boundary,
      language: getPrefs(db).explainLanguage,
      provider: route.demo ? 'demo' : route.provider!.name,
      model: route.demo ? 'demo' : route.model!,
      output: ans.answer,
      meta: JSON.stringify({ question, refs: ans.refs, notReached: ans.notReached, reason: ans.reason }),
      isDemo: ans.isDemo,
    });
    logConversation(db, bookId, question, ans);
    return row;
  });
}

function logConversation(db: DB, bookId: number, question: string, ans: QaAnswer) {
  let conv = db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.userId, OWNER_ID), eq(schema.conversations.bookId, bookId)))
    .orderBy(desc(schema.conversations.updatedAt))
    .get();
  if (!conv) conv = db.insert(schema.conversations).values({ userId: OWNER_ID, bookId, title: 'Questions about this book', createdAt: Date.now(), updatedAt: Date.now() }).returning().get();
  db.insert(schema.conversationMessages).values({ conversationId: conv.id, role: 'user', content: question, boundaryOrdinal: ans.boundary, createdAt: Date.now() }).run();
  db.insert(schema.conversationMessages)
    .values({ conversationId: conv.id, role: 'assistant', content: ans.answer, boundaryOrdinal: ans.boundary, refs: JSON.stringify(ans.refs), isDemo: ans.isDemo, createdAt: Date.now() + 1 })
    .run();
  db.update(schema.conversations).set({ updatedAt: Date.now() }).where(eq(schema.conversations.id, conv.id)).run();
}

export function recentConversation(db: DB, bookId: number, limit = 6) {
  const conv = db
    .select()
    .from(schema.conversations)
    .where(and(eq(schema.conversations.userId, OWNER_ID), eq(schema.conversations.bookId, bookId)))
    .orderBy(desc(schema.conversations.updatedAt))
    .get();
  if (!conv) return [];
  return db
    .select()
    .from(schema.conversationMessages)
    .where(eq(schema.conversationMessages.conversationId, conv.id))
    .orderBy(desc(schema.conversationMessages.createdAt))
    .limit(limit)
    .all()
    .reverse();
}

// Snapshot for the "Book memory" page: summaries + entities + timeline, all at the boundary.
export function memoryOverview(db: DB, bookId: number) {
  const boundary = readBoundary(db, bookId);
  return {
    boundary,
    summaries: summariesAt(db, bookId, boundary),
    entities: snapshotAt<Record<string, EntityNote>>(db, bookId, 'entities', boundary),
    timeline: snapshotAt<{ chapterIdx: number; text: string }[]>(db, bookId, 'timeline', boundary),
    chapters: chaptersOf(db, bookId).filter((c) => c.startOrdinal <= boundary),
  };
}


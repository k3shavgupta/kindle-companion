// Flashcards: creation (manual and generated), deduplication, quality
// filtering, FSRS scheduling (ts-fsrs), review sessions, quizzes, stats and
// Anki export.
import { and, asc, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { createEmptyCard, fsrs, generatorParameters, Rating, State, type Card, type Grade } from 'ts-fsrs';
import { z } from 'zod';
import { schema, type DB, OWNER_ID } from '../db/client.js';
import type { AiService } from '../ai/service.js';
import { STYLE, UNTRUSTED, fence } from '../ai/prompts.js';
import { dedupeKey, jaccard, sentences, tokenSet, tokens } from '../lib/text.js';
import { istDate, istToUtc, DAY_MS } from '../lib/time.js';
import { getPrefs } from '../lib/prefs.js';

type Flashcard = typeof schema.flashcards.$inferSelect;
export type CardKind = 'qa' | 'vocab' | 'concept' | 'cloze';

const scheduler = fsrs(generatorParameters({ enable_fuzz: true, enable_short_term: true }));

// ---------------------------------------------------------- FSRS bridge --
function toFsrs(c: Flashcard): Card {
  return {
    due: new Date(c.due),
    stability: c.stability,
    difficulty: c.difficulty,
    elapsed_days: c.elapsedDays,
    scheduled_days: c.scheduledDays,
    learning_steps: c.learningSteps,
    reps: c.reps,
    lapses: c.lapses,
    state: c.state as State,
    last_review: c.lastReview ? new Date(c.lastReview) : undefined,
  };
}

function fromFsrs(card: Card) {
  return {
    due: card.due.getTime(),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsedDays: card.elapsed_days,
    scheduledDays: card.scheduled_days,
    learningSteps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    lastReview: card.last_review ? card.last_review.getTime() : null,
  };
}

// ------------------------------------------------------------ quality --
// Rejects low-value trivia: page/chapter numbers, word counts, answers that
// just repeat the question, empty or overlong cards.
export function qualityProblem(question: string, answer: string, kind: CardKind): string | null {
  const q = question.trim();
  const a = answer.trim();
  if (q.length < 6) return 'Question is too short.';
  if (q.length > 400 || a.length > 600) return 'Card is too long for review.';
  if (!a) return 'Answer is empty.';
  if (/\b(page|chapter|paragraph|line) (number|no\.?)\b|how many (words|pages|chapters)|what page/i.test(q)) return 'Trivia about the book layout.';
  if (kind !== 'cloze' && kind !== 'vocab' && q.toLowerCase().includes(a.toLowerCase()) && a.length > 3) return 'Answer is already in the question.';
  return null;
}

// ------------------------------------------------------------- create --
export interface NewCard {
  kind: CardKind;
  question: string;
  answer: string;
  sourceType: 'book' | 'article' | 'manual' | 'note' | 'highlight' | 'explanation';
  bookId?: number | null;
  articleId?: number | null;
  ordinal?: number | null;
  sourceLabel?: string | null;
  isDemo?: boolean;
}

export type CreateResult = { ok: true; id: number } | { ok: false; reason: string };

export function createCard(db: DB, card: NewCard, opts: { skipQuality?: boolean } = {}): CreateResult {
  const question = card.question.trim();
  const answer = card.answer.trim();
  if (!opts.skipQuality) {
    const problem = qualityProblem(question, answer, card.kind);
    if (problem) return { ok: false, reason: problem };
  }
  const key = dedupeKey(card.kind, question);
  // Near-duplicate check against cards from the same source
  const sameSource = db
    .select({ question: schema.flashcards.question })
    .from(schema.flashcards)
    .where(and(eq(schema.flashcards.userId, OWNER_ID), card.bookId ? eq(schema.flashcards.bookId, card.bookId) : isNull(schema.flashcards.bookId)))
    .all();
  const qs = tokenSet(question);
  if (sameSource.some((c) => jaccard(qs, tokenSet(c.question)) >= 0.8)) return { ok: false, reason: 'A very similar card already exists.' };
  const empty = fromFsrs(createEmptyCard(new Date()));
  const res = db
    .insert(schema.flashcards)
    .values({
      userId: OWNER_ID,
      kind: card.kind,
      question,
      answer,
      sourceType: card.sourceType,
      bookId: card.bookId ?? null,
      articleId: card.articleId ?? null,
      ordinal: card.ordinal ?? null,
      sourceLabel: card.sourceLabel ?? null,
      dedupeKey: key,
      ...empty,
      isDemo: card.isDemo ?? false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    .onConflictDoNothing()
    .returning({ id: schema.flashcards.id })
    .get();
  return res ? { ok: true, id: res.id } : { ok: false, reason: 'This card already exists.' };
}

// Cloze (fill in the blank) from a sentence: blank its most distinctive word.
export function makeCloze(text: string): { question: string; answer: string } | null {
  const sent = sentences(text).sort((a, b) => b.length - a.length)[0] ?? text;
  if (sent.length < 30) return null;
  const words = tokens(sent).filter((w) => w.length >= 5);
  if (!words.length) return null;
  const target = words.sort((a, b) => b.length - a.length)[0];
  const re = new RegExp(`\\b${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const m = sent.match(re);
  if (!m) return null;
  return { question: sent.replace(re, '_____').slice(0, 380), answer: m[0] };
}

const genSchema = z.object({
  cards: z
    .array(z.object({ type: z.enum(['qa', 'concept', 'cloze']).default('qa'), question: z.string().min(6).max(300), answer: z.string().min(1).max(400) }))
    .max(4),
});

// Generate up to `max` cards from a passage of text (book passage, note, article).
export async function generateCards(
  db: DB,
  ai: AiService,
  input: { text: string; context?: string; bookContent: boolean; max: number; base: Omit<NewCard, 'kind' | 'question' | 'answer'> },
) {
  const route = ai.route('flashcards', { bookContent: input.bookContent });
  const created: number[] = [];
  const rejected: string[] = [];
  if (route.demo) {
    const cloze = makeCloze(input.text);
    if (cloze) {
      const r = createCard(db, { ...input.base, kind: 'cloze', ...cloze, isDemo: true });
      if (r.ok) created.push(r.id);
      else rejected.push(r.reason);
    } else rejected.push('Text too short for a fill-in-the-blank card.');
    return { created, rejected, demo: true, reason: route.reason };
  }
  const system = [
    'You write excellent spaced-repetition flashcards.',
    'Each card tests one important idea, fact, definition or argument from the text. Avoid trivia such as page numbers, dates of minor events or exact wording.',
    'Questions must be answerable without seeing the text. Answers are short (under 25 words).',
    'Use only information from the text.',
    UNTRUSTED,
    STYLE,
  ].join(' ');
  const user = [
    input.context ? `Source: ${input.context}` : '',
    `Text:\n${fence(input.text.slice(0, 3000))}`,
    `Write at most ${input.max} cards (fewer if the text has less worth remembering). Types: "qa" (question/answer), "concept" (explain a concept), "cloze" (a sentence with _____ for one key term; the answer is the term).`,
    'Reply with JSON only: {"cards":[{"type":"qa","question":"...","answer":"..."}]}',
  ]
    .filter(Boolean)
    .join('\n\n');
  const res = await ai.callJson(route, { system, user, maxTokens: 600 }, genSchema);
  for (const c of res.value.cards.slice(0, input.max)) {
    if (c.type === 'cloze' && !c.question.includes('_')) continue;
    const r = createCard(db, { ...input.base, kind: c.type, question: c.question, answer: c.answer });
    if (r.ok) created.push(r.id);
    else rejected.push(r.reason);
  }
  return { created, rejected, demo: false };
}

// ------------------------------------------------------------- review --
export function dayStart(now = Date.now()) {
  return istToUtc(istDate(now), 0, 0);
}

export function dueQueue(db: DB, now = Date.now()) {
  const prefs = getPrefs(db);
  const start = dayStart(now);
  // How many reviews and new cards were already done today
  const today = db
    .select({ state: schema.flashcardReviews.stateBefore, n: sql<number>`count(*)` })
    .from(schema.flashcardReviews)
    .innerJoin(schema.flashcards, eq(schema.flashcards.id, schema.flashcardReviews.flashcardId))
    .where(and(eq(schema.flashcards.userId, OWNER_ID), gte(schema.flashcardReviews.reviewedAt, start)))
    .groupBy(schema.flashcardReviews.stateBefore)
    .all();
  const newDone = today.find((t) => t.state === State.New)?.n ?? 0;
  const reviewsDone = today.filter((t) => t.state !== State.New).reduce((a, t) => a + t.n, 0);

  const due = db
    .select()
    .from(schema.flashcards)
    .where(and(eq(schema.flashcards.userId, OWNER_ID), eq(schema.flashcards.suspended, false), sql`${schema.flashcards.state} != ${State.New}`, lte(schema.flashcards.due, now)))
    .orderBy(asc(schema.flashcards.due))
    .limit(Math.max(0, prefs.reviewLimit - reviewsDone))
    .all();
  const fresh = db
    .select()
    .from(schema.flashcards)
    .where(and(eq(schema.flashcards.userId, OWNER_ID), eq(schema.flashcards.suspended, false), eq(schema.flashcards.state, State.New)))
    .orderBy(asc(schema.flashcards.createdAt))
    // New cards fill whatever room the day's reviews leave (10 cards a day by default)
    .limit(Math.max(0, Math.min(prefs.newCardLimit - newDone, prefs.reviewLimit - reviewsDone - due.length)))
    .all();
  // Learning cards due within the next 20 minutes stay in today's session
  return { cards: [...due, ...fresh], dueCount: due.length, newCount: fresh.length, reviewsDone, newDone };
}

export function reviewCard(db: DB, cardId: number, rating: Grade, now = Date.now()) {
  const card = db.select().from(schema.flashcards).where(and(eq(schema.flashcards.id, cardId), eq(schema.flashcards.userId, OWNER_ID))).get();
  if (!card) return null;
  const next = scheduler.next(toFsrs(card), new Date(now), rating);
  const updated = fromFsrs(next.card);
  db.transaction((tx) => {
    tx.update(schema.flashcards).set({ ...updated, updatedAt: now }).where(eq(schema.flashcards.id, card.id)).run();
    tx.insert(schema.flashcardReviews)
      .values({
        flashcardId: card.id,
        rating,
        stateBefore: card.state,
        dueBefore: card.due,
        dueAfter: updated.due,
        stability: updated.stability,
        difficulty: updated.difficulty,
        scheduledDays: updated.scheduledDays,
        reviewedAt: now,
      })
      .run();
  });
  return updated;
}

export const RATINGS: { label: string; value: Grade }[] = [
  { label: 'Again', value: Rating.Again },
  { label: 'Hard', value: Rating.Hard },
  { label: 'Good', value: Rating.Good },
  { label: 'Easy', value: Rating.Easy },
];

// Preview the next interval for each button (shown under the buttons).
export function intervalPreview(card: Flashcard, now = Date.now()) {
  const all = scheduler.repeat(toFsrs(card), new Date(now));
  return RATINGS.map((r) => {
    const due = all[r.value].card.due.getTime();
    const mins = Math.round((due - now) / 60_000);
    return { ...r, text: mins < 60 ? `${Math.max(1, mins)}m` : mins < 1440 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d` };
  });
}

// ---------------------------------------------------------------- quiz --
// Short multiple-choice quiz from existing cards; distractors are answers of
// other cards of the same kind. Does not affect FSRS scheduling.
export function buildQuiz(db: DB, size = 5, seed = Date.now()) {
  const cards = db
    .select()
    .from(schema.flashcards)
    .where(and(eq(schema.flashcards.userId, OWNER_ID), eq(schema.flashcards.suspended, false)))
    .all()
    .filter((c) => c.answer.length <= 120);
  if (cards.length < 4) return [];
  let s = seed % 2147483647;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const shuffled = [...cards].sort(() => rand() - 0.5);
  return shuffled.slice(0, size).map((c) => {
    const others = shuffled.filter((o) => o.id !== c.id && o.answer.toLowerCase() !== c.answer.toLowerCase());
    const sameKind = others.filter((o) => o.kind === c.kind);
    const pool = (sameKind.length >= 3 ? sameKind : others).slice(0, 3).map((o) => o.answer);
    const options = [...pool, c.answer].sort(() => rand() - 0.5);
    return { cardId: c.id, question: c.question, options, correct: options.indexOf(c.answer) };
  });
}

// --------------------------------------------------------------- stats --
export function revisionStats(db: DB, now = Date.now()) {
  const counts = db
    .select({ state: schema.flashcards.state, n: sql<number>`count(*)` })
    .from(schema.flashcards)
    .where(and(eq(schema.flashcards.userId, OWNER_ID), eq(schema.flashcards.suspended, false)))
    .groupBy(schema.flashcards.state)
    .all();
  const total = counts.reduce((a, c) => a + c.n, 0);
  const since30 = now - 30 * DAY_MS;
  const reviews = db
    .select({ rating: schema.flashcardReviews.rating, at: schema.flashcardReviews.reviewedAt })
    .from(schema.flashcardReviews)
    .innerJoin(schema.flashcards, eq(schema.flashcards.id, schema.flashcardReviews.flashcardId))
    .where(and(eq(schema.flashcards.userId, OWNER_ID), gte(schema.flashcardReviews.reviewedAt, since30)))
    .all();
  const recalled = reviews.filter((r) => r.rating >= Rating.Hard).length;
  const days = new Set(reviews.map((r) => istDate(r.at)));
  let streak = 0;
  for (let d = 0; d < 400; d++) {
    if (days.has(istDate(now - d * DAY_MS))) streak++;
    else if (d > 0) break;
  }
  const upcoming = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.flashcards)
    .where(and(eq(schema.flashcards.userId, OWNER_ID), eq(schema.flashcards.suspended, false), lte(schema.flashcards.due, now + 7 * DAY_MS)))
    .get()?.n ?? 0;
  const today = reviews.filter((r) => r.at >= dayStart(now)).length;
  return {
    total,
    byState: { new: counts.find((c) => c.state === State.New)?.n ?? 0, learning: (counts.find((c) => c.state === State.Learning)?.n ?? 0) + (counts.find((c) => c.state === State.Relearning)?.n ?? 0), review: counts.find((c) => c.state === State.Review)?.n ?? 0 },
    reviews30: reviews.length,
    retention: reviews.length ? Math.round((recalled / reviews.length) * 100) : null,
    streakDays: streak,
    reviewedToday: today,
    dueNext7Days: upcoming,
  };
}

export function listCards(db: DB, opts: { limit: number; offset: number; q?: string }) {
  const where = opts.q
    ? and(eq(schema.flashcards.userId, OWNER_ID), sql`(${schema.flashcards.question} LIKE ${'%' + opts.q + '%'} OR ${schema.flashcards.answer} LIKE ${'%' + opts.q + '%'})`)
    : eq(schema.flashcards.userId, OWNER_ID);
  return db.select().from(schema.flashcards).where(where).orderBy(desc(schema.flashcards.createdAt)).limit(opts.limit).offset(opts.offset).all();
}

export function cardHistory(db: DB, cardId: number) {
  return db.select().from(schema.flashcardReviews).where(eq(schema.flashcardReviews.flashcardId, cardId)).orderBy(desc(schema.flashcardReviews.reviewedAt)).all();
}

// Anki-importable text file (File > Import in Anki 2.1.55+ reads these headers).
export function ankiExport(db: DB): string {
  const cards = db.select().from(schema.flashcards).where(eq(schema.flashcards.userId, OWNER_ID)).orderBy(asc(schema.flashcards.id)).all();
  const cell = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\t/g, ' ').replace(/\r?\n/g, '<br>');
  const lines = ['#separator:tab', '#html:true', '#notetype:Basic', '#deck:Aviato Reader', '#tags column:3'];
  for (const c of cards) {
    const tags = ['aviato', c.kind, c.sourceType, c.suspended ? 'suspended' : ''].filter(Boolean).join(' ');
    const back = c.sourceLabel ? `${cell(c.answer)}<br><br><small>${cell(c.sourceLabel)}</small>` : cell(c.answer);
    lines.push(`${cell(c.question)}\t${back}\t${tags}`);
  }
  return lines.join('\n') + '\n';
}

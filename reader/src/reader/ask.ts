// "Ask AI while reading": actions on a selected passage.
// Context sent to the model: the passage, the few passages before it in the
// same chapter, book title/author, chapter title, reading progress and the
// preferred language. Nothing after the selected passage is ever included.
import { and, asc, eq, gte, lt } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type DB } from '../db/client.js';
import type { AiService, Task } from '../ai/service.js';
import { AiUnavailable } from '../ai/service.js';
import { FAITHFUL, fence, LANGUAGE_RULE, NO_SPOILERS, NO_SPOILERS_OPEN, STYLE, SUGGEST, UNTRUSTED, type Lang } from '../ai/prompts.js';
import { getPrefs } from '../lib/prefs.js';
import { hasDevanagari, sentences, sha256, tokens, truncateWords } from '../lib/text.js';
import { chapterAt, getProgress, passageAt } from '../library/reading.js';
import { HINDI_MODEL, hindiReady, translateHindi } from './hindi.js';
import { COUNTRY } from '../lib/place.js';

export const ACTIONS = {
  explain_simple: { label: 'Explain simply', task: 'explain' },
  explain_hindi: { label: 'Explain in Hindi', task: 'translate' },
  explain_hinglish: { label: 'Explain in Hinglish', task: 'translate' },
  example: { label: 'Give a real-life example', task: 'explain' },
  define: { label: 'Define difficult words', task: 'explain' },
  summarize: { label: 'Summarize', task: 'summarize' },
  translate: { label: 'Translate', task: 'translate' },
  custom: { label: 'Ask a question', task: 'explain' },
} as const satisfies Record<string, { label: string; task: Task }>;

export type Action = keyof typeof ACTIONS;
export const isAction = (a: string): a is Action => a in ACTIONS;

// 'simple' is the "Simpler" button: the same answer in very easy words.
export type Detail = 'short' | 'long' | 'simple';

export interface AskInput {
  bookId: number;
  ordinal: number;
  action: Action;
  detail: Detail;
  question?: string;
  target?: Lang;
}

const wordsSchema = z.object({
  words: z
    .array(z.object({ word: z.string().min(1).max(60), meaning: z.string().min(1).max(300), hindi: z.string().max(120).optional() }))
    .max(8),
});
export type DefinedWords = z.infer<typeof wordsSchema>['words'];

function languageFor(action: Action, input: AskInput, preferred: Lang): Lang {
  if (action === 'explain_hindi') return 'hi';
  if (action === 'explain_hinglish') return 'hinglish';
  if (action === 'translate') return input.target ?? 'hi';
  return preferred;
}

// Cache key covers book identity, passage, reading boundary used for context,
// language, action, detail level, question and the model route.
export function askCacheKey(input: AskInput, lang: Lang, routeSpec: string) {
  return sha256(
    JSON.stringify(['passage-v2', input.bookId, input.ordinal, `boundary:${input.ordinal}`, lang, input.action, input.detail, (input.question ?? '').trim().toLowerCase(), routeSpec]),
  );
}

export function buildContext(db: DB, bookId: number, ordinal: number) {
  const book = db.select().from(schema.books).where(eq(schema.books.id, bookId)).get();
  const passage = passageAt(db, bookId, ordinal);
  if (!book || !passage) return null;
  const chapter = chapterAt(db, bookId, ordinal);
  // Up to ~1200 chars of the same chapter immediately before the selection.
  const before = db
    .select()
    .from(schema.passages)
    .where(and(eq(schema.passages.bookId, bookId), lt(schema.passages.ordinal, ordinal), gte(schema.passages.ordinal, chapter?.startOrdinal ?? 0)))
    .orderBy(asc(schema.passages.ordinal))
    .all();
  const preceding: string[] = [];
  let budget = 1200;
  for (let i = before.length - 1; i >= 0 && budget > 0; i--) {
    preceding.unshift(before[i].text);
    budget -= before[i].text.length;
  }
  const progress = getProgress(db, bookId);
  return { book, passage, chapter, preceding, percent: Math.round(progress?.percent ?? 0) };
}

function instruction(action: Action, input: AskInput, lang: Lang): { text: string; maxTokens: number } {
  const long = input.detail === 'long';
  const easy = 'only very easy words and short sentences, as if telling a ten-year-old';
  const len = long ? 'Use 150 to 250 words.' : input.detail === 'simple' ? `Use 25 to 60 words, with ${easy}.` : 'Use 50 to 120 words.';
  const langName = { en: 'English', hi: 'Hindi (Devanagari script)', hinglish: 'Hinglish (Roman script)' }[lang];
  switch (action) {
    case 'explain_simple':
    case 'explain_hindi':
    case 'explain_hinglish':
      // Say what literally happens first, then explain: the small local model
      // otherwise paraphrases events into something the passage does not say.
      return {
        text: `Explain the selected passage so a curious reader understands it easily. ${len} ${FAITHFUL} Begin by saying plainly what happens in the passage, in order, then explain anything hard.`,
        maxTokens: long ? 600 : 300,
      };
    case 'example':
      return { text: `Give one concrete real-life example, ideally from everyday life in ${COUNTRY}, that shows the idea in the selected passage. ${len}`, maxTokens: long ? 600 : 300 };
    case 'define':
      return {
        text:
          'List up to 6 difficult or unusual words or phrases from the selected passage. For each, give a short simple meaning as used in this passage' +
          (lang === 'hi' ? ' and the Hindi word in "hindi"' : '') +
          '. Reply with JSON only: {"words":[{"word":"...","meaning":"..."' +
          (lang === 'hi' ? ',"hindi":"..."' : '') +
          '}]}',
        maxTokens: 400,
      };
    case 'summarize':
      return { text: long ? 'Summarize the selected passage in 3 to 5 short sentences.' : `Summarize the selected passage in one or two short sentences.${input.detail === 'simple' ? ` Use ${easy}.` : ''}`, maxTokens: long ? 300 : 150 };
    case 'translate':
      return { text: `Translate the selected passage into ${langName}. Keep the meaning and tone. Output only the translation.`, maxTokens: 700 };
    case 'custom':
      return {
        text: `Answer the reader's question about the selected passage: ${fence(input.question ?? '')}\nUse the passage and earlier context. If they do not contain the answer, say so in one sentence. ${len}`,
        maxTokens: long ? 600 : 300,
      };
  }
}

// Offline answers, clearly marked as demo by the caller.
function demoAnswer(action: Action, lang: Lang, passage: string, question?: string): { output: string; meta?: unknown } {
  const sents = sentences(passage);
  const key = sents.slice().sort((a, b) => b.length - a.length)[0] ?? passage;
  switch (action) {
    case 'summarize':
      return { output: truncateWords(sents.slice(0, 2).join(' ') || passage, 60) };
    case 'define': {
      const words = [...new Set(tokens(passage).filter((w) => w.length >= 8))].slice(0, 5);
      return { output: words.join(', '), meta: { words: words.map((w) => ({ word: w, meaning: 'Meaning needs an AI model. Connect one in the admin AI page.' })) } };
    }
    case 'custom': {
      const q = new Set(tokens(question ?? ''));
      const best = sents.filter((s) => tokens(s).some((t) => q.has(t)));
      return { output: best.length ? `Most relevant line in this passage: ${best[0]}` : 'Demo mode cannot answer free questions. The passage does not mention those words.' };
    }
    default:
      if (lang === 'hi') return { output: `डेमो मोड: हिंदी व्याख्या के लिए Aviato पर AI मॉडल चालू करें। मुख्य वाक्य: ${key}` };
      if (lang === 'hinglish') return { output: `Demo mode: Hinglish explanation ke liye AI model on karein. Main line: ${key}` };
      if (action === 'example' || action === 'translate') return { output: 'Demo mode cannot write examples or translations. Connect an AI provider on the admin AI page.' };
      return { output: `In short: ${truncateWords(key, 45)}` };
  }
}

export type AskResult = typeof schema.aiResponses.$inferSelect;

function systemPrompt(lang: Lang, spoilerRule = NO_SPOILERS) {
  return ['You are Aviato, a reading companion on a Kindle.', STYLE, LANGUAGE_RULE[lang], spoilerRule, UNTRUSTED].join(' ');
}

// Splits "answer === question lines". Anything that is not a short question is
// dropped, so a model that ignores the format never puts odd text on a button.
export function splitSuggestions(text: string): { answer: string; suggestions: string[] } {
  const at = /^[ \t]*={3,}[ \t]*$/m.exec(text);
  if (!at || !text.slice(0, at.index).trim()) return { answer: text, suggestions: [] };
  const lines = text
    .slice(at.index + at[0].length)
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter((l) => l.length >= 4 && l.length <= 90 && l.endsWith('?'));
  return { answer: text.slice(0, at.index), suggestions: [...new Set(lines)].slice(0, 3) };
}

export function suggestionsOf(res: Pick<AskResult, 'meta'>): string[] {
  try {
    const list = (JSON.parse(res.meta ?? '{}') as { suggestions?: unknown }).suggestions;
    return Array.isArray(list) ? list.filter((q): q is string => typeof q === 'string') : [];
  } catch {
    return [];
  }
}

// Both reading surfaces use the same translation pipeline. Distinguish a direct
// translation from the Hindi version of a simplified English explanation.
function hindiPlan(ai: AiService, action: Action, lang: Lang, passage: string) {
  if (lang !== 'hi' || !['translate', 'explain_hindi', 'explain_simple'].includes(action) || !hindiReady()) return;
  // An external model such as Claude writes good Hindi itself. The offline Argos
  // translator is for local models only, including while Claude rests after a plan limit.
  const own = ai.route(ACTIONS[action].task, { bookContent: true });
  if (!own.demo && !own.provider!.isLocal) return;
  if (action === 'translate') {
    // This worker only handles English source material. Preserve multilingual
    // routing for e.g. a selection already written in Devanagari.
    if (!/[A-Za-z]/.test(passage) || /[^\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]/u.test(passage)) return;
    return { spec: HINDI_MODEL + ':direct-v2' };
  }
  const english = ai.route('explain', { bookContent: true });
  if (english.demo || !english.provider?.isLocal) return;
  const englishSpec = english.provider.name + ':' + english.model;
  return { spec: HINDI_MODEL + ':simple-v2:' + englishSpec, english, englishSpec };
}

async function localHindi(
  ai: AiService,
  plan: NonNullable<ReturnType<typeof hindiPlan>>,
  base: Pick<AskResult, 'cacheKey' | 'task' | 'action' | 'bookId' | 'ordinal' | 'boundaryOrdinal' | 'language'>,
  selection: string,
  englishKey: (routeSpec: string) => string,
  user: string,
  detail: AskInput['detail'],
) {
  let source = selection;
  if (plan.english) {
    const cached = ai.getCached(englishKey(plan.englishSpec));
    if (cached && !cached.isDemo) {
      source = cached.output;
    } else {
      // /wait looks up the newest answer by passage. Saving an intermediate
      // English answer here could return it to someone still waiting for Hindi.
      const long = detail === 'long';
      const answer = await ai.call(plan.english, { system: systemPrompt('en'), user, maxTokens: long ? 600 : 300 });
      source = cleanAnswer(answer.text, long ? 280 : 150);
    }
  }
  const started = Date.now();
  const engine = { provider: 'ctranslate2', model: HINDI_MODEL };
  let output: string;
  try {
    output = await translateHindi(source, selection);
  } catch (error) {
    ai.logUsage({ ...engine, task: 'translate', latencyMs: Date.now() - started, ok: false });
    throw error;
  }
  ai.logUsage({ ...engine, task: 'translate', latencyMs: Date.now() - started, ok: true });
  return ai.putCached({ ...base, ...engine, output, meta: JSON.stringify({ englishModel: plan.englishSpec }), isDemo: false });
}

// Returns the cached answer or produces a new one (shared across concurrent requests).
export async function askAboutPassage(db: DB, ai: AiService, input: AskInput): Promise<AskResult> {
  const prefs = getPrefs(db);
  const lang = languageFor(input.action, input, prefs.explainLanguage);
  const task = ACTIONS[input.action].task;
  const route = ai.route(task, { bookContent: true });
  const plan = lang === 'hi' ? hindiPlan(ai, input.action, lang, passageAt(db, input.bookId, input.ordinal)?.text ?? '') : undefined;
  const routeSpec = plan?.spec ?? (route.demo ? 'demo' : `${route.provider!.name}:${route.model}`);
  const key = askCacheKey(input, lang, routeSpec);
  const cached = ai.getCached(key);
  if (cached) {
    ai.logUsage({ task, provider: cached.provider, model: cached.model, cached: true });
    return cached;
  }
  return ai.runOnce(key, async () => {
    const ctx = buildContext(db, input.bookId, input.ordinal);
    if (!ctx) throw new AiUnavailable('That passage no longer exists.');
    const base = { cacheKey: key, task, action: input.action, bookId: input.bookId, ordinal: input.ordinal, boundaryOrdinal: input.ordinal, language: lang };

    if (!plan && route.demo) {
      const d = demoAnswer(input.action, lang, ctx.passage.text, input.question);
      return ai.putCached({ ...base, provider: 'demo', model: 'demo', output: d.output, meta: JSON.stringify({ ...((d.meta as object) ?? {}), reason: route.reason }), isDemo: true });
    }

    const ins = instruction(input.action, input, lang);
    const system = systemPrompt(lang);
    const user = [
      `Book: ${ctx.book.title}${ctx.book.author ? ` by ${ctx.book.author}` : ''}`,
      `Chapter: ${ctx.chapter?.title ?? 'unknown'}`,
      `The reader has read ${ctx.percent}% of the book.`,
      ctx.preceding.length ? `Earlier text in this chapter (context only):\n${fence(ctx.preceding.join('\n\n'))}` : '',
      `Selected passage:\n${fence(ctx.passage.text)}`,
      `Task: ${ins.text}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    if (plan) {
      return localHindi(ai, plan, base, ctx.passage.text,
        (spec) => askCacheKey({ ...input, action: 'explain_simple' }, 'en', spec), user, input.detail);
    }
    if (input.action === 'define') {
      const res = await ai.callJson(route, { system, user, maxTokens: ins.maxTokens }, wordsSchema);
      const output = res.value.words.map((w) => `${w.word}: ${w.meaning}${w.hindi ? ` (${w.hindi})` : ''}`).join('\n');
      return ai.putCached({ ...base, provider: res.provider, model: res.model, output, meta: JSON.stringify({ words: res.value.words }), isDemo: false });
    }

    let res = await ai.call(route, { system, user, maxTokens: ins.maxTokens });
    let meta: Record<string, unknown> = {};
    // Small local models sometimes ignore the language rule; retry once more firmly.
    if (lang === 'hi' && !hasDevanagari(res.text)) {
      res = await ai.call(route, { system, user: `${user}\n\nImportant: write the whole answer in Hindi using Devanagari letters (हिंदी).`, maxTokens: ins.maxTokens });
      if (!hasDevanagari(res.text)) meta = { langMismatch: true };
    }
    const output = cleanAnswer(res.text, input.detail === 'long' ? 280 : 150);
    return ai.putCached({ ...base, provider: res.provider, model: res.model, output, meta: JSON.stringify(meta), isDemo: false });
  });
}

// Strip markdown the model may still add and cap the length for the e-ink screen.
export function cleanAnswer(text: string, maxWords: number) {
  const plain = text
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return truncateWords(plain, maxWords);
}

// ---------------------------------------------------------------------------
// The same actions for text that lives on the device (KOReader plugin).
// The plugin sends only the selection and, optionally, text from the same page
// *before* it, so nothing from later in the book can reach the model.
export interface AskTextInput {
  title: string;
  author?: string;
  chapter?: string;
  percent?: number;
  before?: string;
  text: string;
  action: Action;
  detail: Detail;
  question?: string;
  target?: Lang;
  // The device can show follow-up questions as buttons
  suggest?: boolean;
  // Earlier questions and answers about this same passage, oldest first
  history?: { q: string; a: string }[];
}

export async function askAboutText(db: DB, ai: AiService, input: AskTextInput): Promise<AskResult> {
  const prefs = getPrefs(db);
  const fake = { bookId: 0, ordinal: 0, action: input.action, detail: input.detail, question: input.question, target: input.target };
  const lang = languageFor(input.action, fake, prefs.explainLanguage);
  const task = ACTIONS[input.action].task;
  const route = ai.route(task, { bookContent: true });
  const text = input.text.slice(0, 4000);
  const before = (input.before ?? '').slice(-1500);
  const plan = hindiPlan(ai, input.action, lang, text);
  const routeSpec = plan?.spec ?? (route.demo ? 'demo' : `${route.provider!.name}:${route.model}`);
  // Only a strong external model gets the extra work. The small local model loses
  // the format, and its general knowledge is not good enough to rely on.
  const strong = !!input.suggest && !plan && !route.demo && !route.provider!.isLocal;
  const suggest = strong && input.action !== 'define' && input.action !== 'translate';
  const open = strong && input.action === 'custom';
  const history = input.history ?? [];
  // Extra parts are added only when used, so answers cached before this still count
  const extra = [...(suggest ? ['suggest-v1'] : []), ...(history.length ? [history] : [])];
  const cacheKey = (action: Action, language: Lang, spec: string) => sha256(
    JSON.stringify(['text-v2', input.title, input.author ?? '', text, before, language, action, input.detail, (input.question ?? '').trim().toLowerCase(), spec, ...extra]),
  );
  const key = cacheKey(input.action, lang, routeSpec);
  const cached = ai.getCached(key);
  if (cached) {
    ai.logUsage({ task, provider: cached.provider, model: cached.model, cached: true });
    return cached;
  }
  return ai.runOnce(key, async () => {
    const base = { cacheKey: key, task, action: input.action, bookId: null, ordinal: null, boundaryOrdinal: null, language: lang };
    if (!plan && route.demo) {
      const d = demoAnswer(input.action, lang, text, input.question);
      return ai.putCached({ ...base, provider: 'demo', model: 'demo', output: d.output, meta: JSON.stringify({ ...((d.meta as object) ?? {}), reason: route.reason }), isDemo: true });
    }
    const ins = instruction(input.action, fake, lang);
    if (open) {
      ins.text = `Answer the reader's question: ${fence(input.question ?? '')}\nUse the passage and earlier context first. If they do not contain the answer, say so in a few words and then answer from general knowledge about the real world, never from the rest of this book. ${
        input.detail === 'long' ? 'Use 150 to 250 words.' : input.detail === 'simple' ? 'Use 25 to 60 very easy words.' : 'Use 40 to 120 words.'}`;
    }
    const system = systemPrompt(lang, open ? NO_SPOILERS_OPEN : NO_SPOILERS);
    const user = [
      `Book: ${input.title.slice(0, 200)}${input.author ? ` by ${input.author.slice(0, 120)}` : ''}`,
      input.chapter ? `Chapter: ${input.chapter.slice(0, 200)}` : '',
      typeof input.percent === 'number' ? `The reader has read ${Math.round(input.percent)}% of the book.` : '',
      before ? `Earlier text on this page (context only):\n${fence(before)}` : '',
      `Selected passage:\n${fence(text)}`,
      history.length ? `Conversation so far about this passage (context only):\n${fence(history.map((t) => `Reader: ${t.q}\nYou: ${t.a}`).join('\n\n'))}` : '',
      `Task: ${ins.text}${suggest ? `\n${SUGGEST}` : ''}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    if (plan) {
      return localHindi(ai, plan, base, text, (spec) => cacheKey('explain_simple', 'en', spec), user, input.detail);
    }
    if (input.action === 'define') {
      const res = await ai.callJson(route, { system, user, maxTokens: ins.maxTokens }, wordsSchema);
      const output = res.value.words.map((w) => `${w.word}: ${w.meaning}${w.hindi ? ` (${w.hindi})` : ''}`).join('\n');
      return ai.putCached({ ...base, provider: res.provider, model: res.model, output, meta: JSON.stringify({ words: res.value.words }), isDemo: false });
    }
    let res = await ai.call(route, { system, user, maxTokens: ins.maxTokens });
    let meta: Record<string, unknown> = {};
    if (lang === 'hi' && !hasDevanagari(res.text)) {
      res = await ai.call(route, { system, user: `${user}\n\nImportant: write the whole answer in Hindi using Devanagari letters (हिंदी).`, maxTokens: ins.maxTokens });
      if (!hasDevanagari(res.text)) meta = { langMismatch: true };
    }
    const split = suggest ? splitSuggestions(res.text) : { answer: res.text, suggestions: [] };
    if (split.suggestions.length) meta = { ...meta, suggestions: split.suggestions };
    const output = cleanAnswer(split.answer, input.detail === 'long' ? 280 : 150);
    return ai.putCached({ ...base, provider: res.provider, model: res.model, output, meta: JSON.stringify(meta), isDemo: false });
  });
}

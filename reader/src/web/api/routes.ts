// JSON API used by the KOReader plugin (Stage B) and by scripts.
// Auth: `Authorization: Bearer <token>` from /api/pair. Keys for AI providers
// never leave the server; the device only ever sees answers.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, like, or } from 'drizzle-orm';
import { schema, OWNER_ID } from '../../db/client.js';
import { redeemPin } from '../../auth/auth.js';
import { ACTIONS, askAboutText, isAction, suggestionsOf } from '../../reader/ask.js';
import { AiUnavailable } from '../../ai/service.js';
import { createCard, dueQueue, reviewCard, RATINGS } from '../../revision/cards.js';
import { latestEdition, editionByDate, storiesForMode, type Mode } from '../../news/pipeline.js';
import { editionEpub, editionText } from '../../news/export.js';
import { askClaude, claudeSchema } from '../../agent/claude.js';
import { latestScout, scoutStatus, scoutText } from '../../agent/opportunities.js';
import { askBookCached } from '../../memory/qa.js';
import { readBoundary } from '../../library/reading.js';
import { getPrefs, setPrefs } from '../../lib/prefs.js';
import { registerKoreader } from '../../reader/koreader.js';
import { askLibrary, libraryQuery } from '../../memory/library.js';
import { recallEarlier } from '../../memory/koreader.js';
import type { Ctx } from '../../jobs/tasks.js';

const askSchema = z.object({
  title: z.string().min(1).max(300),
  author: z.string().max(200).optional(),
  chapter: z.string().max(300).optional(),
  percent: z.number().min(0).max(100).optional(),
  before: z.string().max(6000).optional(),
  text: z.string().min(1).max(6000),
  action: z.string(),
  detail: z.enum(['short', 'long', 'simple']).default('short'),
  question: z.string().max(500).optional(),
  target: z.enum(['en', 'hi', 'hinglish']).optional(),
  // Sent by devices that show follow-up questions as buttons
  suggest: z.boolean().default(false),
  history: z.array(z.object({ q: z.string().max(500), a: z.string().max(4000) })).max(4).default([]),
});

const cardSchema = z.object({
  question: z.string().min(3).max(1000),
  answer: z.string().min(1).max(2000),
  source: z.string().max(300).optional(),
});

const noteSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(10000),
  source: z.string().max(300).optional(),
});

export function registerApi(app: FastifyInstance, ctx: Ctx) {
  const { db, sqlite, ai, cfg } = ctx;
  registerKoreader(app, ctx);

  app.post('/api/koreader/library', { bodyLimit: 96 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (req.device?.kind !== 'koreader') return reply.code(403).send({ error: 'Pair KOReader first.' });
    const query = libraryQuery.safeParse(req.body);
    if (!query.success) return reply.code(400).send({ error: 'Choose the search scope and enter a question.' });
    return askLibrary(ctx, query.data);
  });

  app.post('/api/koreader/memory', { bodyLimit: 65536, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (req.device?.kind !== 'koreader') return reply.code(403).send({ error: 'Pair KOReader first.' });
    const p = z.object({
      previous: z.string().min(1).max(16000),
      page: z.number().int().positive().max(99_999_999),
      question: z.string().max(500).default(''),
    }).safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'Check the page or shorten your question.' });
    return { text: await recallEarlier(ctx, p.data.previous, p.data.question, p.data.page) };
  });

  app.post('/api/koreader/section', async (req, reply) => {
    if (req.device?.kind !== 'koreader') return reply.code(403).send({ error: 'Pair KOReader first.' });
    const p = z.object({ key: z.string().max(64), enabled: z.boolean() }).safeParse(req.body);
    const sections = getPrefs(db).newsSections;
    if (!p.success || !sections.some((s) => s.key === p.data.key))
      return reply.code(400).send({ error: 'Choose a newspaper section.' });
    const newsSections = sections.map((s) => s.key === p.data.key ? { ...s, enabled: p.data.enabled } : s);
    if (!newsSections.some((s) => s.enabled && !['idea', 'think', 'opportunities'].includes(s.key)))
      return reply.code(400).send({ error: 'Keep at least one news section.' });
    setPrefs(db, { newsSections });
    return { newsSections };
  });

  // Liveness for Docker and the plugin's "Test connection".
  app.get('/api/health', { config: { public: true } }, async () => {
    sqlite.prepare('select 1').get();
    return { ok: true, name: 'aviato-reader', version: '0.1.0' };
  });

  app.post('/api/pair', { config: { public: true, rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ pin: z.string().max(12), name: z.string().max(60).default('KOReader') }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Send {"pin": "123456"}.' });
    const token = redeemPin(db, body.data.pin, body.data.name, 'koreader');
    if (!token) return reply.code(401).send({ error: 'That PIN did not work. PINs expire after 10 minutes.' });
    return { token };
  });

  app.get('/api/me', async (req) => ({ device: req.device?.name, kind: req.device?.kind, prefs: getPrefs(db) }));

  app.get('/api/actions', async () => ({ actions: Object.entries(ACTIONS).map(([id, a]) => ({ id, label: a.label })) }));

  // Ask about a selection on the device. Waits up to AI_SYNC_WAIT_MS; if the
  // model is slower the client gets 202 and polls with the same body.
  app.post('/api/ask', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid request.', issues: parsed.error.issues.slice(0, 3) });
    const b = parsed.data;
    if (!isAction(b.action)) return reply.code(400).send({ error: `Unknown action "${b.action}".` });
    if (b.action === 'custom' && !b.question?.trim()) return reply.code(400).send({ error: 'Type a question first.' });
    const work = askAboutText(db, ai, { ...b, action: b.action });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'wait'>((r) => {
      timer = setTimeout(() => r('wait'), cfg.AI_SYNC_WAIT_MS);
    });
    try {
      const res = await Promise.race([work, timeout]);
      if (res === 'wait') {
        work.catch(() => undefined); // keep running in the background; next poll hits the cache
        return reply.code(202).send({ pending: true, message: 'Still thinking. Try again in a few seconds.' });
      }
      return { id: res.id, answer: res.output, isDemo: res.isDemo, provider: res.provider, model: res.model, language: res.language,
        ...(b.suggest ? { suggestions: suggestionsOf(res) } : {}) };
    } catch (e) {
      const msg = e instanceof AiUnavailable ? e.message : 'The AI request failed.';
      return reply.code(503).send({ error: msg });
    } finally {
      clearTimeout(timer);
    }
  });

  // Any question for Claude, with short follow-up history. Same 202 rule as /api/ask:
  // the Kindle repeats the request (same id) until the answer is ready.
  app.post('/api/claude', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = claudeSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'Type a question of up to 1000 characters.' });
    const work = askClaude(ai, p.data);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'wait'>((r) => {
      timer = setTimeout(() => r('wait'), cfg.AI_SYNC_WAIT_MS);
    });
    try {
      const res = await Promise.race([work, timeout]);
      if (res === 'wait') {
        work.catch(() => undefined); // keeps running; the next check finds the answer or the error
        return reply.code(202).send({ pending: true });
      }
      return { answer: res.output, model: res.model };
    } catch (e) {
      return reply.code(503).send({ error: e instanceof AiUnavailable ? e.message : 'Claude could not answer. Try again.' });
    } finally {
      clearTimeout(timer);
    }
  });

  app.post('/api/cards', async (req, reply) => {
    const p = cardSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'Question and answer are required.' });
    const res = createCard(db, { kind: 'qa', question: p.data.question, answer: p.data.answer, sourceType: 'book', sourceLabel: p.data.source ?? 'KOReader' });
    return res.ok ? { id: res.id } : reply.code(409).send({ error: res.reason });
  });

  app.post('/api/notes', async (req, reply) => {
    const p = noteSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'Title and text are required.' });
    const now = Date.now();
    const row = db
      .insert(schema.notes)
      .values({ userId: OWNER_ID, title: p.data.title, body: p.data.source ? `${p.data.body}\n\n— ${p.data.source}` : p.data.body, source: 'ai', createdAt: now, updatedAt: now })
      .returning({ id: schema.notes.id })
      .get();
    return { id: row.id };
  });

  // Revision on the device: due cards, then one rating per card.
  app.get('/api/revision/due', async () => {
    const q = dueQueue(db);
    return { cards: q.cards.map((c) => ({ id: c.id, question: c.question, answer: c.answer, source: c.sourceLabel })), ratings: RATINGS };
  });

  app.post('/api/revision/:id/review', async (req, reply) => {
    const id = parseInt((req.params as { id: string }).id, 10);
    const rating = z.object({ rating: z.number().int().min(1).max(4) }).safeParse(req.body);
    if (!rating.success) return reply.code(400).send({ error: 'rating must be 1 (Again) to 4 (Easy).' });
    const res = reviewCard(db, id, rating.data.rating as 1 | 2 | 3 | 4);
    return res ? { ok: true, due: res.due } : reply.code(404).send({ error: 'No such card.' });
  });

  // Today's newspaper as plain text (the plugin shows it in a text viewer).
  app.get('/api/daily', async (req, reply) => {
    const q = req.query as { date?: string; mode?: string };
    const mode: Mode = q.mode === '5' || q.mode === '15' ? q.mode : 'deep';
    const ed = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? editionByDate(db, q.date) : latestEdition(db);
    if (!ed || ed.edition.status !== 'ready') return reply.code(404).send({ error: 'No edition is ready yet.' });
    return { date: ed.edition.editionDate, isDemo: ed.edition.isDemo, text: editionText(ed, mode) };
  });

  // Today's newspaper as a book for KOReader. Base64 inside JSON, because the
  // dashboard's private bridge (the Kindle's usual way in) only carries JSON.
  app.get('/api/daily/book', async (req, reply) => {
    const q = req.query as { mode?: string };
    const mode: Mode = q.mode === '5' || q.mode === 'deep' ? q.mode : '15';
    const ed = latestEdition(db);
    if (!ed) return reply.code(404).send({ error: 'No newspaper is ready yet. It is made overnight and is ready by 6:00 AM.' });
    const epub = Buffer.from(editionEpub(ed, mode));
    return { date: ed.edition.editionDate, mode, size: epub.length, epub: epub.toString('base64') };
  });

  // One small answer for the dashboard's AI Reader screen: what is waiting to be read.
  app.get('/api/koreader/today', async () => {
    const ed = latestEdition(db);
    const headline = ed?.sections.flatMap((s) => storiesForMode(s.data.stories ?? [], '15'))[0]?.headline ?? null;
    const scout = latestScout(db, 2);
    return {
      paper: headline ? { date: ed!.edition.editionDate, headline } : null,
      due: dueQueue(db).cards.length,
      pick: scout?.picks[0]?.title ?? null,
    };
  });

  // Today's opportunity scout picks as plain text (dashboard tool), plus the raw picks.
  app.get('/api/scout', async (_req, reply) => {
    const scout = latestScout(db, 2);
    if (!scout?.picks.length) {
      const st = scoutStatus(db)?.status;
      return reply.code(404).send({ error: st === 'pending' ? 'The scout is searching the web now. Try again in a few minutes.' : 'No picks yet. The scout searches the web every morning at 4:00 AM.' });
    }
    return { date: scout.date, count: scout.picks.length, text: scoutText(scout), picks: scout.picks };
  });

  // Spoiler-free questions about a book that is also in the server library,
  // matched by title. The boundary is the server's reading progress for it.
  app.post('/api/book-question', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = z.object({ title: z.string().min(1).max(300), question: z.string().min(2).max(500) }).safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'title and question are required.' });
    const t = p.data.title.trim();
    const book = db
      .select()
      .from(schema.books)
      .where(or(eq(schema.books.title, t), like(schema.books.title, `${t.replace(/[%_]/g, '')}%`)))
      .orderBy(desc(schema.books.createdAt))
      .get();
    if (!book) return reply.code(404).send({ error: 'This book is not in your Aviato library, so there is no spoiler-safe memory for it.' });
    if (readBoundary(db, book.id) < 0) return reply.code(409).send({ error: 'Open this book in Aviato first so it knows how far you have read.' });
    try {
      const res = await askBookCached(db, sqlite, ai, book.id, p.data.question);
      const meta = JSON.parse(res.meta ?? '{}') as { refs?: unknown; notReached?: boolean };
      return { book: book.title, answer: res.output, isDemo: res.isDemo, notReached: meta.notReached ?? false, refs: meta.refs ?? [] };
    } catch (e) {
      return reply.code(503).send({ error: e instanceof AiUnavailable ? e.message : 'The AI request failed.' });
    }
  });

  void and;
}

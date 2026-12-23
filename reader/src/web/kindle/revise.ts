// Daily revision on the Kindle: FSRS review session, quiz, card management.
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { schema, OWNER_ID } from '../../db/client.js';
import { html } from '../../lib/html.js';
import { shortDate } from '../../lib/time.js';
import { truncateWords } from '../../lib/text.js';
import { buildQuiz, createCard, dueQueue, intervalPreview, listCards, reviewCard, revisionStats, cardHistory, RATINGS } from '../../revision/cards.js';
import type { Ctx } from '../../jobs/tasks.js';
import { btn, btnRow, errorPage, page, pageParam, pager, postBtn, topBar } from './layout.js';
import type { Grade } from 'ts-fsrs';

const int = (v: unknown) => parseInt(String(v ?? ''), 10);
const RATING_NAMES = ['', 'Again', 'Hard', 'Good', 'Easy'];

export function registerRevise(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const getCard = (id: number) => db.select().from(schema.flashcards).where(and(eq(schema.flashcards.id, id), eq(schema.flashcards.userId, OWNER_ID))).get();

  app.get('/revise', async (_req, reply) => {
    const q = dueQueue(db);
    const s = revisionStats(db);
    const body = html`${topBar(null, 'Daily revision')}
<div class="rows">
<div class="row"><span class="label">Due now</span><span class="title">${q.dueCount} review · ${q.newCount} new</span></div>
<div class="row"><span class="label">Today</span><span class="title">${s.reviewedToday} reviewed · streak ${s.streakDays} day${s.streakDays === 1 ? '' : 's'}</span></div>
<div class="row"><span class="label">Recall (30 days)</span><span class="title">${s.retention === null ? '—' : `${s.retention}%`} · ${s.total} cards</span></div>
</div>
${q.cards.length ? btn('/revise/next', `Start (${q.cards.length} cards, about ${Math.max(1, Math.round(q.cards.length * 0.6))} min)`, 'primary') : html`<p>Nothing due. Well done.</p>`}
${btnRow(btn('/revise/quiz', 'Short quiz'), btn('/revise/new', 'New card'))}
${btn('/revise/cards', 'Browse cards')}`;
    return reply.type('text/html').send(page({ title: 'Daily revision', body }));
  });

  app.get('/revise/next', async (_req, reply) => {
    const q = dueQueue(db);
    if (!q.cards.length) {
      const body = html`${topBar({ href: '/revise', label: 'Revision' })}<h1 style="margin-top:18px">Session complete.</h1><p>Come back tomorrow for the next cards.</p>${btn('/', 'Home', 'primary')}`;
      return reply.type('text/html').send(page({ title: 'Done', body }));
    }
    return reply.redirect(`/revise/card/${q.cards[0].id}`, 303);
  });

  app.get('/revise/card/:id', async (req, reply) => {
    const card = getCard(int((req.params as { id: string }).id));
    if (!card) return reply.code(404).type('text/html').send(errorPage('Not found', 'No such card.', '/revise'));
    const show = (req.query as { show?: string }).show === '1';
    const remaining = dueQueue(db).cards.length;
    const body = html`${topBar({ href: '/revise', label: 'Revision' }, `${remaining} left`)}
<div class="label" style="margin-top:12px">${card.kind === 'cloze' ? 'Fill in the blank' : card.kind === 'vocab' ? 'Vocabulary' : card.kind === 'concept' ? 'Concept' : 'Question'}</div>
<div class="card-q">${card.question}</div>
${show
  ? html`<div class="card-a">${card.answer}</div>
<table class="bar rate"><tr>${intervalPreview(card).map((r) => html`<td>${postBtn(`/revise/card/${card.id}/rate`, r.label, { rating: r.value })}<span class="interval">${r.text}</span></td>`)}</tr></table>`
  : btn(`/revise/card/${card.id}?show=1`, 'Show answer', 'primary')}
<p class="refs" style="margin-top:14px">${card.sourceLabel ?? card.sourceType}${card.isDemo ? ' · demo card' : ''}</p>
${show ? btn(`/revise/cards/${card.id}`, 'Edit or suspend', 'small') : ''}`;
    return reply.type('text/html').send(page({ title: 'Revision', body }));
  });

  app.post('/revise/card/:id/rate', async (req, reply) => {
    const rating = int(((req.body ?? {}) as Record<string, string>).rating);
    if (![1, 2, 3, 4].includes(rating)) return reply.code(400).send();
    reviewCard(db, int((req.params as { id: string }).id), rating as Grade);
    return reply.redirect('/revise/next', 303);
  });

  // ---------------------------------------------------------------- quiz --
  app.get('/revise/quiz', async (req, reply) => {
    const qs = req.query as { seed?: string; i?: string; score?: string };
    const seed = int(qs.seed) || Date.now() % 1_000_000;
    const i = Math.max(0, int(qs.i) || 0);
    const score = Math.max(0, int(qs.score) || 0);
    const quiz = buildQuiz(db, 5, seed);
    if (!quiz.length) return reply.type('text/html').send(page({ title: 'Quiz', body: html`${topBar({ href: '/revise', label: 'Revision' })}<p style="margin-top:16px">A quiz needs at least four flashcards.</p>` }));
    if (i >= quiz.length) {
      const body = html`${topBar({ href: '/revise', label: 'Revision' }, 'Quiz')}<h1 style="margin-top:18px">You scored ${score} of ${quiz.length}.</h1>${btn(`/revise/quiz`, 'New quiz', 'primary')}${btn('/revise', 'Back to revision')}`;
      return reply.type('text/html').send(page({ title: 'Quiz', body }));
    }
    const item = quiz[i];
    const body = html`${topBar({ href: '/revise', label: 'Revision' }, `Question ${i + 1} of ${quiz.length}`)}
<div class="card-q">${item.question}</div>
${item.options.map((o, k) => btn(`/revise/quiz/answer?seed=${seed}&i=${i}&score=${score}&c=${k}`, truncateWords(o, 20)))}`;
    return reply.type('text/html').send(page({ title: 'Quiz', body }));
  });

  app.get('/revise/quiz/answer', async (req, reply) => {
    const qs = req.query as Record<string, string>;
    const seed = int(qs.seed);
    const i = int(qs.i);
    const quiz = buildQuiz(db, 5, seed);
    const item = quiz[i];
    if (!item) return reply.redirect('/revise/quiz', 303);
    const right = int(qs.c) === item.correct;
    const score = (int(qs.score) || 0) + (right ? 1 : 0);
    const body = html`${topBar({ href: '/revise', label: 'Revision' }, `Question ${i + 1} of ${quiz.length}`)}
<h1 style="margin-top:16px">${right ? 'Correct.' : 'Not quite.'}</h1>
<div class="card-q" style="font-size:20px">${item.question}</div>
<div class="card-a">${item.options[item.correct]}</div>
${btn(`/revise/quiz?seed=${seed}&i=${i + 1}&score=${score}`, 'Next ›', 'primary')}`;
    return reply.type('text/html').send(page({ title: 'Quiz', body }));
  });

  // ---------------------------------------------------------- management --
  app.get('/revise/new', async (_req, reply) => {
    const body = html`${topBar({ href: '/revise', label: 'Revision' }, 'New card')}
<form method="post" action="/revise/new"><label for="q">Question</label><textarea id="q" name="question" maxlength="400"></textarea>
<label for="a">Answer</label><textarea id="a" name="answer" maxlength="600"></textarea>
<button class="btn primary" type="submit">Save card</button></form>`;
    return reply.type('text/html').send(page({ title: 'New card', body }));
  });

  app.post('/revise/new', async (req, reply) => {
    const f = (req.body ?? {}) as Record<string, string>;
    const r = createCard(db, { kind: 'qa', question: String(f.question ?? ''), answer: String(f.answer ?? ''), sourceType: 'manual', sourceLabel: 'Written by you' });
    const body = html`${topBar({ href: '/revise', label: 'Revision' })}<h1 style="margin-top:18px">${r.ok ? 'Card saved.' : `Not saved: ${r.reason}`}</h1>${btn('/revise/new', 'Another card')}${btn('/revise', 'Back to revision')}`;
    return reply.type('text/html').send(page({ title: 'Saved', body }));
  });

  app.get('/revise/cards', async (req, reply) => {
    const pageNo = pageParam((req.query as { page?: string }).page);
    const per = 5;
    const cards = listCards(db, { limit: per + 1, offset: (pageNo - 1) * per });
    const body = html`${topBar({ href: '/revise', label: 'Revision' }, 'Cards')}
<div class="rows">${cards.slice(0, per).map((c) => html`<a class="row" href="/revise/cards/${c.id}"><span style="font-size:19px">${truncateWords(c.question, 18)}</span><span class="meta">${c.suspended ? 'suspended · ' : ''}due ${shortDate(c.due)}</span></a>`)}</div>
${pager('/revise/cards', pageNo, cards.length > per ? pageNo + 1 : pageNo)}`;
    return reply.type('text/html').send(page({ title: 'Cards', body }));
  });

  app.get('/revise/cards/:id', async (req, reply) => {
    const card = getCard(int((req.params as { id: string }).id));
    if (!card) return reply.code(404).send();
    const history = cardHistory(db, card.id).slice(0, 5);
    const body = html`${topBar({ href: '/revise/cards', label: 'Cards' }, 'Edit card')}
<form method="post" action="/revise/cards/${card.id}"><label for="q">Question</label><textarea id="q" name="question" maxlength="400">${card.question}</textarea>
<label for="a">Answer</label><textarea id="a" name="answer" maxlength="600">${card.answer}</textarea>
<button class="btn primary" type="submit">Save</button></form>
${btnRow(postBtn(`/revise/cards/${card.id}/suspend`, card.suspended ? 'Unsuspend' : 'Suspend'), postBtn(`/revise/cards/${card.id}/delete`, 'Delete'))}
<p class="refs">${card.sourceLabel ?? card.sourceType} · created ${shortDate(card.createdAt)} · next review ${shortDate(card.due)}</p>
${history.length ? html`<p class="refs">History: ${history.map((h) => `${shortDate(h.reviewedAt)} ${RATING_NAMES[h.rating]}`).join(', ')}</p>` : ''}`;
    return reply.type('text/html').send(page({ title: 'Edit card', body }));
  });

  app.post('/revise/cards/:id', async (req, reply) => {
    const id = int((req.params as { id: string }).id);
    const f = (req.body ?? {}) as Record<string, string>;
    const question = String(f.question ?? '').trim().slice(0, 400);
    const answer = String(f.answer ?? '').trim().slice(0, 600);
    if (question && answer) db.update(schema.flashcards).set({ question, answer, updatedAt: Date.now() }).where(and(eq(schema.flashcards.id, id), eq(schema.flashcards.userId, OWNER_ID))).run();
    return reply.redirect(`/revise/cards/${id}`, 303);
  });

  app.post('/revise/cards/:id/:what', async (req, reply) => {
    const { id, what } = req.params as { id: string; what: string };
    const card = getCard(int(id));
    if (!card) return reply.code(404).send();
    if (what === 'suspend') db.update(schema.flashcards).set({ suspended: !card.suspended }).where(eq(schema.flashcards.id, card.id)).run();
    else if (what === 'delete') {
      db.delete(schema.flashcards).where(eq(schema.flashcards.id, card.id)).run();
      return reply.redirect('/revise/cards', 303);
    }
    return reply.redirect(`/revise/cards/${card.id}`, 303);
  });

  void RATINGS;
}

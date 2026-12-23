// Reader, passage actions (Ask AI), answers and spoiler-free book questions.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { schema, OWNER_ID } from '../../db/client.js';
import { html } from '../../lib/html.js';
import { getPrefs } from '../../lib/prefs.js';
import { truncateWords } from '../../lib/text.js';
import { renderTextPng } from '../../lib/hindiImage.js';
import { chapterAt, getPage, getProgress, passageAt, recordPageView, setBoundary } from '../../library/reading.js';
import { ACTIONS, askAboutPassage, isAction, type DefinedWords } from '../../reader/ask.js';
import { askBookCached, memoryOverview, recentConversation, SUGGESTED_QUESTIONS, NOT_FOUND } from '../../memory/qa.js';
import { NOT_REACHED } from '../../memory/guard.js';
import { createCard, generateCards } from '../../revision/cards.js';
import { onChaptersCompleted, type Ctx } from '../../jobs/tasks.js';
import { aiText, btn, btnRow, demoNotice, errorPage, page, pageCount, pageParam, pager, postBtn, readerClasses, topBar } from './layout.js';
import type { Lang } from '../../ai/prompts.js';
import { dedupeKey } from '../../lib/text.js';

const int = (v: unknown) => {
  const n = parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? n : NaN;
};

// Wait up to `ms` for a promise; report whether it finished.
async function settle<T>(p: Promise<T>, ms: number): Promise<{ state: 'done'; value: T } | { state: 'pending' } | { state: 'error'; error: Error }> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<{ state: 'pending' }>((r) => (timer = setTimeout(() => r({ state: 'pending' }), ms)));
  try {
    return await Promise.race([p.then((value) => ({ state: 'done' as const, value })), timeout]);
  } catch (e) {
    return { state: 'error', error: e as Error };
  } finally {
    clearTimeout(timer);
  }
}

export function registerReader(app: FastifyInstance, ctx: Ctx) {
  const { db, sqlite, ai, cfg, jobs } = ctx;

  const getBook = (id: number) => db.select().from(schema.books).where(and(eq(schema.books.id, id), eq(schema.books.userId, OWNER_ID))).get();

  // ------------------------------------------------------------- reading --
  app.get('/read/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { at?: string };
    const book = getBook(int(id));
    if (!book) return reply.code(404).type('text/html').send(errorPage('Not found', 'That book is not in your library.', '/library'));
    if (book.status !== 'ready' && book.totalPassages === 0) return reply.type('text/html').send(errorPage('Not readable yet', book.statusDetail ?? 'This book could not be read.', `/book/${book.id}`));
    const prefs = getPrefs(db);
    const progress = getProgress(db, book.id);
    const at = Number.isFinite(int(q.at)) ? int(q.at) : progress?.currentOrdinal ?? 0;
    const pg = getPage(db, book.id, at, prefs);
    const view = recordPageView(db, book.id, pg.start, pg.end, req.device?.id ?? null);
    onChaptersCompleted(jobs, book.id, view.completedChapters);
    const pct = Math.round(((pg.end + 1) / Math.max(1, pg.total)) * 100);
    const chapterLabel = pg.chapter ? truncateWords(pg.chapter.title, 5) : '';
    const body = html`${topBar({ href: `/book/${book.id}`, label: 'Book' }, html`${chapterLabel} · ${pct}%`)}
<div class="reader ${readerClasses(prefs)}">
${pg.passages.map((p) => {
  const cls = `${p.kind}${p.cont ? ' cont' : ''}`;
  return prefs.tapToSelect
    ? html`<a class="${cls}" href="/read/${book.id}/p/${p.ordinal}">${p.text}</a>`
    : html`<span class="${cls}">${p.text}</span>`;
})}
</div>
${btnRow(pg.prevStart !== null ? btn(`/read/${book.id}?at=${pg.prevStart}`, '‹ Previous') : html`<span class="btn">&nbsp;</span>`, pg.nextStart !== null ? btn(`/read/${book.id}?at=${pg.nextStart}`, 'Next ›', 'primary') : btn(`/book/${book.id}`, 'The end'))}`;
    return reply.type('text/html').send(page({ title: book.title, body }));
  });

  // ------------------------------------------------------ passage actions --
  app.get('/read/:id/p/:ord', async (req, reply) => {
    const { id, ord } = req.params as { id: string; ord: string };
    const book = getBook(int(id));
    const passage = book && passageAt(db, book.id, int(ord));
    if (!book || !passage) return reply.code(404).type('text/html').send(errorPage('Not found', 'That passage does not exist.', '/library'));
    const prefs = getPrefs(db);
    const ch = chapterAt(db, book.id, passage.ordinal);
    const action = (a: keyof typeof ACTIONS, extra: Record<string, string> = {}) => postBtn(`/read/${book.id}/p/${passage.ordinal}/ask`, ACTIONS[a].label, { action: a, ...extra });
    const base = `/read/${book.id}/p/${passage.ordinal}`;
    const body = html`${topBar({ href: `/read/${book.id}`, label: 'Back to book' }, ch ? truncateWords(ch.title, 4) : '')}
<div class="selected">${truncateWords(passage.text, 70)}</div>
${btnRow(action('explain_simple'), action('explain_hindi'))}
${btnRow(action('explain_hinglish'), action('example'))}
${btnRow(action('define'), action('summarize'))}
${btnRow(action('translate', { target: prefs.translateTarget }), btn(`${base}/question`, 'Ask a question'))}
${btnRow(postBtn(`${base}/flashcard`, 'Save as flashcard'), postBtn(`${base}/note`, 'Save to notes'))}
${btnRow(postBtn(`${base}/highlight`, 'Highlight'), postBtn(`${base}/bookmark`, 'Bookmark'))}
${btn(`/read/${book.id}`, '‹ Back to book', 'primary')}`;
    return reply.type('text/html').send(page({ title: 'Passage', body }));
  });

  app.get('/read/:id/p/:ord/question', async (req, reply) => {
    const { id, ord } = req.params as { id: string; ord: string };
    const book = getBook(int(id));
    const passage = book && passageAt(db, book.id, int(ord));
    if (!book || !passage) return reply.code(404).type('text/html').send(errorPage('Not found', 'That passage does not exist.'));
    const body = html`${topBar({ href: `/read/${book.id}/p/${passage.ordinal}`, label: 'Passage' })}
<div class="selected">${truncateWords(passage.text, 50)}</div>
<form method="post" action="/read/${book.id}/p/${passage.ordinal}/ask">
<input type="hidden" name="action" value="custom">
<label for="q">Your question</label>
<textarea id="q" name="question" maxlength="500"></textarea>
<button class="btn primary" type="submit">Ask</button></form>
${btn(`/read/${book.id}`, '‹ Back to book')}`;
    return reply.type('text/html').send(page({ title: 'Ask a question', body }));
  });

  app.post('/read/:id/p/:ord/ask', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id, ord } = req.params as { id: string; ord: string };
    const f = (req.body ?? {}) as Record<string, string>;
    const book = getBook(int(id));
    const passage = book && passageAt(db, book.id, int(ord));
    const action = f.action ?? '';
    if (!book || !passage || !isAction(action)) return reply.code(400).type('text/html').send(errorPage('Cannot do that', 'Unknown passage or action.'));
    const question = (f.question ?? '').slice(0, 500);
    if (action === 'custom' && !question.trim()) return reply.redirect(`/read/${book.id}/p/${passage.ordinal}/question`, 303);
    const target = (['hi', 'en', 'hinglish'].includes(f.target ?? '') ? f.target : undefined) as Lang | undefined;
    const input = { bookId: book.id, ordinal: passage.ordinal, action, detail: f.detail === 'long' ? 'long' : 'short', question, target } as const;
    const back = `/read/${book.id}/p/${passage.ordinal}`;
    const res = await settle(track(back, askAboutPassage(db, ai, input)), cfg.AI_SYNC_WAIT_MS);
    return respondWithAnswer(reply, res, back);
  });

  // Shared: redirect to the answer, or show "still thinking", or an error.
  function respondWithAnswer(reply: FastifyReply, res: Awaited<ReturnType<typeof settle<{ id: number; cacheKey: string }>>>, backTo: string) {
    if (res.state === 'done') return reply.redirect(`/answer/${res.value.id}`, 303);
    if (res.state === 'error') return reply.type('text/html').send(errorPage('Aviato could not answer', res.error.message, backTo));
    return reply.type('text/html').send(waitingPage(backTo));
  }

  // Work still running after the sync wait is tracked per "back" path, so the
  // waiting page can find the answer (or the error) when it checks again.
  const pendingByBack = new Map<string, number>();
  const failedByBack = new Map<string, string>();
  function track<T>(back: string, p: Promise<T>): Promise<T> {
    pendingByBack.set(back, Date.now());
    failedByBack.delete(back);
    p.catch((e: Error) => failedByBack.set(back, e.message));
    return p;
  }
  function waitingPage(backTo: string) {
    const check = `/wait?back=${encodeURIComponent(backTo)}`;
    return page({
      title: 'Thinking…',
      refreshSeconds: 12,
      body: html`${topBar({ href: backTo, label: 'Back' })}
<h1 style="margin-top:18px">Still thinking…</h1>
<p>Aviato is working on this on the home server. Small local models can take up to a minute.</p>
<p class="muted">This page checks again by itself every 12 seconds.</p>
${btn(check, 'Check again', 'primary')}
${btn(backTo, 'Cancel')}`,
    });
  }

  // After waiting: the newest answer created for this passage/book since the wait started.
  app.get('/wait', async (req, reply) => {
    const back = String((req.query as { back?: string }).back ?? '/');
    if (!/^\/(read|book)\/\d+(\/p\/\d+|\/ask)?$/.test(back)) return reply.redirect('/', 303);
    const since = pendingByBack.get(back) ?? Date.now() - 10 * 60_000;
    const m = back.match(/^\/(?:read|book)\/(\d+)(?:\/p\/(\d+))?/)!;
    const bookId = int(m[1]);
    const ordinal = m[2] !== undefined ? int(m[2]) : null;
    const rows = db
      .select()
      .from(schema.aiResponses)
      .where(eq(schema.aiResponses.bookId, bookId))
      .all()
      .filter((r) => r.createdAt >= since - 1000 && (ordinal === null ? r.action === 'book_question' : r.ordinal === ordinal))
      .sort((a, b) => b.createdAt - a.createdAt);
    if (rows[0]) {
      pendingByBack.delete(back);
      return reply.redirect(`/answer/${rows[0].id}`, 303);
    }
    const failed = failedByBack.get(back);
    if (failed) {
      failedByBack.delete(back);
      return reply.type('text/html').send(errorPage('Aviato could not answer', failed, back));
    }
    return reply.type('text/html').send(waitingPage(back));
  });

  // ------------------------------------------------------------- answers --
  app.get('/answer/:id', async (req, reply) => {
    const row = db.select().from(schema.aiResponses).where(eq(schema.aiResponses.id, int((req.params as { id: string }).id))).get();
    if (!row || !row.bookId) return reply.code(404).type('text/html').send(errorPage('Not found', 'That answer is no longer available.'));
    const prefs = getPrefs(db);
    const meta = JSON.parse(row.meta ?? '{}') as { words?: DefinedWords; reason?: string; question?: string; refs?: { chapterIdx: number; title: string }[]; notReached?: boolean; langMismatch?: boolean };
    const imgUrl = `/answer-img/${row.id}`;

    if (row.action === 'book_question') {
      const body = html`${topBar({ href: `/read/${row.bookId}`, label: 'Back to book' }, 'Ask about book')}
<p class="q">${meta.question ?? ''}</p>
<div class="answer">${aiText(row.output, prefs, imgUrl)}</div>
${meta.refs?.length ? html`<p class="refs">From: ${meta.refs.map((r) => `Ch ${r.chapterIdx + 1} (${truncateWords(r.title, 4)})`).join(', ')}</p>` : ''}
${meta.reason && !row.isDemo ? html`<div class="notice">${meta.reason}</div>` : ''}
${demoNotice(row.isDemo, meta.reason)}
${btnRow(btn(`/book/${row.bookId}/ask`, 'Ask another'), row.output !== NOT_REACHED && row.output !== NOT_FOUND ? postBtn(`/answer/${row.id}/note`, 'Save to notes') : '')}
${btn(`/read/${row.bookId}`, '‹ Back to book', 'primary')}`;
      return reply.type('text/html').send(page({ title: 'Answer', body }));
    }

    const passage = row.ordinal !== null ? passageAt(db, row.bookId, row.ordinal) : undefined;
    const label = row.action && isAction(row.action) ? ACTIONS[row.action].label : 'Answer';
    const words = meta.words;
    const body = html`${topBar({ href: `/read/${row.bookId}`, label: 'Back to book' }, label)}
${passage ? html`<div class="selected">${truncateWords(passage.text, 30)}</div>` : ''}
<div class="answer">${words && !row.isDemo ? html`${words.map((w) => html`<p><b>${w.word}</b>: ${w.meaning}${w.hindi ? html` (${w.hindi})` : ''}</p>`)}` : aiText(row.output, prefs, imgUrl)}</div>
${meta.langMismatch ? html`<div class="notice">The model did not answer in Hindi. A larger model may be needed.</div>` : ''}
${demoNotice(row.isDemo, meta.reason)}
${row.action !== 'define' && row.action !== 'translate' && passage
  ? postBtn(`/read/${row.bookId}/p/${row.ordinal}/ask`, 'Expand', { action: row.action ?? 'explain_simple', detail: 'long', target: row.language ?? undefined })
  : ''}
${btnRow(postBtn(`/answer/${row.id}/flashcard`, 'Save as flashcard'), postBtn(`/answer/${row.id}/note`, 'Save to notes'))}
${passage ? btn(`/read/${row.bookId}/p/${row.ordinal}`, 'Other actions') : ''}
${btn(`/read/${row.bookId}`, '‹ Back to book', 'primary')}`;
    return reply.type('text/html').send(page({ title: label, body }));
  });

  app.get('/answer-img/:id', async (req, reply) => {
    const row = db.select().from(schema.aiResponses).where(eq(schema.aiResponses.id, int((req.params as { id: string }).id))).get();
    if (!row) return reply.code(404).send();
    const png = renderTextPng(row.output, { fontSize: 24 });
    if (!png) return reply.code(503).type('text/plain').send('No Devanagari font installed on the server.');
    return reply.type('image/png').header('cache-control', 'private, max-age=86400').send(png);
  });

  app.post('/answer/:id/flashcard', async (req, reply) => {
    const row = db.select().from(schema.aiResponses).where(eq(schema.aiResponses.id, int((req.params as { id: string }).id))).get();
    if (!row || !row.bookId) return reply.code(404).send();
    const book = getBook(row.bookId);
    const ch = row.ordinal !== null ? chapterAt(db, row.bookId, row.ordinal) : undefined;
    const label = `${book?.title ?? 'Book'}${ch ? ` · ${ch.title}` : ''}`;
    const meta = JSON.parse(row.meta ?? '{}') as { words?: DefinedWords };
    let made = 0;
    let reason = '';
    if (row.action === 'define' && meta.words && !row.isDemo) {
      // One vocabulary card per defined word
      for (const w of meta.words) {
        const r = createCard(db, { kind: 'vocab', question: `What does "${w.word}" mean?`, answer: `${w.meaning}${w.hindi ? ` (${w.hindi})` : ''}`, sourceType: 'explanation', bookId: row.bookId, ordinal: row.ordinal, sourceLabel: label });
        if (r.ok) made++;
        else reason = r.reason;
      }
    } else {
      const passage = row.ordinal !== null ? passageAt(db, row.bookId, row.ordinal) : undefined;
      const question = row.action === 'book_question' ? String(JSON.parse(row.meta ?? '{}').question ?? '') : `What is the idea in this passage? "${truncateWords(passage?.text ?? '', 30)}"`;
      const r = createCard(db, { kind: 'concept', question, answer: truncateWords(row.output, 70), sourceType: 'explanation', bookId: row.bookId, ordinal: row.ordinal, sourceLabel: label, isDemo: row.isDemo });
      if (r.ok) made++;
      else reason = r.reason;
    }
    return reply.type('text/html').send(savedPage(made ? `Saved ${made} flashcard${made > 1 ? 's' : ''}.` : `Not saved: ${reason}`, `/answer/${row.id}`, row.bookId));
  });

  app.post('/answer/:id/note', async (req, reply) => {
    const row = db.select().from(schema.aiResponses).where(eq(schema.aiResponses.id, int((req.params as { id: string }).id))).get();
    if (!row || !row.bookId) return reply.code(404).send();
    const meta = JSON.parse(row.meta ?? '{}') as { question?: string };
    const passage = row.ordinal !== null ? passageAt(db, row.bookId, row.ordinal) : undefined;
    const title = row.action === 'book_question' ? meta.question ?? 'Question' : `${row.action && isAction(row.action) ? ACTIONS[row.action].label : 'Answer'}: ${truncateWords(passage?.text ?? '', 8)}`;
    const body = passage ? `"${passage.text}"\n\n${row.output}` : row.output;
    db.insert(schema.notes).values({ userId: OWNER_ID, bookId: row.bookId, ordinal: row.ordinal, title: title.slice(0, 200), body, source: 'ai', createdAt: Date.now(), updatedAt: Date.now() }).run();
    return reply.type('text/html').send(savedPage('Saved to notes.', `/answer/${row.id}`, row.bookId));
  });

  function savedPage(message: string, back: string, bookId: number) {
    return page({ title: 'Saved', body: html`${topBar({ href: back, label: 'Back' })}<h1 style="margin-top:18px">${message}</h1>${btn(`/read/${bookId}`, '‹ Back to book', 'primary')}${btn(back, 'Back to answer')}` });
  }

  // ------------------------------------------------------- passage saves --
  app.post('/read/:id/p/:ord/:what', async (req, reply) => {
    const { id, ord, what } = req.params as { id: string; ord: string; what: string };
    const book = getBook(int(id));
    const passage = book && passageAt(db, book.id, int(ord));
    if (!book || !passage) return reply.code(404).send();
    const ch = chapterAt(db, book.id, passage.ordinal);
    const label = `${book.title}${ch ? ` · ${ch.title}` : ''}`;
    const back = `/read/${book.id}/p/${passage.ordinal}`;
    let message = '';
    if (what === 'highlight') {
      const r = db
        .insert(schema.highlights)
        .values({ userId: OWNER_ID, bookId: book.id, ordinal: passage.ordinal, text: passage.text, source: 'reader', dedupeKey: dedupeKey('hl', book.id, passage.ordinal), createdAt: Date.now() })
        .onConflictDoNothing()
        .run();
      message = r.changes ? 'Highlighted.' : 'Already highlighted.';
    } else if (what === 'bookmark') {
      const r = db.insert(schema.bookmarks).values({ userId: OWNER_ID, bookId: book.id, ordinal: passage.ordinal, label: truncateWords(passage.text, 8), createdAt: Date.now() }).onConflictDoNothing().run();
      message = r.changes ? 'Bookmarked.' : 'Already bookmarked.';
    } else if (what === 'note') {
      db.insert(schema.notes).values({ userId: OWNER_ID, bookId: book.id, ordinal: passage.ordinal, title: `${book.title}: ${truncateWords(passage.text, 6)}`.slice(0, 200), body: passage.text, source: 'passage', createdAt: Date.now(), updatedAt: Date.now() }).run();
      message = 'Saved to notes.';
    } else if (what === 'flashcard') {
      const res = await settle(
        generateCards(db, ai, { text: passage.text, context: label, bookContent: true, max: 2, base: { sourceType: 'book', bookId: book.id, ordinal: passage.ordinal, sourceLabel: label } }),
        cfg.AI_SYNC_WAIT_MS,
      );
      if (res.state === 'done') message = res.value.created.length ? `Saved ${res.value.created.length} flashcard${res.value.created.length > 1 ? 's' : ''}${res.value.demo ? ' (demo: fill-in-the-blank)' : ''}.` : `No card saved: ${res.value.rejected[0] ?? 'nothing worth a card here.'}`;
      else if (res.state === 'pending') message = 'Aviato is still writing the flashcards. They will appear in Daily revision shortly.';
      else message = `Could not create flashcards: ${res.error.message}`;
    } else return reply.code(404).send();
    return reply.type('text/html').send(savedPage(message, back, book.id));
  });

  // ------------------------------------------------- book questions (memory) --
  app.get('/book/:id/ask', async (req, reply) => {
    const book = getBook(int((req.params as { id: string }).id));
    if (!book) return reply.code(404).type('text/html').send(errorPage('Not found', 'No such book.'));
    const progress = getProgress(db, book.id);
    const history = recentConversation(db, book.id, 4);
    const body = html`${topBar({ href: `/read/${book.id}`, label: 'Back to book' }, 'Ask about book')}
<p class="muted">Answers only use the ${Math.round(progress?.percent ?? 0)}% you have read.</p>
${SUGGESTED_QUESTIONS.map((q) => postBtn(`/book/${book.id}/ask`, q, { q }, 'small'))}
<form method="post" action="/book/${book.id}/ask"><label for="q">Or ask your own (e.g. "Who is …?")</label>
<input type="text" id="q" name="q" maxlength="300"><button class="btn primary" type="submit">Ask</button></form>
${history.length ? html`<hr><div class="label">Recent</div>${history.filter((m) => m.role === 'user').slice(-2).map((m) => html`<p class="q">${m.content}</p>`)}` : ''}`;
    return reply.type('text/html').send(page({ title: 'Ask about this book', body }));
  });

  app.post('/book/:id/ask', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const book = getBook(int((req.params as { id: string }).id));
    const q = String(((req.body ?? {}) as Record<string, string>).q ?? '').trim().slice(0, 300);
    if (!book) return reply.code(404).send();
    if (!q) return reply.redirect(`/book/${book.id}/ask`, 303);
    const back = `/book/${book.id}/ask`;
    const res = await settle(track(back, askBookCached(db, sqlite, ai, book.id, q)), cfg.AI_SYNC_WAIT_MS);
    return respondWithAnswer(reply, res, back);
  });

  app.get('/book/:id/memory', async (req, reply) => {
    const book = getBook(int((req.params as { id: string }).id));
    if (!book) return reply.code(404).send();
    const pageNo = pageParam((req.query as { page?: string }).page);
    const m = memoryOverview(db, book.id);
    // Page 1: characters & concepts; pages 2+: chapter summaries (2 per page)
    const ents = Object.values(m.entities?.content ?? {});
    const per = 2;
    const pages = 1 + pageCount(m.summaries.length, per);
    let content;
    if (pageNo === 1) {
      content = html`<div class="label" style="margin-top:12px">Characters and concepts so far</div>
${ents.length ? ents.slice(0, 10).map((e) => html`<p><b>${e.name}</b> — ${truncateWords(e.notes.map((n) => n.text).join(' '), 30)}</p>`) : html`<p class="muted">Nothing yet. Memory is built after you finish each chapter.</p>`}
${m.entities?.isDemo ? demoNotice(true, 'Built without an AI model (extractive).') : ''}`;
    } else {
      const slice = m.summaries.slice((pageNo - 2) * per, (pageNo - 1) * per);
      content = html`${slice.map((s) => html`<div class="label" style="margin-top:12px">Ch ${s.chapterIdx + 1}: ${m.chapters.find((c) => c.idx === s.chapterIdx)?.title ?? ''}</div><p>${s.summary}</p>${s.isDemo ? html`<p class="muted">(demo summary)</p>` : ''}`)}`;
    }
    const body = html`${topBar({ href: `/book/${book.id}`, label: 'Book' }, 'Book memory')}${content}${pager(`/book/${book.id}/memory`, pageNo, pages)}`;
    return reply.type('text/html').send(page({ title: 'Book memory', body }));
  });

  // Mark everything up to the current page as read (or move the boundary).
  app.post('/book/:id/mark-read', async (req, reply) => {
    const book = getBook(int((req.params as { id: string }).id));
    const f = (req.body ?? {}) as Record<string, string>;
    if (!book) return reply.code(404).send();
    const ordinal = Math.max(-1, Math.min(book.totalPassages - 1, int(f.ordinal)));
    if (!Number.isFinite(ordinal)) return reply.code(400).send();
    setBoundary(db, book.id, ordinal);
    jobs.enqueue('book_memory', { bookId: book.id }, { dedupeKey: `book_memory:${book.id}:mark:${ordinal}` });
    return reply.redirect(`/book/${book.id}`, 303);
  });
}

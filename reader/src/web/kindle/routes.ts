// Kindle pages: home, pairing, library, book, contents, search, bookmarks,
// highlights, notes, settings and statistics.
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import fs from 'node:fs';
import { schema, OWNER_ID } from '../../db/client.js';
import { html } from '../../lib/html.js';
import { getPrefs, setPrefs, type Prefs } from '../../lib/prefs.js';
import { greeting, longDate, istDate, shortDate } from '../../lib/time.js';
import { truncateWords, hasDevanagari } from '../../lib/text.js';
import { chapterAt, chaptersOf, getProgress, readingStats } from '../../library/reading.js';
import { redeemPin, setSessionCookie } from '../../auth/auth.js';
import { dueQueue } from '../../revision/cards.js';
import { latestEdition, readingMinutes } from '../../news/pipeline.js';
import { searchPermitted } from '../../memory/retrieval.js';
import type { Ctx } from '../../jobs/tasks.js';
import { btn, btnRow, errorPage, page, pageCount, pageParam, pager, postBtn, topBar } from './layout.js';
import { renderTextPng } from '../../lib/hindiImage.js';

const int = (v: unknown) => parseInt(String(v ?? ''), 10);

import { latestScout } from '../../agent/opportunities.js';
export function registerKindle(app: FastifyInstance, ctx: Ctx) {
  const { db, sqlite, cfg } = ctx;

  // ---------------------------------------------------------------- home --
  app.get('/', async (_req, reply) => {
    const user = db.select().from(schema.users).where(eq(schema.users.id, OWNER_ID)).get();
    const current = db
      .select({ p: schema.readingProgress, b: schema.books })
      .from(schema.readingProgress)
      .innerJoin(schema.books, eq(schema.books.id, schema.readingProgress.bookId))
      .where(eq(schema.readingProgress.userId, OWNER_ID))
      .orderBy(desc(schema.readingProgress.lastOpenedAt))
      .limit(1)
      .get();
    const ch = current ? chapterAt(db, current.b.id, current.p.currentOrdinal) : undefined;
    const ed = latestEdition(db);
    const today = istDate();
    const prefs = getPrefs(db);
    const q = dueQueue(db);
    const due = q.cards.length;
    const scout = latestScout(db, 1);
    const body = html`<div class="masthead">AVIATO</div>
<div class="greet">${greeting()}, ${user?.name ?? 'Reader'}.</div>
<div class="rows">
${current
  ? html`<a class="row" href="/read/${current.b.id}"><span class="label">Continue reading</span><span class="title">${truncateWords(current.b.title, 9)}</span><span class="meta">${ch ? `Chapter ${ch.idx + 1}` : ''} · ${Math.round(current.p.percent)}% completed</span></a>`
  : html`<a class="row" href="/library"><span class="label">Continue reading</span><span class="title">Choose a book</span><span class="meta">Upload books from the admin page on your Mac</span></a>`}
<a class="row" href="/daily"><span class="label">The Aviato Daily</span><span class="title">${ed ? (ed.edition.editionDate === today ? "Today's edition" : `Edition of ${shortDate(Date.parse(ed.edition.editionDate))}`) : 'No edition yet'}</span><span class="meta">${ed ? `${readingMinutes(ed.sections, prefs.dailyMode)} min · ${prefs.dailyMode === 'deep' ? 'deep reading' : prefs.dailyMode + '-minute'} mode` : 'Ready by 6:00 AM'}</span></a>
${scout?.picks.length ? html`<a class="row" href="/scout"><span class="label">Opportunities</span><span class="title">${scout.picks.length} picks for you</span><span class="meta">Ideas, jobs, tools and reads found this morning</span></a>` : ''}
<a class="row" href="/revise"><span class="label">Daily revision</span><span class="title">${due ? `${due} card${due > 1 ? 's' : ''} due` : 'All done for today'}</span></a>
</div>
<div class="rows links">
<a class="row" href="/library">My library</a>
<a class="row" href="${current ? `/book/${current.b.id}/ask` : '/library'}">Ask AI</a>
<a class="row" href="/notes">Saved notes</a>
<a class="row" href="/settings">Settings</a>
</div>
<div class="dateline">${longDate(today)}</div>`;
    return reply.type('text/html').send(page({ title: 'Aviato', body }));
  });

  // ------------------------------------------------------------- pairing --
  app.get('/pair', { config: { public: true } }, async (req, reply) => {
    const err = (req.query as { e?: string }).e;
    const body = html`<div class="masthead">AVIATO</div>
<h1 style="margin-top:18px">Pair this device</h1>
<p>On your Mac open Aviato admin → Devices and create a pairing PIN, or run <b>npm run cli -- pair</b> on Aviato.</p>
${err ? html`<div class="notice">That PIN did not work. PINs expire after 10 minutes.</div>` : ''}
<form method="post" action="/pair">
<label for="pin">6-digit PIN</label><input type="text" id="pin" name="pin" inputmode="numeric" maxlength="7" autocomplete="off">
<label for="name">Device name</label><input type="text" id="name" name="name" value="Kindle" maxlength="40">
<button class="btn primary" type="submit">Pair</button></form>`;
    return reply.type('text/html').send(page({ title: 'Pair device', body }));
  });

  app.post('/pair', { config: { public: true, rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const f = (req.body ?? {}) as Record<string, string>;
    const token = redeemPin(db, String(f.pin ?? ''), String(f.name ?? 'Kindle'), 'browser');
    if (!token) return reply.redirect('/pair?e=1', 303);
    setSessionCookie(reply, token, cfg.COOKIE_SECURE);
    return reply.redirect('/', 303);
  });

  // One-time pairing link (/pair/go?pin=123456): lets the owner open the Kindle
  // browser straight onto a fresh PIN, e.g. over SSH, without typing on e-ink.
  // Same single-use, 10-minute, guess-limited PIN as the form above.
  // Path form /pair/go/123456 too: the Kindle's app launcher drops "=" from URLs.
  app.get('/pair/go/:pin', { config: { public: true, rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = redeemPin(db, String((req.params as { pin: string }).pin), 'Kindle', 'browser');
    if (!token) return reply.redirect('/pair?e=1', 303);
    setSessionCookie(reply, token, cfg.COOKIE_SECURE);
    return reply.redirect('/', 303);
  });
  app.get('/pair/go', { config: { public: true, rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const pin = String((req.query as { pin?: string }).pin ?? '');
    const token = redeemPin(db, pin, 'Kindle', 'browser');
    if (!token) return reply.redirect('/pair?e=1', 303);
    setSessionCookie(reply, token, cfg.COOKIE_SECURE);
    return reply.redirect('/', 303);
  });

  // ------------------------------------------------------------- library --
  app.get('/library', async (req, reply) => {
    const q = String((req.query as { q?: string }).q ?? '').trim().slice(0, 100);
    const pageNo = pageParam((req.query as { page?: string }).page);
    const per = 5;
    let ids: number[] | null = null;
    if (q) {
      const terms = q.replace(/["*^:()]/g, ' ').split(/\s+/).filter(Boolean).map((t) => `"${t}"*`).join(' ');
      ids = terms ? (sqlite.prepare('SELECT rowid AS id FROM books_fts WHERE books_fts MATCH ? LIMIT 200').all(terms) as { id: number }[]).map((r) => r.id) : [];
    }
    const all = db
      .select({ b: schema.books, p: schema.readingProgress })
      .from(schema.books)
      .leftJoin(schema.readingProgress, eq(schema.readingProgress.bookId, schema.books.id))
      .where(eq(schema.books.userId, OWNER_ID))
      .orderBy(desc(sql`coalesce(${schema.readingProgress.lastOpenedAt}, ${schema.books.createdAt})`))
      .all()
      .filter((r) => !ids || ids.includes(r.b.id));
    const slice = all.slice((pageNo - 1) * per, pageNo * per);
    const body = html`${topBar(null, 'My library')}
<form method="get" action="/library"><table class="bar"><tr><td style="width:70%"><input type="text" name="q" value="${q}" placeholder="Title or author"></td><td><button class="btn small" type="submit">Search</button></td></tr></table></form>
<div class="rows">${slice.length
      ? slice.map((r) => html`<a class="row" href="/book/${r.b.id}"><span class="title">${truncateWords(r.b.title, 10)}</span><span class="meta">${r.b.author || 'Unknown author'} · ${r.p ? `${Math.round(r.p.percent)}%` : 'not started'}${r.b.status !== 'ready' ? ' · needs attention' : ''}</span></a>`)
      : html`<p>${q ? 'No books match.' : 'Your library is empty. Upload books from Aviato admin on your Mac or phone.'}</p>`}</div>
${pager(`/library${q ? `?q=${encodeURIComponent(q)}` : ''}`, pageNo, pageCount(all.length, per))}`;
    return reply.type('text/html').send(page({ title: 'Library', body }));
  });

  app.get('/book/:id', async (req, reply) => {
    const book = db.select().from(schema.books).where(and(eq(schema.books.id, int((req.params as { id: string }).id)), eq(schema.books.userId, OWNER_ID))).get();
    if (!book) return reply.code(404).type('text/html').send(errorPage('Not found', 'No such book.', '/library'));
    const p = getProgress(db, book.id);
    const ch = p ? chapterAt(db, book.id, p.currentOrdinal) : undefined;
    const counts = sqlite
      .prepare('SELECT (SELECT count(*) FROM bookmarks WHERE book_id = ?) AS bm, (SELECT count(*) FROM highlights WHERE book_id = ?) AS hl, (SELECT count(*) FROM notes WHERE book_id = ?) AS nt')
      .get(book.id, book.id, book.id) as { bm: number; hl: number; nt: number };
    const body = html`${topBar({ href: '/library', label: 'Library' })}
<table class="bar" style="margin-top:12px"><tr>${book.coverPath ? html`<td style="width:150px"><img class="cover" src="/cover/${book.id}" alt=""></td>` : ''}<td style="vertical-align:top">
<h1>${book.title}</h1><p>${book.author}</p>
<p class="muted">${p ? `${Math.round(p.percent)}% read${ch ? ` · Chapter ${ch.idx + 1}` : ''}` : 'Not started'}</p></td></tr></table>
${book.status !== 'ready' ? html`<div class="notice">${book.statusDetail ?? 'This book needs attention.'}</div>` : ''}
${btn(`/read/${book.id}`, p ? 'Continue reading' : 'Start reading', 'primary')}
${btnRow(btn(`/book/${book.id}/toc`, 'Contents'), btn(`/book/${book.id}/search`, 'Search'))}
${btnRow(btn(`/book/${book.id}/ask`, 'Ask about book'), btn(`/book/${book.id}/memory`, 'Book memory'))}
${btnRow(btn(`/book/${book.id}/marks?type=bookmarks`, `Bookmarks (${counts.bm})`), btn(`/book/${book.id}/marks?type=highlights`, `Highlights (${counts.hl})`))}
${p ? postBtn(`/book/${book.id}/mark-read`, 'Mark read up to current page', { ordinal: Math.max(p.furthestOrdinal, p.currentOrdinal) }, 'small') : ''}`;
    return reply.type('text/html').send(page({ title: book.title, body }));
  });

  app.get('/cover/:id', async (req, reply) => {
    const book = db.select().from(schema.books).where(eq(schema.books.id, int((req.params as { id: string }).id))).get();
    if (!book?.coverPath || !fs.existsSync(book.coverPath)) return reply.code(404).send();
    const type = book.coverPath.endsWith('.png') ? 'image/png' : book.coverPath.endsWith('.gif') ? 'image/gif' : 'image/jpeg';
    return reply.type(type).header('cache-control', 'private, max-age=604800').send(fs.readFileSync(book.coverPath));
  });

  app.get('/book/:id/toc', async (req, reply) => {
    const bookId = int((req.params as { id: string }).id);
    const book = db.select().from(schema.books).where(eq(schema.books.id, bookId)).get();
    if (!book) return reply.code(404).send();
    const pageNo = pageParam((req.query as { page?: string }).page);
    const chapters = chaptersOf(db, bookId);
    const p = getProgress(db, bookId);
    const per = 7;
    const body = html`${topBar({ href: `/book/${bookId}`, label: 'Book' }, 'Contents')}
<div class="rows">${chapters.slice((pageNo - 1) * per, pageNo * per).map((c) => {
      const state = p && p.furthestOrdinal >= c.endOrdinal ? 'read' : p && p.furthestOrdinal >= c.startOrdinal ? 'reading' : '';
      return html`<a class="row" href="/read/${bookId}?at=${c.startOrdinal}"><span class="title">${c.idx + 1}. ${truncateWords(c.title, 10)}</span>${state ? html`<span class="meta">${state}</span>` : ''}</a>`;
    })}</div>${pager(`/book/${bookId}/toc`, pageNo, pageCount(chapters.length, per))}`;
    return reply.type('text/html').send(page({ title: 'Contents', body }));
  });

  // Search inside a book: by default only the part already read (no spoilers).
  app.get('/book/:id/search', async (req, reply) => {
    const bookId = int((req.params as { id: string }).id);
    const book = db.select().from(schema.books).where(eq(schema.books.id, bookId)).get();
    if (!book) return reply.code(404).send();
    const qs = req.query as { q?: string; all?: string };
    const q = String(qs.q ?? '').trim().slice(0, 100);
    const includeUnread = qs.all === '1';
    const p = getProgress(db, bookId);
    const boundary = includeUnread ? book.totalPassages : p?.furthestOrdinal ?? -1;
    const hits = q ? searchPermitted(sqlite, bookId, boundary, q, 6) : [];
    const body = html`${topBar({ href: `/book/${bookId}`, label: 'Book' }, 'Search')}
<form method="get" action="/book/${bookId}/search"><input type="text" name="q" value="${q}" maxlength="100">
<label class="choice"><input type="checkbox" name="all" value="1" ${includeUnread ? 'checked' : ''}>Include pages I have not read (may spoil)</label>
<button class="btn primary" type="submit">Search</button></form>
<div class="rows">${hits.map((h) => html`<a class="row" href="/read/${bookId}?at=${h.ordinal}"><span class="meta">Chapter ${h.chapterIdx + 1}</span>${truncateWords(h.text, 30)}</a>`)}</div>
${q && !hits.length ? html`<p>No matches${includeUnread ? '' : ' in what you have read'}.</p>` : ''}`;
    return reply.type('text/html').send(page({ title: 'Search', body }));
  });

  app.get('/book/:id/marks', async (req, reply) => {
    const bookId = int((req.params as { id: string }).id);
    const type = (req.query as { type?: string }).type === 'highlights' ? 'highlights' : 'bookmarks';
    const pageNo = pageParam((req.query as { page?: string }).page);
    const per = 5;
    const items =
      type === 'bookmarks'
        ? db.select().from(schema.bookmarks).where(eq(schema.bookmarks.bookId, bookId)).orderBy(asc(schema.bookmarks.ordinal)).all().map((b) => ({ ordinal: b.ordinal, text: b.label ?? '' }))
        : db.select().from(schema.highlights).where(eq(schema.highlights.bookId, bookId)).orderBy(asc(schema.highlights.ordinal)).all().map((h) => ({ ordinal: h.ordinal, text: h.text }));
    const body = html`${topBar({ href: `/book/${bookId}`, label: 'Book' }, type === 'bookmarks' ? 'Bookmarks' : 'Highlights')}
<div class="rows">${items.slice((pageNo - 1) * per, pageNo * per).map((i) =>
      i.ordinal !== null ? html`<a class="row" href="/read/${bookId}?at=${i.ordinal}">${truncateWords(i.text, 30)}</a>` : html`<div class="row">${truncateWords(i.text, 30)}</div>`,
    )}</div>
${items.length ? '' : html`<p>None yet. Tap a paragraph while reading to add one.</p>`}
${pager(`/book/${bookId}/marks?type=${type}`, pageNo, pageCount(items.length, per))}`;
    return reply.type('text/html').send(page({ title: type, body }));
  });

  // --------------------------------------------------------------- notes --
  app.get('/notes', async (req, reply) => {
    const pageNo = pageParam((req.query as { page?: string }).page);
    const per = 5;
    const total = db.select({ n: sql<number>`count(*)` }).from(schema.notes).where(eq(schema.notes.userId, OWNER_ID)).get()?.n ?? 0;
    const notes = db.select().from(schema.notes).where(eq(schema.notes.userId, OWNER_ID)).orderBy(desc(schema.notes.createdAt)).limit(per).offset((pageNo - 1) * per).all();
    const body = html`${topBar(null, 'Saved notes')}
<div class="rows">${notes.map((n) => html`<a class="row" href="/notes/${n.id}"><span class="title" style="font-size:20px">${truncateWords(n.title, 10)}</span><span class="meta">${shortDate(n.createdAt)}</span></a>`)}</div>
${total ? '' : html`<p>No notes yet. Use "Save to notes" while reading or on an AI answer.</p>`}
${btn('/notes/new', 'Write a note')}
${pager('/notes', pageNo, pageCount(total, per))}`;
    return reply.type('text/html').send(page({ title: 'Notes', body }));
  });

  app.get('/notes/new', async (_req, reply) => {
    const body = html`${topBar({ href: '/notes', label: 'Notes' })}
<form method="post" action="/notes/new"><label for="t">Title</label><input type="text" id="t" name="title" maxlength="200">
<label for="b">Note</label><textarea id="b" name="body" maxlength="5000"></textarea><button class="btn primary" type="submit">Save</button></form>`;
    return reply.type('text/html').send(page({ title: 'New note', body }));
  });

  app.post('/notes/new', async (req, reply) => {
    const f = (req.body ?? {}) as Record<string, string>;
    const body = String(f.body ?? '').trim().slice(0, 5000);
    if (!body) return reply.redirect('/notes/new', 303);
    db.insert(schema.notes).values({ userId: OWNER_ID, title: String(f.title ?? '').trim().slice(0, 200) || truncateWords(body, 6), body, source: 'manual', createdAt: Date.now(), updatedAt: Date.now() }).run();
    return reply.redirect('/notes', 303);
  });

  app.get('/notes/:id', async (req, reply) => {
    const n = db.select().from(schema.notes).where(and(eq(schema.notes.id, int((req.params as { id: string }).id)), eq(schema.notes.userId, OWNER_ID))).get();
    if (!n) return reply.code(404).type('text/html').send(errorPage('Not found', 'No such note.', '/notes'));
    const prefs = getPrefs(db);
    const body = html`${topBar({ href: '/notes', label: 'Notes' })}
<h1 style="margin-top:12px;font-size:22px">${n.title}</h1><p class="muted">${shortDate(n.createdAt)}</p>
<div class="answer">${prefs.hindiMode === 'image' && hasDevanagari(n.body) ? html`<img class="hindi" src="/notes/${n.id}/img" alt="">` : n.body.split(/\n{2,}/).map((p) => html`<p>${p}</p>`)}</div>
${n.bookId && n.ordinal !== null ? btn(`/read/${n.bookId}?at=${n.ordinal}`, 'Open in book') : ''}
${postBtn(`/notes/${n.id}/delete`, 'Delete note', {}, 'small')}`;
    return reply.type('text/html').send(page({ title: 'Note', body }));
  });

  app.get('/notes/:id/img', async (req, reply) => {
    const n = db.select().from(schema.notes).where(eq(schema.notes.id, int((req.params as { id: string }).id))).get();
    const png = n && renderTextPng(n.body);
    if (!png) return reply.code(404).send();
    return reply.type('image/png').send(png);
  });

  app.post('/notes/:id/delete', async (req, reply) => {
    db.delete(schema.notes).where(and(eq(schema.notes.id, int((req.params as { id: string }).id)), eq(schema.notes.userId, OWNER_ID))).run();
    return reply.redirect('/notes', 303);
  });

  // ------------------------------------------------------------ settings --
  app.get('/settings', async (req, reply) => {
    const prefs = getPrefs(db);
    const saved = (req.query as { saved?: string }).saved;
    const radio = <K extends keyof Prefs>(name: K, options: [string, string][]) =>
      options.map(([v, label]) => html`<label class="choice"><input type="radio" name="${name}" value="${v}" ${String(prefs[name]) === v ? 'checked' : ''}>${label}</label>`);
    const body = html`${topBar(null, 'Settings')}
${saved ? html`<div class="notice">Saved.</div>` : ''}
<form method="post" action="/settings">
<div class="label" style="margin-top:12px">Text size</div>${radio('fontSize', [['S', 'Small'], ['M', 'Medium'], ['L', 'Large'], ['XL', 'Extra large']])}
<div class="label" style="margin-top:12px">Line spacing</div>${radio('lineSpacing', [['tight', 'Compact'], ['normal', 'Normal'], ['loose', 'Relaxed']])}
<div class="label" style="margin-top:12px">Explanation language</div>${radio('explainLanguage', [['en', 'English'], ['hi', 'Hindi (हिंदी)'], ['hinglish', 'Hinglish']])}
<div class="label" style="margin-top:12px">Translate into</div>${radio('translateTarget', [['hi', 'Hindi'], ['en', 'English'], ['hinglish', 'Hinglish']])}
<div class="label" style="margin-top:12px">Hindi text</div>${radio('hindiMode', [['text', 'Show as text'], ['image', 'Show as image (if Hindi looks broken)']])}
<div class="label" style="margin-top:12px">Tap a paragraph</div>${radio('tapToSelect', [['true', 'Opens Ask AI actions'], ['false', 'Does nothing (reading only)']])}
<div class="label" style="margin-top:12px">Newspaper</div>${radio('dailyMode', [['5', '5-minute briefing'], ['15', '15-minute newspaper'], ['deep', 'Deep reading']])}
<label for="rl">Review cards per day</label><input type="number" id="rl" name="reviewLimit" value="${prefs.reviewLimit}" min="1" max="200">
<label for="nl">New cards per day</label><input type="number" id="nl" name="newCardLimit" value="${prefs.newCardLimit}" min="0" max="100">
<label for="pf">Page fill (lower if text runs off the screen)</label><input type="number" id="pf" name="pageFill" value="${prefs.pageFill}" min="0.5" max="1.3" step="0.02">
<button class="btn primary" type="submit">Save settings</button></form>
${btnRow(btn('/settings/hindi-test', 'Hindi test'), btn('/stats', 'Reading stats'))}`;
    return reply.type('text/html').send(page({ title: 'Settings', body }));
  });

  app.post('/settings', async (req, reply) => {
    const f = (req.body ?? {}) as Record<string, string>;
    const patch: Partial<Prefs> = {};
    const pick = <K extends keyof Prefs>(k: K, allowed: string[]) => {
      if (allowed.includes(f[k] as string)) (patch as Record<string, unknown>)[k] = f[k];
    };
    pick('fontSize', ['S', 'M', 'L', 'XL']);
    pick('lineSpacing', ['tight', 'normal', 'loose']);
    pick('explainLanguage', ['en', 'hi', 'hinglish']);
    pick('translateTarget', ['hi', 'en', 'hinglish']);
    pick('hindiMode', ['text', 'image']);
    pick('dailyMode', ['5', '15', 'deep']);
    if (f.tapToSelect === 'true' || f.tapToSelect === 'false') patch.tapToSelect = f.tapToSelect === 'true';
    const n = (k: string, lo: number, hi: number) => {
      const v = Number(f[k]);
      return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined;
    };
    const rl = n('reviewLimit', 1, 200);
    const nl = n('newCardLimit', 0, 100);
    const pf = n('pageFill', 0.5, 1.3);
    if (rl !== undefined) patch.reviewLimit = Math.round(rl);
    if (nl !== undefined) patch.newCardLimit = Math.round(nl);
    if (pf !== undefined) patch.pageFill = pf;
    setPrefs(db, patch);
    return reply.redirect('/settings?saved=1', 303);
  });

  // Compare live Devanagari text with the server-rendered image on the device.
  app.get('/settings/hindi-test', async (_req, reply) => {
    const sample = 'जब आप एक विकल्प चुनते हैं, तो आपको दूसरा विकल्प छोड़ना पड़ता है। क्षमा, ज्ञान, श्री, द्वार।';
    const body = html`${topBar({ href: '/settings', label: 'Settings' }, 'Hindi test')}
<div class="label" style="margin-top:12px">1. Text from the Kindle's fonts</div><p style="font-size:22px">${sample}</p>
<div class="label">2. Image rendered on Aviato</div><img class="hindi" src="/settings/hindi-test.png" alt="">
<p class="muted">If line 1 shows boxes, gaps or separated letters (compare the joined letters in क्ष, ज्ञ, श्र, द्व) choose "Show as image" in Settings.</p>
${btn('/settings', 'Back to settings')}`;
    return reply.type('text/html').send(page({ title: 'Hindi test', body }));
  });

  app.get('/settings/hindi-test.png', async (_req, reply) => {
    const png = renderTextPng('जब आप एक विकल्प चुनते हैं, तो आपको दूसरा विकल्प छोड़ना पड़ता है। क्षमा, ज्ञान, श्री, द्वार।', { fontSize: 22 });
    if (!png) return reply.code(503).type('text/plain').send('No Devanagari font on server');
    return reply.type('image/png').send(png);
  });

  // --------------------------------------------------------------- stats --
  app.get('/stats', async (_req, reply) => {
    const s = readingStats(db);
    const body = html`${topBar({ href: '/settings', label: 'Settings' }, 'Reading stats')}
<div class="rows">
<div class="row"><span class="label">This week</span><span class="title">${s.weekMinutes} min · ${s.pagesWeek} pages</span></div>
<div class="row"><span class="label">Reading streak</span><span class="title">${s.streakDays} day${s.streakDays === 1 ? '' : 's'}</span></div>
<div class="row"><span class="label">All time</span><span class="title">${s.totalMinutes} min in ${s.sessions} sessions</span></div>
<div class="row"><span class="label">Books finished</span><span class="title">${s.booksFinished}</span></div>
</div>`;
    return reply.type('text/html').send(page({ title: 'Stats', body }));
  });
}

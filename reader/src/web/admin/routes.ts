// Admin interface for the MacBook and phone: library uploads, newspaper
// sources and editions, flashcards, devices, AI routing/usage, jobs,
// backups and the desktop Kindle preview.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, desc, eq, sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { schema, OWNER_ID } from '../../db/client.js';
import { html, type SafeHtml } from '../../lib/html.js';
import { getPrefs, setPrefs, DEFAULT_SECTIONS } from '../../lib/prefs.js';
import { shortDateTime, istDate, istToUtc, zoneName, DAY_MS } from '../../lib/time.js';
import { truncateWords } from '../../lib/text.js';
import { importBook, deleteBook } from '../../library/import.js';
import { importClippings } from '../../library/clippings.js';
import { BookParseError } from '../../library/types.js';
import { createPin, listDevices, revokeDevice } from '../../auth/auth.js';
import { ankiExport, createCard, listCards, revisionStats } from '../../revision/cards.js';
import { editionByDate, sourcesStatus, MODE_LABEL, type Mode } from '../../news/pipeline.js';
import { calibreConvert, editionEpub, editionText, writeEditionFiles } from '../../news/export.js';
import { createBackup, exportData, listBackups } from '../../ops/backup.js';
import { readingStats } from '../../library/reading.js';
import { scoutStatus } from '../../agent/opportunities.js';
import type { Ctx } from '../../jobs/tasks.js';

const int = (v: unknown) => parseInt(String(v ?? ''), 10);

const NAV = [
  ['/admin', 'Overview'],
  ['/admin/library', 'Library'],
  ['/admin/news', 'Newspaper'],
  ['/admin/cards', 'Flashcards'],
  ['/admin/ai', 'AI'],
  ['/admin/devices', 'Devices'],
  ['/admin/system', 'System'],
  ['/admin/preview', 'Kindle preview'],
];

function layout(active: string, title: string, body: SafeHtml, flash?: { msg: string; err?: boolean }) {
  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Aviato admin</title><link rel="stylesheet" href="/static/admin.css"></head><body>
<header><a class="brand" href="/admin">AVIATO</a><nav>${NAV.map(([href, label]) => html`<a href="${href}" class="${href === active ? 'on' : ''}">${label}</a>`)}<a href="/">Kindle view ↗</a></nav></header>
<main>${flash ? html`<div class="flash ${flash.err ? 'err' : ''}">${flash.msg}</div>` : ''}<h1>${title}</h1>${body}</main></body></html>`.value;
}

const flashOf = (q: unknown) => {
  const { ok, err } = (q ?? {}) as { ok?: string; err?: string };
  return ok ? { msg: ok } : err ? { msg: err, err: true } : undefined;
};
const back = (reply: FastifyReply, to: string, msg: string, err = false) => reply.redirect(`${to}?${err ? 'err' : 'ok'}=${encodeURIComponent(msg)}`, 303);

export function registerAdmin(app: FastifyInstance, ctx: Ctx) {
  const { db, sqlite, cfg, ai, jobs } = ctx;
  const send = (reply: FastifyReply, s: string) => reply.type('text/html').send(s);

  // ------------------------------------------------------------ overview --
  app.get('/admin', async (req, reply) => {
    const counts = sqlite
      .prepare(
        `SELECT (SELECT count(*) FROM books) AS books, (SELECT count(*) FROM flashcards) AS cards, (SELECT count(*) FROM notes) AS notes,
                (SELECT count(*) FROM highlights) AS highlights, (SELECT count(*) FROM news_articles) AS articles`,
      )
      .get() as Record<string, number>;
    const today = editionByDate(db, istDate());
    const rs = readingStats(db);
    const rev = revisionStats(db);
    const routes = ai.routesSummary();
    const body = html`<div class="grid">
<div class="card"><h2>Library</h2><div class="stat">${counts.books}</div><div class="muted">books · ${counts.highlights} highlights · ${counts.notes} notes</div></div>
<div class="card"><h2>Reading this week</h2><div class="stat">${rs.weekMinutes} min</div><div class="muted">${rs.pagesWeek} pages · streak ${rs.streakDays} days</div></div>
<div class="card"><h2>Revision</h2><div class="stat">${counts.cards}</div><div class="muted">cards · recall ${rev.retention ?? '—'}% · ${rev.reviewedToday} reviewed today</div></div>
<div class="card"><h2>Today's paper</h2><div class="stat">${today?.edition.status ?? 'not yet'}</div><div class="muted">${counts.articles} articles stored · scheduled ${String(cfg.NEWSPAPER_HOUR_IST).padStart(2, '0')}:${String(cfg.NEWSPAPER_MINUTE_IST).padStart(2, '0')} ${zoneName()}</div></div>
</div>
<div class="card"><h2>AI routing</h2><table><tr><th>Task</th><th>Route</th><th>Status</th></tr>
${routes.map((r) => html`<tr><td>${r.task}</td><td class="mono">${r.spec}</td><td>${r.demo ? html`<span class="pill bad">demo</span> <span class="small muted">${r.reason}</span>` : html`<span class="pill ok">${r.local ? 'local' : 'external'}</span>`}</td></tr>`)}
</table><p class="small muted">Spent today: $${ai.spentToday().toFixed(4)} of $${cfg.AI_DAILY_BUDGET_USD.toFixed(2)} · external book content ${cfg.AI_ALLOW_EXTERNAL_BOOK_CONTENT ? 'ALLOWED' : 'blocked'}</p></div>`;
    return send(reply, layout('/admin', 'Overview', body, flashOf(req.query)));
  });

  // ------------------------------------------------------------- library --
  app.post('/admin/library/scan', async (_req, reply) => {
    jobs.enqueue('library_scan', { force: true }, { dedupeKey: `library_scan:manual:${Date.now()}`, maxAttempts: 1 });
    return back(reply, '/admin/library', 'Scan started. New books appear here in a few minutes.');
  });

  app.get('/admin/library', async (req, reply) => {
    const books = db.select({ b: schema.books, p: schema.readingProgress }).from(schema.books).leftJoin(schema.readingProgress, eq(schema.readingProgress.bookId, schema.books.id)).where(eq(schema.books.userId, OWNER_ID)).orderBy(desc(schema.books.createdAt)).all();
    const body = html`<div class="card"><h2>Upload a book</h2>
<form method="post" action="/admin/library/upload" enctype="multipart/form-data">
<input type="file" name="file" accept=".epub,.txt,.md,.markdown,.pdf" required>
<label class="inline"><input type="checkbox" name="permission" value="yes" required> I own this book or have permission to use it (DRM-free only)</label>
<label class="inline"><input type="checkbox" name="ocr" value="yes"> Run OCR if this is a scanned PDF (slow)</label>
<p><button type="submit">Upload</button></p></form>
<p class="small muted">EPUB, TXT, Markdown and text-based PDF. Max ${Math.round(cfg.MAX_UPLOAD_BYTES / 1024 / 1024)} MB. Books stay on Aviato.</p></div>
${cfg.LIBRARY_DIR ? html`<div class="card"><h2>Shared library folder</h2><p class="small muted">Books in <code>${cfg.LIBRARY_DIR}</code> are imported automatically every ${cfg.LIBRARY_SCAN_EVERY_HOURS} hours (read-only; the folder is never changed).</p>
<form method="post" action="/admin/library/scan"><button class="ghost">Scan now</button></form></div>` : ''}
<div class="card"><h2>Import Kindle highlights</h2>
<form method="post" action="/admin/clippings" enctype="multipart/form-data"><input type="file" name="file" accept=".txt" required>
<p class="small muted">Copy <code>documents/My Clippings.txt</code> from the Kindle over USB.</p><button type="submit">Import clippings</button></form></div>
<div class="card"><h2>Books (${books.length})</h2><table><tr><th>Title</th><th>Format</th><th>Passages</th><th>Progress</th><th></th></tr>
${books.map(({ b, p }) => html`<tr><td><b>${b.title}</b><br><span class="small muted">${b.author}${b.status !== 'ready' ? html` · <span class="pill bad">${b.status}</span> ${b.statusDetail}` : ''}</span></td><td>${b.format}</td><td>${b.totalPassages}</td><td>${p ? `${Math.round(p.percent)}%` : '—'}</td>
<td><a class="button ghost" href="/admin/preview?url=${encodeURIComponent(`/book/${b.id}`)}">Preview</a> <form class="inline" method="post" action="/admin/library/${b.id}/delete" onsubmit="return confirm('Delete this book and its progress, highlights and memory?')"><button class="danger">Delete</button></form></td></tr>`)}
</table></div>`;
    return send(reply, layout('/admin/library', 'Library', body, flashOf(req.query)));
  });

  app.post('/admin/library/upload', async (req, reply) => {
    const parts = req.parts();
    let file: { filename: string; data: Buffer } | null = null;
    const fields: Record<string, string> = {};
    for await (const part of parts) {
      if (part.type === 'file') file = { filename: part.filename, data: await part.toBuffer() };
      else fields[part.fieldname] = String(part.value);
    }
    if (!file) return back(reply, '/admin/library', 'No file received.', true);
    try {
      const r = await importBook(db, cfg, { filename: file.filename, data: new Uint8Array(file.data), permissionConfirmed: fields.permission === 'yes', ocr: fields.ocr === 'yes' });
      return back(reply, '/admin/library', r.duplicate ? `"${r.title}" is already in your library.` : `Imported "${r.title}"${r.status !== 'ready' ? ` (${r.statusDetail})` : ''}.`, r.status !== 'ready');
    } catch (e) {
      if (e instanceof BookParseError) return back(reply, '/admin/library', e.message, true);
      req.log.error({ err: (e as Error).message }, 'import failed');
      return back(reply, '/admin/library', 'Import failed: the file could not be read.', true);
    }
  });

  app.post('/admin/library/:id/delete', async (req, reply) => {
    deleteBook(db, int((req.params as { id: string }).id));
    return back(reply, '/admin/library', 'Book deleted.');
  });

  app.post('/admin/clippings', async (req, reply) => {
    const part = await req.file();
    if (!part) return back(reply, '/admin/library', 'No file received.', true);
    const r = importClippings(db, sqlite, (await part.toBuffer()).toString('utf8'));
    return back(reply, '/admin/library', `Found ${r.found} clippings, imported ${r.added} new (${r.linked} linked to library books).`);
  });

  // ----------------------------------------------------------- newspaper --
  app.get('/admin/news', async (req, reply) => {
    const prefs = getPrefs(db);
    const sources = sourcesStatus(db);
    const editions = db.select().from(schema.newspaperEditions).orderBy(desc(schema.newspaperEditions.editionDate)).limit(14).all();
    const calibre = fs.existsSync('/usr/bin/ebook-convert') || fs.existsSync('/opt/calibre/ebook-convert');
    const scout = scoutStatus(db);
    const scoutCount = scout?.status === 'ready' ? (JSON.parse(scout.picks) as unknown[]).length : 0;
    const body = html`<div class="card"><h2>Opportunity scout</h2>
<p class="small">Searches the web every day at ${String(cfg.SCOUT_HOUR_IST).padStart(2, '0')}:${String(cfg.SCOUT_MINUTE_IST).padStart(2, '0')} ${zoneName()} for business ideas, jobs and gigs, tools to try and things to learn. Picks appear in the Daily, on the Kindle home page and on the dashboard.
Last run: ${scout ? html`${scout.runDate} · ${scout.status}${scout.status === 'ready' ? ` · ${scoutCount} picks` : ''}${scout.error ? html` <span class="muted">${scout.error}</span>` : ''}` : 'never'}${scout?.status === 'ready' ? html` · <a href="/scout">view</a>` : ''}</p>
<form method="post" action="/admin/scout/profile"><label>Your profile (skills, city, remote or not, what you want more of). The scout sends this to Claude.</label>
<textarea name="profile" rows="5" maxlength="2000" style="width:100%">${prefs.scoutProfile}</textarea>
<p><button>Save profile</button></p></form>
<form method="post" action="/admin/scout/run"><button class="ghost">Run the scout now</button> <span class="small muted">Takes a few minutes in the background.</span></form></div>
<div class="card row"><form method="post" action="/admin/news/fetch"><button class="ghost">Fetch feeds now</button></form>
<form method="post" action="/admin/news/generate"><button>Generate today's edition now</button></form>
<span class="small muted">Runs as a background job; refresh in a few minutes. Scheduled daily at ${String(cfg.NEWSPAPER_HOUR_IST).padStart(2, '0')}:${String(cfg.NEWSPAPER_MINUTE_IST).padStart(2, '0')} ${zoneName()}.</span></div>
<div class="card"><h2>Editions</h2><table><tr><th>Date</th><th>Status</th><th>Model</th><th>Downloads</th></tr>
${editions.map((e) => {
      const stats = JSON.parse(e.stats ?? '{}') as { stories?: number; failedSources?: string[] };
      return html`<tr><td><a href="/daily/${e.editionDate}">${e.editionDate}</a></td><td>${e.status}${e.error ? html` <span class="small muted">${e.error}</span>` : ''}${stats.stories !== undefined ? html`<br><span class="small muted">${stats.stories} stories${stats.failedSources?.length ? ` · ${stats.failedSources.length} feeds failed` : ''}</span>` : ''}</td><td class="mono">${e.model ?? ''}</td>
<td>${e.status === 'ready' ? (['5', '15', 'deep'] as Mode[]).map((m) => html`<span class="small">${MODE_LABEL[m]}: <a href="/admin/news/edition/${e.editionDate}/epub?mode=${m}">EPUB</a> · <a href="/admin/news/edition/${e.editionDate}/txt?mode=${m}">TXT</a>${calibre ? html` · <a href="/admin/news/edition/${e.editionDate}/azw3?mode=${m}">AZW3</a>` : ''}</span><br>`) : ''}</td></tr>`;
    })}</table>${calibre ? '' : html`<p class="small muted">Calibre is not installed, so AZW3/MOBI conversion is off. EPUB works in KOReader; HTML works in the Kindle browser.</p>`}</div>
<div class="card"><h2>Sections</h2><form method="post" action="/admin/news/sections"><table><tr><th>Show</th><th>Order</th><th>Title</th></tr>
${prefs.newsSections.map((s, i) => html`<tr><td><input type="checkbox" name="on_${s.key}" value="1" ${s.enabled ? 'checked' : ''}></td><td><input type="number" name="order_${s.key}" value="${i + 1}" style="width:70px"></td><td><input type="text" name="title_${s.key}" value="${s.title}"></td></tr>`)}
</table><p><button>Save sections</button></p></form></div>
<div class="card"><h2>Add a feed</h2><form method="post" action="/admin/news/sources" class="grid">
<div><label>Name</label><input type="text" name="name" required></div><div><label>RSS or Atom URL</label><input type="url" name="url" required></div>
<div><label>Section</label><select name="section">${DEFAULT_SECTIONS.filter((s) => !['top', 'idea', 'think', 'opportunities'].includes(s.key)).map((s) => html`<option value="${s.key}">${s.title}</option>`)}</select></div>
<div><label>Weight</label><input type="number" name="weight" value="1" step="0.1" min="0.1" max="3"></div>
<div><label>&nbsp;</label><button>Add feed</button></div></form></div>
<div class="card"><h2>Feeds (${sources.length})</h2><table><tr><th>Name</th><th>Section</th><th>Status</th><th></th></tr>
${sources.map((s) => html`<tr><td>${s.name}<br><span class="small muted mono">${truncateWords(s.url, 8)}</span></td><td>${s.section} · ${s.weight}</td>
<td>${s.enabled ? '' : html`<span class="pill">disabled</span> `}${s.lastStatus ? html`<span class="pill ${s.lastStatus === 'error' ? 'bad' : 'ok'}">${s.lastStatus}</span>` : ''} <span class="small muted">${s.lastFetchedAt ? shortDateTime(s.lastFetchedAt) : 'never'}${s.lastError ? ` · ${s.lastError}` : ''}</span></td>
<td><form class="inline" method="post" action="/admin/news/sources/${s.id}/toggle"><button class="ghost">${s.enabled ? 'Disable' : 'Enable'}</button></form> <form class="inline" method="post" action="/admin/news/sources/${s.id}/delete"><button class="danger">Delete</button></form></td></tr>`)}
</table></div>`;
    return send(reply, layout('/admin/news', 'Newspaper', body, flashOf(req.query)));
  });

  app.post('/admin/news/fetch', async (_req, reply) => {
    jobs.enqueue('news_fetch', {}, { dedupeKey: `news_fetch:manual:${Date.now()}` });
    return back(reply, '/admin/news', 'Feed fetch queued.');
  });

  app.post('/admin/news/generate', async (_req, reply) => {
    const date = istDate();
    if (!jobs.enqueue('newspaper', { date }, { dedupeKey: `newspaper:${date}`, maxAttempts: 4 })) jobs.requeue(`newspaper:${date}`);
    return back(reply, '/admin/news', `Generating the ${date} edition in the background.`);
  });

  app.post('/admin/scout/profile', async (req, reply) => {
    const f = (req.body ?? {}) as Record<string, string>;
    setPrefs(db, { scoutProfile: String(f.profile ?? '').trim().slice(0, 2000) });
    return back(reply, '/admin/news', 'Scout profile saved. It applies from the next run.');
  });

  app.post('/admin/scout/run', async (_req, reply) => {
    const date = istDate();
    if (!jobs.enqueue('scout', { date }, { dedupeKey: `scout:${date}`, maxAttempts: 2 })) jobs.requeue(`scout:${date}`);
    return back(reply, '/admin/news', 'The scout is searching the web in the background.');
  });

  app.post('/admin/news/sections', async (req, reply) => {
    const f = (req.body ?? {}) as Record<string, string>;
    const sections = getPrefs(db)
      .newsSections.map((s) => ({ key: s.key, title: String(f[`title_${s.key}`] ?? s.title).trim().slice(0, 60) || s.title, enabled: f[`on_${s.key}`] === '1', order: int(f[`order_${s.key}`]) || 99 }))
      .sort((a, b) => a.order - b.order)
      .map(({ order: _o, ...s }) => s);
    setPrefs(db, { newsSections: sections });
    return back(reply, '/admin/news', 'Sections saved. They apply from the next edition.');
  });

  app.post('/admin/news/sources', async (req, reply) => {
    const f = (req.body ?? {}) as Record<string, string>;
    const url = String(f.url ?? '').trim();
    if (!/^https?:\/\//i.test(url)) return back(reply, '/admin/news', 'Feed URL must start with http(s)://', true);
    const r = db
      .insert(schema.newsSources)
      .values({ name: String(f.name ?? '').trim().slice(0, 80) || url, url, section: String(f.section ?? 'technology'), weight: Math.min(3, Math.max(0.1, Number(f.weight) || 1)), createdAt: Date.now() })
      .onConflictDoNothing()
      .run();
    return back(reply, '/admin/news', r.changes ? 'Feed added.' : 'That feed already exists.', !r.changes);
  });

  app.post('/admin/news/sources/:id/:what', async (req, reply) => {
    const { id, what } = req.params as { id: string; what: string };
    const s = db.select().from(schema.newsSources).where(eq(schema.newsSources.id, int(id))).get();
    if (!s) return back(reply, '/admin/news', 'No such feed.', true);
    if (what === 'toggle') db.update(schema.newsSources).set({ enabled: !s.enabled }).where(eq(schema.newsSources.id, s.id)).run();
    if (what === 'delete') db.delete(schema.newsSources).where(eq(schema.newsSources.id, s.id)).run();
    return back(reply, '/admin/news', 'Feed updated.');
  });

  app.get('/admin/news/edition/:date/:fmt', async (req, reply) => {
    const { date, fmt } = req.params as { date: string; fmt: string };
    const mode = (['5', '15', 'deep'].includes((req.query as { mode?: string }).mode ?? '') ? (req.query as { mode: string }).mode : 'deep') as Mode;
    const ed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? editionByDate(db, date) : null;
    if (!ed || ed.edition.status !== 'ready') return reply.code(404).send('No such edition');
    const name = `aviato-daily-${date}-${mode}`;
    if (fmt === 'txt') return reply.type('text/plain; charset=utf-8').header('content-disposition', `attachment; filename="${name}.txt"`).send(editionText(ed, mode));
    if (fmt === 'epub') return reply.type('application/epub+zip').header('content-disposition', `attachment; filename="${name}.epub"`).send(Buffer.from(editionEpub(ed, mode)));
    if (fmt === 'azw3') {
      const files = writeEditionFiles(cfg.editionsDir, ed, mode);
      const out = await calibreConvert(files.epub, 'azw3');
      if (!out) return reply.code(501).send('Calibre (ebook-convert) is not installed on Aviato.');
      return reply.type('application/octet-stream').header('content-disposition', `attachment; filename="${path.basename(out)}"`).send(fs.readFileSync(out));
    }
    return reply.code(404).send();
  });

  // ---------------------------------------------------------- flashcards --
  app.get('/admin/cards', async (req, reply) => {
    const q = String((req.query as { q?: string }).q ?? '').slice(0, 100);
    const cards = listCards(db, { limit: 200, offset: 0, q: q || undefined });
    const s = revisionStats(db);
    const body = html`<div class="grid">
<div class="card"><h2>Cards</h2><div class="stat">${s.total}</div><div class="muted">${s.byState.new} new · ${s.byState.learning} learning · ${s.byState.review} review</div></div>
<div class="card"><h2>Recall, last 30 days</h2><div class="stat">${s.retention ?? '—'}%</div><div class="muted">${s.reviews30} reviews · streak ${s.streakDays} days · ${s.dueNext7Days} due within 7 days</div></div>
<div class="card"><h2>Export</h2><p><a class="button" href="/admin/cards/export.txt">Download for Anki</a></p><p class="small muted">In Anki: File → Import, choose the file. Deck "Aviato Reader" is created.</p></div></div>
<div class="card"><h2>New card</h2><form method="post" action="/admin/cards/new" class="grid"><div><label>Question</label><textarea name="question" required maxlength="400"></textarea></div><div><label>Answer</label><textarea name="answer" required maxlength="600"></textarea></div><div><label>&nbsp;</label><button>Add card</button></div></form></div>
<div class="card"><form method="get" class="row"><input type="text" name="q" value="${q}" placeholder="Search cards" style="max-width:320px"><button class="ghost">Search</button></form>
<table><tr><th>Question</th><th>Answer</th><th>Source</th><th>Due</th><th></th></tr>
${cards.map((c) => html`<tr><td>${c.question}</td><td>${truncateWords(c.answer, 25)}</td><td class="small">${c.sourceLabel ?? c.sourceType}${c.isDemo ? ' · demo' : ''}</td><td class="small">${c.suspended ? 'suspended' : shortDateTime(c.due)}</td>
<td><a class="button ghost" href="/admin/preview?url=${encodeURIComponent(`/revise/cards/${c.id}`)}">Edit</a></td></tr>`)}
</table></div>`;
    return send(reply, layout('/admin/cards', 'Flashcards', body, flashOf(req.query)));
  });

  app.post('/admin/cards/new', async (req, reply) => {
    const f = (req.body ?? {}) as Record<string, string>;
    const r = createCard(db, { kind: 'qa', question: String(f.question ?? ''), answer: String(f.answer ?? ''), sourceType: 'manual', sourceLabel: 'Written by you' });
    return back(reply, '/admin/cards', r.ok ? 'Card added.' : r.reason, !r.ok);
  });

  app.get('/admin/cards/export.txt', async (_req, reply) => {
    return reply.type('text/plain; charset=utf-8').header('content-disposition', 'attachment; filename="aviato-flashcards-anki.txt"').send(ankiExport(db));
  });

  // ---------------------------------------------------------------- AI --
  app.get('/admin/ai', async (req, reply) => {
    const check = (req.query as { check?: string }).check === '1';
    const health = check ? await ai.health() : null;
    const usage = ai.usageSince(Date.now() - 7 * DAY_MS);
    const body = html`<div class="card"><h2>Providers</h2>
${ai.providers.size ? html`<table><tr><th>Provider</th><th>Where</th><th>Health</th></tr>${[...ai.providers.values()].map((p) => {
      const h = health?.find((x) => x.name === p.name);
      return html`<tr><td>${p.name}</td><td>${p.isLocal ? 'on Aviato (local)' : 'external'}</td><td>${h ? html`<span class="pill ${h.ok ? 'ok' : 'bad'}">${h.ok ? 'ok' : 'down'}</span> <span class="small muted">${h.detail}</span>` : '—'}</td></tr>`;
    })}</table>` : html`<p>No providers configured: everything runs in labelled demo mode. Set OLLAMA_BASE_URL, OPENAI_COMPAT_BASE_URL or ANTHROPIC_API_KEY in .env.</p>`}
<p><a class="button ghost" href="/admin/ai?check=1">Check providers now</a></p></div>
<div class="card"><h2>Routes</h2><table><tr><th>Task</th><th>Route (env AI_ROUTE_*)</th><th>Status</th></tr>
${ai.routesSummary().map((r) => html`<tr><td>${r.task}</td><td class="mono">${r.spec}</td><td>${r.demo ? html`<span class="pill bad">demo</span> <span class="small">${r.reason}</span>` : html`<span class="pill ok">${r.local ? 'local' : 'external'}</span>`}</td></tr>`)}</table>
<p class="small muted">Book text and notes are sent only to local providers unless AI_ALLOW_EXTERNAL_BOOK_CONTENT=true (currently ${cfg.AI_ALLOW_EXTERNAL_BOOK_CONTENT ? 'true' : 'false'}). Daily budget for external providers: $${cfg.AI_DAILY_BUDGET_USD.toFixed(2)}, spent today $${ai.spentToday().toFixed(4)}.</p></div>
<div class="card"><h2>Usage, last 7 days</h2><table><tr><th>Task</th><th>Provider / model</th><th>Calls</th><th>Failures</th><th>Tokens in/out</th><th>Avg time</th><th>Cost</th></tr>
${usage.map((u) => html`<tr><td>${u.task}</td><td class="mono">${u.provider}:${u.model}</td><td>${u.calls}</td><td>${u.failures}</td><td>${u.inTok ?? 0} / ${u.outTok ?? 0}</td><td>${Math.round((u.avgMs ?? 0) / 100) / 10}s</td><td>$${(u.cost ?? 0).toFixed(4)}</td></tr>`)}</table></div>`;
    return send(reply, layout('/admin/ai', 'AI', body, flashOf(req.query)));
  });

  // ------------------------------------------------------------ devices --
  app.get('/admin/devices', async (req, reply) => {
    const devices = listDevices(db);
    const body = html`<div class="card"><h2>Pair a new device</h2>
<p>Create a PIN, then open <code>http://aviato.local:${cfg.PORT}/pair</code> (or the LAN IP) on the Kindle and enter it. For the KOReader plugin, enter the PIN in the plugin's pairing dialog.</p>
<form method="post" action="/admin/devices/pin"><button>Create pairing PIN</button></form></div>
<div class="card"><h2>Paired devices</h2><table><tr><th>Name</th><th>Kind</th><th>Paired</th><th>Last seen</th><th></th></tr>
${devices.map((d) => html`<tr><td>${d.name}${d.id === req.device?.id ? html` <span class="pill">this device</span>` : ''}</td><td>${d.kind}</td><td>${shortDateTime(d.createdAt)}</td><td>${d.lastSeenAt ? shortDateTime(d.lastSeenAt) : '—'}</td>
<td>${d.id === req.device?.id ? '' : html`<form class="inline" method="post" action="/admin/devices/${d.id}/revoke"><button class="danger">Revoke</button></form>`}</td></tr>`)}</table></div>`;
    return send(reply, layout('/admin/devices', 'Devices', body, flashOf(req.query)));
  });

  app.post('/admin/devices/pin', async (_req, reply) => {
    const pin = createPin(db);
    const body = html`<div class="card"><h2>Pairing PIN</h2><div class="pin">${pin}</div><p class="muted">Valid for 10 minutes, once. Do not share it.</p><p><a class="button ghost" href="/admin/devices">Done</a></p></div>`;
    return reply.header('cache-control', 'no-store').type('text/html').send(layout('/admin/devices', 'Devices', body));
  });

  app.post('/admin/devices/:id/revoke', async (req, reply) => {
    revokeDevice(db, int((req.params as { id: string }).id));
    return back(reply, '/admin/devices', 'Device revoked.');
  });

  // ------------------------------------------------------------- system --
  app.get('/admin/system', async (req, reply) => {
    const jobsList = jobs.recent(25);
    const backups = listBackups(cfg);
    const body = html`<div class="card"><h2>Backups</h2>
<p class="small muted">Automatic daily at ${String(cfg.BACKUP_HOUR_IST).padStart(2, '0')}:00 ${zoneName()}, keeping ${cfg.BACKUP_KEEP}. Stored in <code>${cfg.backupsDir}</code>. Restore with <code>npm run cli -- restore NAME</code> while the server is stopped.</p>
<form method="post" action="/admin/system/backup"><button>Back up now</button></form>
<table><tr><th>Backup</th><th>Database size</th></tr>${backups.map((b) => html`<tr><td class="mono">${b.name}</td><td>${Math.round(b.bytes / 1024)} KB</td></tr>`)}</table></div>
<div class="card"><h2>Export your data</h2><form method="post" action="/admin/system/export"><button class="ghost">Download JSON export</button></form>
<p class="small muted">Progress, bookmarks, highlights, notes, flashcards, reviews and settings.</p></div>
<div class="card"><h2>Background jobs</h2><table><tr><th>#</th><th>Type</th><th>Status</th><th>Run at</th><th>Attempts</th><th>Error</th></tr>
${jobsList.map((j) => html`<tr><td>${j.id}</td><td>${j.type}</td><td>${j.status}</td><td class="small">${shortDateTime(j.runAt)}</td><td>${j.attempts}/${j.maxAttempts}</td><td class="small">${j.lastError ?? ''}</td></tr>`)}</table></div>`;
    return send(reply, layout('/admin/system', 'System', body, flashOf(req.query)));
  });

  app.post('/admin/system/backup', async (_req, reply) => {
    const b = await createBackup(sqlite, cfg, 'manual');
    return back(reply, '/admin/system', `Backup ${b.name} created.`);
  });

  app.post('/admin/system/export', async (_req, reply) => {
    const file = exportData(db, cfg);
    return reply.type('application/json').header('content-disposition', `attachment; filename="${path.basename(file)}"`).send(fs.readFileSync(file));
  });

  // ------------------------------------------------------ Kindle preview --
  app.get('/admin/preview', async (req, reply) => {
    const raw = String((req.query as { url?: string }).url ?? '/');
    const url = raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
    const body = html`<form method="get" class="row card"><input type="text" name="url" value="${url}" style="max-width:420px"><button class="ghost">Open</button>
<span class="small muted">600 × 800, greyscale. Text that runs past the bottom edge means Page fill should be lowered in Settings.</span></form>
<div class="kindle-frame"><iframe src="${url}" title="Kindle preview"></iframe></div>`;
    return send(reply, layout('/admin/preview', 'Kindle preview', body));
  });

  void and;
  void sql;
  void istToUtc;
}

// The Aviato Daily on the Kindle: contents, sections, stories, archive.
import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import { schema, OWNER_ID } from '../../db/client.js';
import { html } from '../../lib/html.js';
import { getPrefs } from '../../lib/prefs.js';
import { istDate, longDate, shortDateTime, shortDate } from '../../lib/time.js';
import { truncateWords } from '../../lib/text.js';
import { editionByDate, latestEdition, MODE_LABEL, readingMinutes, recordArticleOpen, recordFeedback, storiesForMode, type Mode, type Story } from '../../news/pipeline.js';
import type { Ctx } from '../../jobs/tasks.js';
import { btn, btnRow, errorPage, page, pageCount, pageParam, pager, postBtn, topBar } from './layout.js';
import { orderedPicks, pickHtml } from './scout.js';

// The scout's picks show in every mode, including the 5-minute briefing
const showAnalysis = (key: string, mode: Mode) => mode !== '5' || key === 'opportunities';

const MODES: Mode[] = ['5', '15', 'deep'];
const modeOf = (v: unknown, fallback: Mode): Mode => (MODES.includes(v as Mode) ? (v as Mode) : fallback);
const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);

function sourceLine(st: Story) {
  return html`${st.sources.map((s) => html`<div class="src">${s.name}${s.publishedAt ? html` · ${shortDateTime(s.publishedAt)}` : ''}${s.dateVerified ? '' : ' · date unverified'}</div>`)}`;
}

export function registerDaily(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  app.get('/daily', async (_req, reply) => {
    const today = istDate();
    const ed = editionByDate(db, today)?.edition.status === 'ready' ? editionByDate(db, today) : latestEdition(db);
    if (!ed) {
      const body = html`${topBar(null, 'The Aviato Daily')}<div class="masthead">THE AVIATO DAILY</div>
<p style="margin-top:16px">No edition yet. The newspaper is generated overnight on Aviato and is ready by 6:00 AM.</p>${btn('/daily/archive', 'Archive')}`;
      return reply.type('text/html').send(page({ title: 'The Aviato Daily', body }));
    }
    return reply.redirect(`/daily/${ed.edition.editionDate}`, 303);
  });

  // Contents page with mode switcher
  app.get('/daily/:date', async (req, reply) => {
    const { date } = req.params as { date: string };
    const prefs = getPrefs(db);
    const mode = modeOf((req.query as { mode?: string }).mode, prefs.dailyMode);
    const ed = validDate(date) ? editionByDate(db, date) : null;
    if (!ed || ed.edition.status !== 'ready') return reply.code(404).type('text/html').send(errorPage('No edition', 'That edition is not available.', '/daily/archive'));
    const stats = JSON.parse(ed.edition.stats ?? '{}') as { failedSources?: string[] };
    const sections = ed.sections.filter((s) => s.kind === 'analysis' ? showAnalysis(s.key, mode) : storiesForMode(s.data.stories ?? [], mode).length);
    const body = html`${topBar(null, MODE_LABEL[mode])}
<div class="masthead">THE AVIATO DAILY</div>
<div class="dateline" style="padding-top:6px">${longDate(ed.edition.editionDate)} · ${readingMinutes(ed.sections, mode)} min</div>
${btnRow(...MODES.map((m) => (m === mode ? html`<span class="btn primary">${m === 'deep' ? 'Deep' : `${m} min`}</span>` : btn(`/daily/${date}?mode=${m}`, m === 'deep' ? 'Deep' : `${m} min`))))}
${ed.edition.isDemo ? html`<div class="notice">Demo edition: summaries are taken from the feeds; no AI was used.</div>` : ''}
<div class="rows">${sections.map((s) => {
      const n = storiesForMode(s.data.stories ?? [], mode).length;
      return html`<a class="row" href="/daily/${date}/s/${s.key}?mode=${mode}"><span class="title" style="font-size:21px">${s.title}</span><span class="meta">${s.data.picks ? `${s.data.picks.length} picks found on the web by AI` : s.kind === 'analysis' ? 'AI-generated analysis' : `${n} stor${n === 1 ? 'y' : 'ies'}`}</span></a>`;
    })}</div>
${stats.failedSources?.length ? html`<p class="muted">Unavailable sources today: ${stats.failedSources.join(', ')}</p>` : ''}
${btn('/daily/archive', 'Past editions')}`;
    return reply.type('text/html').send(page({ title: 'The Aviato Daily', body }));
  });

  // A section: stories two per page (headline + summary), tap for the full story
  app.get('/daily/:date/s/:key', async (req, reply) => {
    const { date, key } = req.params as { date: string; key: string };
    const q = req.query as { mode?: string; page?: string };
    const mode = modeOf(q.mode, getPrefs(db).dailyMode);
    const ed = validDate(date) ? editionByDate(db, date) : null;
    const sec = ed?.sections.find((s) => s.key === key);
    if (!ed || !sec) return reply.code(404).type('text/html').send(errorPage('Not found', 'No such section.', `/daily/${date}`));
    const idx = ed.sections.indexOf(sec);
    const next = ed.sections.slice(idx + 1).find((s) => (s.kind === 'analysis' ? showAnalysis(s.key, mode) : storiesForMode(s.data.stories ?? [], mode).length));
    const nextBtn = next ? btn(`/daily/${date}/s/${next.key}?mode=${mode}`, `Next: ${truncateWords(next.title, 3)} ›`) : btn(`/daily/${date}?mode=${mode}`, 'Contents');

    if (sec.data.picks) {
      const picks = orderedPicks(sec.data.picks);
      const per = 2;
      const pageNo = pageParam(q.page);
      const pages = pageCount(picks.length, per);
      const body = html`${topBar({ href: `/daily/${date}?mode=${mode}`, label: 'Contents' }, sec.title)}
${pageNo === 1 ? html`<div class="label" style="margin-top:14px">Found on the web by the AI scout — check details before acting</div>` : ''}
${picks.slice((pageNo - 1) * per, pageNo * per).map((p) => html`${pickHtml(p)}<hr>`)}
${pager(`/daily/${date}/s/${key}?mode=${mode}`, pageNo, pages)}
${pageNo >= pages ? nextBtn : ''}`;
      return reply.type('text/html').send(page({ title: sec.title, body }));
    }
    if (sec.kind === 'analysis') {
      const body = html`${topBar({ href: `/daily/${date}?mode=${mode}`, label: 'Contents' }, sec.title)}
<div class="label" style="margin-top:14px">${sec.data.aiGenerated ? 'AI-generated analysis — not reporting' : sec.data.demo ? 'Demo — not AI-generated' : 'Not available'}</div>
<h2 style="margin:8px 0">${sec.title}</h2><div class="answer"><p>${sec.data.text ?? ''}</p></div>
${sec.data.basedOn?.length ? html`<p class="refs">Inspired by: ${sec.data.basedOn.map((b) => b.headline).join(' · ')}</p>` : ''}
${nextBtn}`;
      return reply.type('text/html').send(page({ title: sec.title, body }));
    }
    const stories = storiesForMode(sec.data.stories ?? [], mode);
    const per = mode === '5' ? 3 : 2;
    const pageNo = pageParam(q.page);
    const pages = pageCount(stories.length, per);
    const slice = stories.slice((pageNo - 1) * per, pageNo * per);
    const body = html`${topBar({ href: `/daily/${date}?mode=${mode}`, label: 'Contents' }, sec.title)}
${slice.map((st, i) => {
      const n = (pageNo - 1) * per + i;
      return html`<div class="story"><a href="/daily/${date}/s/${key}/${n}?mode=${mode}" style="text-decoration:none"><h2>${st.headline}</h2></a>
<p>${mode === '5' ? truncateWords(st.summary, 35) : st.summary}</p>
${mode !== '5' && st.whyItMatters ? html`<p><span class="label">Why it matters · AI analysis</span><br>${st.whyItMatters}</p>` : ''}
<div class="src">${st.sources[0]?.name ?? ''}${st.aiSummary ? ' · AI summary' : ' · from the feed'}</div></div><hr>`;
    })}
${pager(`/daily/${date}/s/${key}?mode=${mode}`, pageNo, pages)}
${pageNo >= pages ? nextBtn : ''}`;
    return reply.type('text/html').send(page({ title: sec.title, body }));
  });

  // Full story: summary, analysis, sourced feed text, sources, feedback
  app.get('/daily/:date/s/:key/:n', async (req, reply) => {
    const { date, key, n } = req.params as { date: string; key: string; n: string };
    const mode = modeOf((req.query as { mode?: string }).mode, getPrefs(db).dailyMode);
    const ed = validDate(date) ? editionByDate(db, date) : null;
    const sec = ed?.sections.find((s) => s.key === key);
    const st = sec ? storiesForMode(sec.data.stories ?? [], mode)[parseInt(n, 10)] : undefined;
    if (!st || !sec) return reply.code(404).type('text/html').send(errorPage('Not found', 'No such story.', `/daily/${date}`));
    recordArticleOpen(db, st.articleIds, st.section);
    const base = `/daily/${date}/s/${key}/${n}`;
    const body = html`${topBar({ href: `/daily/${date}/s/${key}?mode=${mode}`, label: sec.title }, '')}
<div class="story"><h2>${st.headline}</h2>
<div class="label">${st.aiSummary ? 'Summary by AI from the sources below' : 'From the source feed'}</div>
<p>${st.summary}</p>
${st.whyItMatters ? html`<p><span class="label">Why it matters · AI analysis</span><br>${st.whyItMatters}</p>` : ''}
${st.context ? html`<p><span class="label">Context · AI analysis</span><br>${st.context}</p>` : ''}
${mode === 'deep' && st.feedText ? html`<div class="label">Source text</div><p class="muted">${st.feedText}</p>` : ''}
<div class="byline">Sources</div>${sourceLine(st)}
<p class="refs">${st.sources.map((s) => html`${s.url}<br>`)}</p></div>
${btnRow(postBtn(`${base}/feedback`, 'More like this', { dir: '1', mode }), postBtn(`${base}/feedback`, 'Less like this', { dir: '-1', mode }))}
${postBtn(`${base}/note`, 'Save to notes', { mode })}
${btn(`/daily/${date}/s/${key}?mode=${mode}`, `‹ ${sec.title}`)}`;
    return reply.type('text/html').send(page({ title: st.headline, body }));
  });

  app.post('/daily/:date/s/:key/:n/:what', async (req, reply) => {
    const { date, key, n, what } = req.params as { date: string; key: string; n: string; what: string };
    const f = (req.body ?? {}) as Record<string, string>;
    const mode = modeOf(f.mode, getPrefs(db).dailyMode);
    const ed = validDate(date) ? editionByDate(db, date) : null;
    const sec = ed?.sections.find((s) => s.key === key);
    const st = sec ? storiesForMode(sec.data.stories ?? [], mode)[parseInt(n, 10)] : undefined;
    if (!st) return reply.code(404).send();
    let msg = '';
    if (what === 'feedback') {
      recordFeedback(db, st.articleIds, st.section, f.dir === '-1' ? -1 : 1);
      msg = f.dir === '-1' ? 'You will see fewer stories like this.' : 'You will see more stories like this.';
    } else if (what === 'note') {
      db.insert(schema.notes)
        .values({ userId: OWNER_ID, articleId: st.articleIds[0], title: st.headline.slice(0, 200), body: `${st.summary}\n\n${st.sources.map((s) => `${s.name}: ${s.url}`).join('\n')}`, source: 'article', createdAt: Date.now(), updatedAt: Date.now() })
        .run();
      msg = 'Saved to notes.';
    } else return reply.code(404).send();
    const body = html`${topBar({ href: `/daily/${date}/s/${key}/${n}?mode=${mode}`, label: 'Story' })}<h1 style="margin-top:18px">${msg}</h1>${btn(`/daily/${date}/s/${key}?mode=${mode}`, `‹ ${sec!.title}`)}`;
    return reply.type('text/html').send(page({ title: 'Saved', body }));
  });

  app.get('/daily/archive', async (req, reply) => {
    const pageNo = pageParam((req.query as { page?: string }).page);
    const per = 7;
    const all = db.select().from(schema.newspaperEditions).where(eq(schema.newspaperEditions.status, 'ready')).orderBy(desc(schema.newspaperEditions.editionDate)).all();
    const body = html`${topBar({ href: '/daily', label: 'Today' }, 'Archive')}
<div class="rows">${all.slice((pageNo - 1) * per, pageNo * per).map((e) => html`<a class="row" href="/daily/${e.editionDate}"><span class="title" style="font-size:20px">${longDate(e.editionDate)}</span>${e.isDemo ? html`<span class="meta">demo edition</span>` : ''}</a>`)}</div>
${all.length ? '' : html`<p>No editions yet.</p>`}
${pager('/daily/archive', pageNo, pageCount(all.length, per))}`;
    return reply.type('text/html').send(page({ title: 'Archive', body }));
  });

  void shortDate;
}

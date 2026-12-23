// Opportunity scout on the Kindle: today's picks, three per page, with "Save to notes".
import type { FastifyInstance } from 'fastify';
import { schema, OWNER_ID } from '../../db/client.js';
import { html } from '../../lib/html.js';
import { longDate, shortDateTime } from '../../lib/time.js';
import { KIND_LABEL, KINDS, latestScout, scoutStatus, type Pick } from '../../agent/opportunities.js';
import type { Ctx } from '../../jobs/tasks.js';
import { btn, errorPage, page, pageCount, pageParam, pager, postBtn, topBar } from './layout.js';

// Picks in display order: grouped by kind, the agent's ranking kept inside each group
export function orderedPicks(picks: Pick[]) {
  return KINDS.flatMap((k) => picks.filter((p) => p.kind === k));
}

// One pick, shared by /scout and the Daily's "Opportunities for you" section
export function pickHtml(p: Pick) {
  return html`<div class="story"><div class="label">${KIND_LABEL[p.kind]}</div>
<h2>${p.title}</h2>
<p>${p.summary}</p>
${p.why ? html`<p><span class="label">Why you</span><br>${p.why}</p>` : ''}
${p.action ? html`<p><span class="label">Next step</span><br>${p.action}</p>` : ''}
<div class="src">${p.source || 'Web'}${p.deadline ? html` · deadline ${p.deadline}` : ''}</div>
<p class="refs">${p.url}</p></div>`;
}

export function registerScout(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  app.get('/scout', async (req, reply) => {
    const scout = latestScout(db, 2);
    const status = scoutStatus(db);
    if (!scout?.picks.length) {
      const why =
        status?.status === 'pending'
          ? 'The scout is searching the web right now. Check again in a few minutes.'
          : status?.status === 'failed'
            ? 'The last search did not finish. It runs again tomorrow at 4:00 AM.'
            : 'The scout searches the web every morning at 4:00 AM.';
      const body = html`${topBar({ href: '/', label: 'Home' }, 'Opportunities')}<h1 style="margin-top:18px">No picks yet</h1><p>${why}</p>${btn('/', 'Home')}`;
      return reply.type('text/html').send(page({ title: 'Opportunities', body }));
    }
    const all = orderedPicks(scout.picks);
    const per = 3;
    const pageNo = pageParam((req.query as { page?: string }).page);
    const pages = pageCount(all.length, per);
    const slice = all.slice((pageNo - 1) * per, pageNo * per);
    const body = html`${topBar({ href: '/', label: 'Home' }, 'Opportunities')}
${pageNo === 1 ? html`<div class="dateline" style="padding-top:6px">${longDate(scout.date)} · ${all.length} picks found on the web by AI${scout.readyAt ? html` · ${shortDateTime(scout.readyAt)}` : ''}</div>` : ''}
${slice.map((p, i) => html`${pickHtml(p)}${postBtn(`/scout/${scout.date}/${(pageNo - 1) * per + i}/note`, 'Save to notes', {})}<hr>`)}
${pager('/scout', pageNo, pages)}`;
    return reply.type('text/html').send(page({ title: 'Opportunities', body }));
  });

  app.post('/scout/:date/:n/note', async (req, reply) => {
    const { date, n } = req.params as { date: string; n: string };
    const scout = latestScout(db, 7);
    const p = scout && scout.date === date ? orderedPicks(scout.picks)[parseInt(n, 10)] : undefined;
    if (!p) return reply.code(404).type('text/html').send(errorPage('Not found', 'That pick is no longer available.', '/scout'));
    const text = [p.summary, p.why && `Why: ${p.why}`, p.action && `Next step: ${p.action}`, p.deadline && `Deadline: ${p.deadline}`, `${p.source || 'Web'}: ${p.url}`].filter(Boolean).join('\n\n');
    db.insert(schema.notes)
      .values({ userId: OWNER_ID, title: p.title.slice(0, 200), body: text, source: 'scout', createdAt: Date.now(), updatedAt: Date.now() })
      .run();
    const body = html`${topBar({ href: '/scout', label: 'Opportunities' })}<h1 style="margin-top:18px">Saved to notes.</h1>${btn('/scout', '‹ Opportunities')}`;
    return reply.type('text/html').send(page({ title: 'Saved', body }));
  });
}

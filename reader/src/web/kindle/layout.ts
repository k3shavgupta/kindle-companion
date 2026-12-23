// Shared building blocks for the Kindle pages. Everything is server-rendered
// HTML that works with JavaScript disabled.
import { html, paragraphs, raw, type SafeHtml } from '../../lib/html.js';
import { hasDevanagari } from '../../lib/text.js';
import type { Prefs } from '../../lib/prefs.js';

export function page(opts: { title: string; body: SafeHtml; bodyClass?: string; refreshSeconds?: number }): string {
  return html`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${opts.refreshSeconds ? raw(`<meta http-equiv="refresh" content="${opts.refreshSeconds}">`) : ''}
<title>${opts.title}</title>
<link rel="stylesheet" href="/static/kindle.css">
</head><body class="${opts.bodyClass ?? ''}"><div class="wrap">${opts.body}</div></body></html>`.value;
}

// Top bar: left link, centre text, right link (defaults to Home).
export function topBar(left: { href: string; label: string } | null, centre: string | SafeHtml = '', right: { href: string; label: string } | null = { href: '/', label: 'Home' }) {
  return html`<div class="top"><table class="bar"><tr>
<td>${left ? html`<a href="${left.href}">‹ ${left.label}</a>` : ''}</td>
<td class="c">${centre}</td>
<td class="r">${right ? html`<a href="${right.href}">${right.label}</a>` : ''}</td>
</tr></table></div>`;
}

export const btn = (href: string, label: string, cls = '') => html`<a class="btn ${cls}" href="${href}">${label}</a>`;

// A POST button (state-changing actions are never plain links).
export function postBtn(action: string, label: string, fields: Record<string, string | number | undefined> = {}, cls = '') {
  return html`<form method="post" action="${action}">${Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => html`<input type="hidden" name="${k}" value="${String(v)}">`)}<button class="btn ${cls}" type="submit">${label}</button></form>`;
}

// Two (or more) buttons side by side using a table.
export function btnRow(...cells: (SafeHtml | '')[]) {
  const shown = cells.filter(Boolean);
  return html`<table class="bar"><tr>${shown.map((c) => html`<td>${c}</td>`)}</tr></table>`;
}

export function pager(base: string, pageNo: number, totalPages: number, param = 'page') {
  if (totalPages <= 1) return html``;
  const sep = base.includes('?') ? '&' : '?';
  const prev = pageNo > 1 ? btn(`${base}${sep}${param}=${pageNo - 1}`, '‹ Previous') : html`<span class="btn">&nbsp;</span>`;
  const next = pageNo < totalPages ? btn(`${base}${sep}${param}=${pageNo + 1}`, 'Next ›') : html`<span class="btn">&nbsp;</span>`;
  return html`${btnRow(prev, next)}<div class="pageinfo">Page ${pageNo} of ${totalPages}</div>`;
}

export function demoNotice(isDemo: boolean, reason?: string | null) {
  if (!isDemo) return html``;
  return html`<div class="notice">DEMO RESPONSE — no AI model was used.${reason ? html` ${reason}` : ''}</div>`;
}

// AI text, optionally as a server-rendered image when Hindi is selected and the
// firmware cannot draw Devanagari.
export function aiText(text: string, prefs: Prefs, imageUrl?: string) {
  if (imageUrl && prefs.hindiMode === 'image' && hasDevanagari(text)) {
    return html`<img class="hindi" src="${imageUrl}" alt="${text.slice(0, 400)}">`;
  }
  return paragraphs(text);
}

export function readerClasses(prefs: Prefs) {
  return `fs-${prefs.fontSize} lh-${prefs.lineSpacing}`;
}

export const pageCount = (total: number, per: number) => Math.max(1, Math.ceil(total / per));
export const pageParam = (v: unknown) => Math.max(1, Math.min(10_000, parseInt(String(v ?? '1'), 10) || 1));

export function errorPage(title: string, message: string, back = '/') {
  return page({ title, body: html`${topBar({ href: back, label: 'Back' })}<h1 style="margin-top:16px">${title}</h1><p>${message}</p>${btn(back, 'Go back')}` });
}

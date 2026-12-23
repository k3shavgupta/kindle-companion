// Kindle pages through the real HTTP stack: pairing, reading, Ask AI, revision,
// admin upload and the KOReader JSON API. Also checks Kindle-safety rules.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPin } from '../src/auth/auth.js';
import { chaptersOf } from '../src/library/reading.js';
import { FIXTURES, importFixture, makeApp, mockProvider, pairBrowser } from './helpers.js';

const provider = mockProvider((req) => (req.json ? '{"words":[{"word":"escapement","meaning":"the part of a clock that releases the gears step by step"}]}' : 'A simple explanation of this passage.'));

describe('web app', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  let cookie: string;
  let bookId: number;
  const get = (url: string, extra: Record<string, string> = {}) => built.app.inject({ method: 'GET', url, headers: { cookie, ...extra } });
  const post = (url: string, payload: Record<string, string>, extra: Record<string, string> = {}) =>
    built.app.inject({ method: 'POST', url, payload, headers: { cookie, ...extra } });

  beforeAll(async () => {
    built = await makeApp({ provider });
    bookId = (await importFixture(built, 'the-salt-clockmaker.txt')).bookId;
    cookie = await pairBrowser(built);
  });
  afterAll(async () => built.cleanup());

  it('requires pairing; wrong PINs fail', async () => {
    const anon = await built.app.inject({ method: 'GET', url: '/library' });
    expect(anon.statusCode).toBe(302);
    expect(anon.headers.location).toBe('/pair');
    const bad = await built.app.inject({ method: 'POST', url: '/pair', payload: { pin: '000000', name: 'x' } });
    expect(bad.headers.location).toBe('/pair?e=1');
    expect((await built.app.inject({ method: 'GET', url: '/static/kindle.css' })).statusCode).toBe(200);
    expect((await built.app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(401);
  });

  it('one-time pairing link works once', async () => {
    const pin = createPin(built.ctx.db);
    const ok = await built.app.inject({ method: 'GET', url: `/pair/go?pin=${pin}` });
    expect(ok.headers.location).toBe('/');
    expect(String(ok.headers['set-cookie'])).toContain('aviato_session=');
    const again = await built.app.inject({ method: 'GET', url: `/pair/go?pin=${pin}` });
    expect(again.headers.location).toBe('/pair?e=1');
    const pin2 = createPin(built.ctx.db);
    expect((await built.app.inject({ method: 'GET', url: `/pair/go/${pin2}` })).headers.location).toBe('/');
  });

  it('every main Kindle page renders without scripts and with security headers', async () => {
    const pages = ['/', '/library', `/book/${bookId}`, `/book/${bookId}/toc`, `/read/${bookId}`, `/read/${bookId}/p/0`, `/book/${bookId}/ask`, `/book/${bookId}/memory`, '/daily', '/revise', '/notes', '/settings', '/stats', `/book/${bookId}/search?q=clock`, `/book/${bookId}/marks`];
    for (const url of pages) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toMatch(/<script/i);
      expect(res.headers['content-security-policy']).toContain("script-src 'none'");
    }
  });

  it('Kindle CSS avoids grid, flexbox, transitions and colour', () => {
    const css = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'kindle.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/display\s*:\s*(grid|flex)/);
    expect(css).not.toMatch(/transition|animation|@import|url\(http/);
    for (const m of css.match(/#[0-9a-f]{3,6}\b/gi) ?? []) {
      const h = m.length === 4 ? m.slice(1).split('').map((c) => c + c).join('') : m.slice(1);
      expect(h.slice(0, 2) === h.slice(2, 4) && h.slice(2, 4) === h.slice(4, 6), `${m} is not grey`).toBe(true);
    }
  });

  it('reading paginates with Previous/Next and saves progress', async () => {
    const first = await get(`/read/${bookId}`);
    const next = first.body.match(/href="(\/read\/\d+\?at=\d+)">Next/)?.[1];
    expect(next).toBeTruthy();
    const second = await get(next!);
    expect(second.body).toContain('Previous');
    const home = await get('/');
    expect(home.body).toContain('Continue reading');
    expect(home.body).toContain('The Salt Clockmaker');
  });

  it('Ask AI on a passage: answer, back to book, cached on repeat', async () => {
    const actions = await get(`/read/${bookId}/p/1`);
    expect(actions.body).toContain('Explain simply');
    expect(actions.body).toContain('Back to book');
    const res = await post(`/read/${bookId}/p/1/ask`, { action: 'explain_simple' });
    const page = res.statusCode === 303 ? await get(res.headers.location as string) : res;
    expect(page.body).toContain('A simple explanation of this passage.');
    const calls = provider.calls.length;
    await post(`/read/${bookId}/p/1/ask`, { action: 'explain_simple' });
    expect(provider.calls.length).toBe(calls);
    const define = await post(`/read/${bookId}/p/1/ask`, { action: 'define' });
    const dpage = define.statusCode === 303 ? await get(define.headers.location as string) : define;
    expect(dpage.body).toContain('escapement');
  });

  it('blocks cross-site form posts', async () => {
    const res = await post('/notes/new', { title: 'x', body: 'y' }, { origin: 'http://evil.test' });
    expect(res.statusCode).toBe(403);
  });

  it('marking chapters read unlocks book questions', async () => {
    const ch = chaptersOf(built.ctx.db, bookId);
    const res = await post(`/book/${bookId}/mark-read`, { ordinal: String(ch[0].endOrdinal) });
    expect([200, 303]).toContain(res.statusCode);
  });

  it('admin: overview, upload with permission checkbox, preview', async () => {
    expect((await get('/admin')).statusCode).toBe(200);
    expect((await get('/admin/ai')).body).toContain('mock');
    const boundary = '----aviatotest';
    const file = fs.readFileSync(path.join(FIXTURES, 'books', 'pocket-economics.md'));
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="permission"\r\n\r\nyes\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="pocket-economics.md"\r\nContent-Type: text/markdown\r\n\r\n`),
      file,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await built.app.inject({ method: 'POST', url: '/admin/library/upload', payload: body, headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
    expect(up.statusCode).toBe(303);
    expect(decodeURIComponent(String(up.headers.location))).toContain('Pocket Economics');
    expect((await get('/admin/preview?url=/library')).statusCode).toBe(200);
  });

  it('KOReader API: pair with PIN, ask with Bearer token, save card, revision', async () => {
    const pin = createPin(built.ctx.db);
    const pair = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { pin, name: 'KOReader' } });
    const { token } = pair.json() as { token: string };
    expect(token.length).toBeGreaterThan(30);
    const auth = { authorization: `Bearer ${token}` };
    const ask = await built.app.inject({ method: 'POST', url: '/api/ask', headers: auth, payload: { title: 'Some Book', text: 'The escapement released the gears one tooth at a time.', action: 'explain_simple' } });
    expect(ask.statusCode).toBe(200);
    expect(ask.json().answer).toContain('simple explanation');
    const card = await built.app.inject({ method: 'POST', url: '/api/cards', headers: auth, payload: { question: 'What does an escapement do in a clock?', answer: 'Releases the gears step by step' } });
    expect(card.statusCode).toBe(200);
    const due = await built.app.inject({ method: 'GET', url: '/api/revision/due', headers: auth });
    expect(due.json().cards.length).toBeGreaterThan(0);
    const bad = await built.app.inject({ method: 'POST', url: '/api/ask', headers: auth, payload: { title: 'x', text: 'y', action: 'hack' } });
    expect(bad.statusCode).toBe(400);
  });
});

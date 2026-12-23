// RSS 2.0 / Atom / RDF fetching and parsing.
// Feed content is untrusted: it is reduced to plain text, length-capped and
// later only ever rendered escaped. Instructions inside articles have no
// effect because the model only returns text that we validate.
import { XMLParser } from 'fast-xml-parser';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { htmlToText } from '../library/htmlText.js';
import { normalizeSpace, sha256 } from '../lib/text.js';

export interface FeedItem {
  title: string;
  url: string;
  urlHash: string;
  summary: string;
  author?: string;
  publishedAt: number | null;
}

const MAX_FEED_BYTES = 5 * 1024 * 1024;
const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, textNodeName: '#text', processEntities: true, htmlEntities: true });
const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const str = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return str(v[0]);
  if (typeof v === 'object') return str((v as Record<string, unknown>)['#text']);
  return '';
};

// Strip tracking parameters and fragments so the same story from different links matches.
export function canonicalUrl(u: string): string {
  try {
    const url = new URL(u.trim());
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    for (const k of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref$|ref_|cmpid|ito|mc_|s_cid|from$|rss$|cid$)/i.test(k)) url.searchParams.delete(k);
    }
    url.pathname = url.pathname.replace(/\/amp\/?$/, '/').replace(/\/$/, '');
    url.protocol = 'https:';
    return url.toString();
  } catch {
    return u.trim();
  }
}

function parseDate(s: string): number | null {
  if (!s) return null;
  const t = Date.parse(s.trim());
  return Number.isFinite(t) ? t : null;
}

const clean = (s: string, max: number) => normalizeSpace(htmlToText(s)).replace(/\n+/g, ' ').slice(0, max);

export function parseFeed(body: string): FeedItem[] {
  const doc = xml.parse(body);
  const items: FeedItem[] = [];
  const push = (title: string, link: string, desc: string, date: string, author?: string) => {
    const url = link.trim();
    if (!title.trim() || !/^https?:\/\//i.test(url)) return;
    items.push({
      title: clean(title, 300),
      url,
      urlHash: sha256(canonicalUrl(url)).slice(0, 40),
      summary: clean(desc, 4000),
      author: author ? clean(author, 120) : undefined,
      publishedAt: parseDate(date),
    });
  };
  // RSS 2.0
  for (const it of arr(doc?.rss?.channel?.item)) {
    push(str(it.title), str(it.link) || str(it.guid), str(it.encoded) || str(it.description), str(it.pubDate) || str(it.date), str(it.creator) || str(it.author));
  }
  // Atom
  for (const e of arr(doc?.feed?.entry)) {
    const links = arr(e.link);
    const alt = links.find((l: any) => !l?.['@_rel'] || l['@_rel'] === 'alternate') ?? links[0];
    push(str(e.title), (alt as any)?.['@_href'] ?? str(alt), str(e.content) || str(e.summary), str(e.published) || str(e.updated), str(e.author?.name));
  }
  // RSS 1.0 / RDF
  for (const it of arr(doc?.RDF?.item)) push(str(it.title), str(it.link), str(it.description), str(it.date));
  return items;
}

export interface FetchResult {
  status: 'ok' | 'not_modified' | 'error';
  items: FeedItem[];
  etag?: string;
  lastModified?: string;
  error?: string;
}

export async function fetchFeed(url: string, opts: { etag?: string | null; lastModified?: string | null; allowFile?: boolean } = {}): Promise<FetchResult> {
  try {
    if (url.startsWith('file:')) {
      // Fixture feeds for tests and offline demos only.
      if (!opts.allowFile) return { status: 'error', items: [], error: 'file: feeds are disabled' };
      return { status: 'ok', items: parseFeed(fs.readFileSync(fileURLToPath(url), 'utf8')) };
    }
    if (!/^https?:\/\//i.test(url)) return { status: 'error', items: [], error: 'Only http(s) feeds are allowed' };
    const headers: Record<string, string> = { 'user-agent': 'AviatoReader/0.1 (personal RSS reader)', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5' };
    if (opts.etag) headers['if-none-match'] = opts.etag;
    if (opts.lastModified) headers['if-modified-since'] = opts.lastModified;
    const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    if (res.status === 304) return { status: 'not_modified', items: [] };
    if (!res.ok) return { status: 'error', items: [], error: `HTTP ${res.status}` };
    // Read with a hard size cap
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_FEED_BYTES) {
          await reader.cancel();
          return { status: 'error', items: [], error: 'Feed too large' };
        }
        chunks.push(value);
      }
    }
    const body = Buffer.concat(chunks).toString('utf8');
    return { status: 'ok', items: parseFeed(body), etag: res.headers.get('etag') ?? undefined, lastModified: res.headers.get('last-modified') ?? undefined };
  } catch (e) {
    return { status: 'error', items: [], error: (e as Error).message.slice(0, 200) };
  }
}

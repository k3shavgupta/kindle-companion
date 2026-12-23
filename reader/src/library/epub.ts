// EPUB 2/3 parser: container.xml -> OPF (metadata, manifest, spine) -> TOC
// (nav.xhtml or toc.ncx) -> text blocks per spine document.
// Safety: zip entry count and declared sizes are capped before inflating,
// nothing is written to disk except an optional cover image.
import { unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import path from 'node:path/posix';
import { htmlToBlocks } from './htmlText.js';
import { BookParseError, type ParsedBook, type ParsedChapter } from './types.js';

const MAX_ENTRIES = 5000;
const MAX_TOTAL_UNCOMPRESSED = 400 * 1024 * 1024;
const MAX_ENTRY = 60 * 1024 * 1024; // any single text entry (HTML, XML, CSS)
// Pictures, audio and fonts are not needed to read the text: large ones are
// skipped instead of failing the book; small ones are kept (covers).
const MAX_MEDIA_ENTRY = 8 * 1024 * 1024;
const MAX_MEDIA_TOTAL = 80 * 1024 * 1024;
const TEXTLIKE = /\.(x?html?|xml|opf|ncx|css|txt|smil)$|(^|\/)mimetype$/i;

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  textNodeName: '#text',
  processEntities: true,
  htmlEntities: true,
});

const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

// fast-xml-parser gives either a string or {#text, @_attr}; get the text either way.
function textOf(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v).trim();
  if (Array.isArray(v)) return textOf(v[0]);
  if (typeof v === 'object' && '#text' in (v as Record<string, unknown>)) return textOf((v as Record<string, unknown>)['#text']);
  return '';
}

export function safeUnzip(buf: Uint8Array): Record<string, Uint8Array> {
  let count = 0;
  let total = 0;
  let media = 0;
  try {
    return unzipSync(buf, {
      filter(file) {
        count++;
        if (count > MAX_ENTRIES) throw new BookParseError('Archive has too many files.');
        if (!TEXTLIKE.test(file.name)) {
          if (file.originalSize > MAX_MEDIA_ENTRY || media + file.originalSize > MAX_MEDIA_TOTAL) return false;
          media += file.originalSize;
        } else if (file.originalSize > MAX_ENTRY) {
          throw new BookParseError('Archive expands to an unsafe size.');
        }
        total += file.originalSize;
        if (total > MAX_TOTAL_UNCOMPRESSED) throw new BookParseError('Archive expands to an unsafe size.');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof BookParseError) throw e;
    throw new BookParseError('This file is not a readable EPUB (zip) archive.');
  }
}

const decode = (b: Uint8Array | undefined) => (b ? new TextDecoder('utf-8').decode(b) : '');

export function parseEpub(buf: Uint8Array): ParsedBook {
  const files = safeUnzip(buf);
  // Zip paths are case-sensitive but sloppy EPUBs differ in case; index both.
  const lower = new Map<string, string>();
  for (const k of Object.keys(files)) lower.set(k.toLowerCase(), k);
  const get = (p: string) => files[p] ?? files[lower.get(p.toLowerCase()) ?? ''];

  // Encrypted (DRM) content: we never attempt to bypass protection.
  // Font obfuscation also uses encryption.xml, so only non-font targets count.
  const enc = decode(get('META-INF/encryption.xml'));
  const encrypted = [...enc.matchAll(/CipherReference[^>]*URI="([^"]+)"/gi)].map((m) => m[1]);
  if (get('META-INF/rights.xml') || get('META-INF/sinf.xml') || encrypted.some((u) => !/\.(ttf|otf|woff2?)$/i.test(u))) {
    throw new BookParseError('This EPUB is DRM-protected. Only DRM-free books can be imported.');
  }

  const container = xml.parse(decode(get('META-INF/container.xml')));
  const rootPath = arr(container?.container?.rootfiles?.rootfile)[0]?.['@_full-path'];
  if (!rootPath) throw new BookParseError('EPUB is missing META-INF/container.xml.');
  const opfDir = path.dirname(rootPath) === '.' ? '' : path.dirname(rootPath);
  const opf = xml.parse(decode(get(rootPath)))?.package;
  if (!opf) throw new BookParseError('EPUB package document could not be read.');

  const md = opf.metadata ?? {};
  const title = textOf(arr(md.title)[0]) || 'Untitled';
  const author = arr(md.creator).map(textOf).filter(Boolean).join(', ');
  const language = (textOf(arr(md.language)[0]) || 'en').slice(0, 12);
  const publisher = textOf(arr(md.publisher)[0]) || undefined;
  const description = textOf(arr(md.description)[0]).replace(/<[^>]+>/g, ' ').slice(0, 2000) || undefined;

  const resolve = (href: string) => path.normalize(path.join(opfDir, decodeURIComponent(href.split('#')[0])));
  const manifest = new Map<string, { href: string; type: string; props: string }>();
  for (const item of arr(opf.manifest?.item)) {
    manifest.set(item['@_id'], { href: resolve(item['@_href'] ?? ''), type: item['@_media-type'] ?? '', props: item['@_properties'] ?? '' });
  }

  // ---- table of contents: map document path -> first title pointing at it
  const tocTitles = new Map<string, string>();
  const addToc = (href: string, label: string, base: string) => {
    if (!href || !label) return;
    const p = path.normalize(path.join(base, decodeURIComponent(href.split('#')[0])));
    if (!tocTitles.has(p)) tocTitles.set(p, label.replace(/\s+/g, ' ').trim());
  };
  const navItem = [...manifest.values()].find((m) => m.props.split(/\s+/).includes('nav'));
  if (navItem && get(navItem.href)) {
    // EPUB 3 nav document: walk <nav epub:type="toc"> anchors in order
    const navHtml = decode(get(navItem.href));
    const tocPart = navHtml.match(/<nav[^>]*toc[^>]*>([\s\S]*?)<\/nav>/i)?.[1] ?? navHtml;
    const re = /<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(tocPart))) addToc(m[1], m[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'), path.dirname(navItem.href));
  }
  const ncxId = opf.spine?.['@_toc'];
  const ncxItem = (ncxId && manifest.get(ncxId)) || [...manifest.values()].find((m) => m.type === 'application/x-dtbncx+xml');
  if (!tocTitles.size && ncxItem && get(ncxItem.href)) {
    const ncx = xml.parse(decode(get(ncxItem.href)));
    const walk = (points: unknown) => {
      for (const np of arr(points as Record<string, unknown>[])) {
        addToc((np as any)?.content?.['@_src'] ?? '', textOf((np as any)?.navLabel?.text), path.dirname(ncxItem.href));
        walk((np as any)?.navPoint);
      }
    };
    walk(ncx?.ncx?.navMap?.navPoint);
  }

  // ---- spine documents -> chapters
  const chapters: ParsedChapter[] = [];
  let sectionNo = 0;
  for (const ref of arr(opf.spine?.itemref)) {
    const item = manifest.get(ref['@_idref']);
    if (!item || !/x?html|xml/.test(item.type) || item.props.includes('nav')) continue;
    const raw = get(item.href);
    if (!raw) continue;
    const blocks = htmlToBlocks(decode(raw));
    if (!blocks.length) continue;
    const tocTitle = tocTitles.get(item.href);
    const firstHeading = blocks.find((b) => b.kind === 'h')?.text;
    if (tocTitle || !chapters.length || !tocTitles.size) {
      // New chapter when the TOC points here (or there is no TOC at all)
      sectionNo++;
      chapters.push({ title: (tocTitle || firstHeading || `Section ${sectionNo}`).slice(0, 200), blocks });
    } else {
      // Untitled continuation file (e.g. a chapter split over two files)
      chapters[chapters.length - 1].blocks.push(...blocks);
    }
  }
  if (!chapters.length) throw new BookParseError('No readable text was found in this EPUB.');

  // ---- cover image
  let cover: ParsedBook['cover'];
  const coverMetaId = arr(md.meta).find((m: any) => m?.['@_name'] === 'cover')?.['@_content'];
  const coverItem =
    [...manifest.values()].find((m) => m.props.split(/\s+/).includes('cover-image')) ?? (coverMetaId ? manifest.get(coverMetaId) : undefined);
  if (coverItem && /image\/(jpe?g|png|gif)/.test(coverItem.type)) {
    const data = get(coverItem.href);
    if (data && data.length < 5 * 1024 * 1024) cover = { data, ext: coverItem.type.includes('png') ? 'png' : coverItem.type.includes('gif') ? 'gif' : 'jpg' };
  }

  return { title, author, language, publisher, description, chapters, cover };
}

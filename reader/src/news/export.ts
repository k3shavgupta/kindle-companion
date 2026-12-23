// Newspaper exports: plain text, EPUB 3 (with an EPUB 2 NCX for older
// readers such as KOReader on old firmware) and optional Calibre conversion.
import { zipSync, strToU8 } from 'fflate';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { esc } from '../lib/html.js';
import { longDate, shortDateTime } from '../lib/time.js';
import { storiesForMode, MODE_LABEL, type Mode, type editionByDate } from './pipeline.js';

type Edition = NonNullable<ReturnType<typeof editionByDate>>;
const run = promisify(execFile);

export function editionText(ed: Edition, mode: Mode = 'deep'): string {
  const out: string[] = [`THE AVIATO DAILY`, longDate(ed.edition.editionDate), MODE_LABEL[mode], ''];
  if (ed.edition.isDemo) out.push('Demo edition: summaries are copied from the feeds, no AI was used.', '');
  for (const s of ed.sections) {
    const stories = storiesForMode(s.data.stories ?? [], mode);
    if (s.kind === 'sourced' && !stories.length) continue;
    out.push('='.repeat(40), s.title.toUpperCase(), '='.repeat(40), '');
    if (s.data.picks) {
      out.push('[Found on the web by the AI scout — check details before acting]', '');
      for (const p of s.data.picks) {
        out.push(`${p.kind.toUpperCase()}: ${p.title}`, p.summary);
        if (p.why) out.push(`Why you: ${p.why}`);
        if (p.action) out.push(`Next step: ${p.action}`);
        out.push(`${p.source || 'Web'}${p.deadline ? ` · deadline ${p.deadline}` : ''} — ${p.url}`, '');
      }
      continue;
    }
    if (s.kind === 'analysis') {
      out.push(s.data.aiGenerated ? '[AI-generated analysis — not reporting]' : '[Not AI-generated]', s.data.text ?? '', '');
      continue;
    }
    for (const st of stories) {
      out.push(st.headline, st.summary);
      if (mode !== '5' && st.whyItMatters) out.push(`Why it matters (AI analysis): ${st.whyItMatters}`);
      if (mode === 'deep' && st.context) out.push(`Context (AI analysis): ${st.context}`);
      for (const src of st.sources) out.push(`Source: ${src.name}${src.publishedAt ? `, ${shortDateTime(src.publishedAt)}` : ''}${src.dateVerified ? '' : ' (date unverified)'} — ${src.url}`);
      out.push('');
    }
  }
  return out.join('\n');
}

// Sized in em so the reader's own font size, margins and line spacing decide the look.
const EPUB_CSS = [
  'h1,h2{text-align:left}',
  'h1{font-size:1.4em;margin:0 0 .6em}',
  'h2{font-size:1.15em;margin:0 0 .4em;page-break-after:avoid}',
  'p{margin:0 0 .6em;text-indent:0;text-align:left}',
  'a{color:inherit;text-decoration:none}',
  'h1.masthead{text-align:center;font-size:1.6em;border-bottom:2px solid;padding-bottom:.2em}',
  'p.dateline{text-align:center;font-size:.85em}',
  '.section{font-size:1em;margin:1em 0 .3em;border-bottom:1px solid}',
  '.headline{margin:0;padding:.2em 0;font-size:.95em}', // room for a finger on each headline
  '.story{margin:0 0 1.6em}',
  '.meta{font-size:.85em}',
  '.label{font-size:.8em;font-weight:bold}',
  '.turn{margin-top:1.5em;border-top:1px solid;padding-top:.6em;page-break-before:avoid}',
].join('');

function sectionXhtml(title: string, body: string) {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><title>${esc(title)}</title>
<style>${EPUB_CSS}</style></head>
<body>${body}</body></html>`;
}

// "The Hindu, 23 Dec, 09:46 IST": the name links to the article, so no long URL is printed.
function sourceXhtml(src: { name: string; url: string; publishedAt: number | null; dateVerified: boolean }) {
  return `<a href="${esc(src.url)}">${esc(src.name)}</a>${src.publishedAt ? `, ${esc(shortDateTime(src.publishedAt))}` : ''}${src.dateVerified ? '' : ' (date unverified)'}`;
}

// The Daily as a book: a front page of headlines to tap, then one chapter per section.
export function editionEpub(ed: Edition, mode: Mode = 'deep'): Uint8Array {
  const date = ed.edition.editionDate;
  const id = `urn:aviato-daily:${date}:${mode}`;
  interface Chapter { id: string; href: string; title: string; heads: string[]; body: string }
  const chapters: Chapter[] = [];
  ed.sections.forEach((s, i) => {
    const stories = storiesForMode(s.data.stories ?? [], mode);
    if (s.kind === 'sourced' && !stories.length) return;
    const heads: string[] = [];
    let body = `<h1>${esc(s.title)}</h1>`;
    // Every story gets an anchor (t0, t1, ...) for the front page and the contents list
    const story = (title: string, inner: string) => {
      body += `<div class="story" id="t${heads.length}"><h2>${esc(title)}</h2>${inner}</div>`;
      heads.push(title);
    };
    if (s.data.picks) {
      body += '<p class="label">Found on the web by the AI scout — check details before acting</p>';
      for (const p of s.data.picks) {
        story(p.title, `<p>${esc(p.summary)}</p>`
          + (p.why ? `<p><span class="label">Why you</span><br/>${esc(p.why)}</p>` : '')
          + (p.action ? `<p><span class="label">Next step</span><br/>${esc(p.action)}</p>` : '')
          + `<p class="meta"><a href="${esc(p.url)}">${esc(p.source || 'Web')}</a>${p.deadline ? ` · deadline ${esc(p.deadline)}` : ''}</p>`);
      }
    } else if (s.kind === 'analysis') {
      body += `<p class="label">${s.data.aiGenerated ? 'AI-generated analysis — not reporting' : 'Not AI-generated'}</p><p>${esc(s.data.text ?? '')}</p>`;
    } else {
      for (const st of stories) {
        story(st.headline, (st.summary.trim() === st.headline.trim() ? '' : `<p>${esc(st.summary)}</p>`)
          + (mode !== '5' && st.whyItMatters ? `<p><span class="label">Why it matters (AI analysis)</span><br/>${esc(st.whyItMatters)}</p>` : '')
          + (mode === 'deep' && st.context ? `<p><span class="label">Context (AI analysis)</span><br/>${esc(st.context)}</p>` : '')
          + `<p class="meta">${st.sources.map(sourceXhtml).join('<br/>')}</p>`);
      }
    }
    chapters.push({ id: `s${i}`, href: `s${i}.xhtml`, title: s.title, heads, body });
  });

  const front = `<h1 class="masthead">The Aviato Daily</h1>
<p class="dateline">${esc(longDate(date))}<br/>${esc(MODE_LABEL[mode])}</p>
${ed.edition.isDemo ? '<p class="meta">Demo edition: summaries copied from the feeds.</p>' : ''}
${chapters.map((c) => `<h2 class="section"><a href="${c.href}">${esc(c.title)}</a></h2>${c.heads.map((h, n) => `<p class="headline"><a href="${c.href}#t${n}">${esc(h)}</a></p>`).join('')}`).join('\n')}`;
  const files = [
    { id: 'cover', href: 'cover.xhtml', title: 'Front page', heads: [] as string[], xhtml: sectionXhtml('The Aviato Daily', front) },
    ...chapters.map((c, n) => {
      const next = chapters[n + 1];
      // No link after the last section: turning the page there ends the paper
      const turn = next ? `<p class="turn"><a href="cover.xhtml">Front page</a> · <a href="${next.href}">Next: ${esc(next.title)}</a></p>` : '';
      return { id: c.id, href: c.href, title: c.title, heads: c.heads, xhtml: sectionXhtml(c.title, c.body + turn) };
    }),
  ];

  const manifest = files.map((f) => `<item id="${f.id}" href="${f.href}" media-type="application/xhtml+xml"/>`).join('\n    ');
  const spine = files.map((f) => `<itemref idref="${f.id}"/>`).join('\n    ');
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${esc(id)}</dc:identifier>
    <dc:title>The Aviato Daily — ${esc(date)}</dc:title>
    <dc:creator>Aviato</dc:creator>
    <dc:language>en</dc:language>
    <dc:date>${esc(date)}</dc:date>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    ${manifest}
  </manifest>
  <spine toc="ncx">
    ${spine}
  </spine>
</package>`;
  const nav = sectionXhtml(
    'Contents',
    `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${files.map((f) => `<li><a href="${f.href}">${esc(f.title)}</a>${f.heads.length ? `<ol>${f.heads.map((h, n) => `<li><a href="${f.href}#t${n}">${esc(h)}</a></li>`).join('')}</ol>` : ''}</li>`).join('')}</ol></nav>`,
  );
  let order = 0;
  const navPoint = (title: string, href: string, heads: string[] = []): string => {
    order += 1; // a section is numbered before its stories
    const open = `<navPoint id="n${order}" playOrder="${order}"><navLabel><text>${esc(title)}</text></navLabel><content src="${href}"/>`;
    return `${open}${heads.map((h, n) => navPoint(h, `${href}#t${n}`)).join('')}</navPoint>`;
  };
  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${esc(id)}"/></head>
<docTitle><text>The Aviato Daily — ${esc(date)}</text></docTitle><navMap>
${files.map((f) => navPoint(f.title, f.href, f.heads)).join('\n')}
</navMap></ncx>`;

  const entries: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    // mimetype must be the first entry and stored uncompressed
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(nav),
    'OEBPS/toc.ncx': strToU8(ncx),
  };
  for (const f of files) entries[`OEBPS/${f.href}`] = strToU8(f.xhtml);
  return zipSync(entries as Parameters<typeof zipSync>[0]);
}

// Optional: convert the EPUB with Calibre's ebook-convert (AZW3 works on Kindle via USB).
export async function calibreConvert(epubPath: string, format: 'azw3' | 'mobi' | 'pdf'): Promise<string | null> {
  try {
    await run('sh', ['-c', 'command -v ebook-convert']);
  } catch {
    return null;
  }
  const out = epubPath.replace(/\.epub$/, `.${format}`);
  if (!fs.existsSync(out)) await run('ebook-convert', [epubPath, out], { timeout: 5 * 60_000 });
  return out;
}

export function writeEditionFiles(dir: string, ed: Edition, mode: Mode) {
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `aviato-daily-${ed.edition.editionDate}-${mode}`);
  fs.writeFileSync(`${base}.epub`, editionEpub(ed, mode));
  fs.writeFileSync(`${base}.txt`, editionText(ed, mode));
  return { epub: `${base}.epub`, txt: `${base}.txt` };
}

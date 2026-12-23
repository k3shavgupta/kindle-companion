// Text-based PDF import via pdf.js (unpdf). Scanned PDFs are detected by
// their lack of extractable text and can optionally be OCR'd with Tesseract
// when it is installed (the Docker image includes it).
import { extractText, getDocumentProxy } from 'unpdf';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeSpace } from '../lib/text.js';
import type { ParsedBook, ParsedChapter } from './types.js';

const run = promisify(execFile);
const PAGES_PER_SECTION = 10;

// Join PDF lines into paragraphs: a line ending a sentence followed by a
// shorter line, or a blank line, ends the paragraph.
function pageToParagraphs(text: string): string[] {
  const lines = text.split('\n').map((l) => l.trim());
  const out: string[] = [];
  let cur = '';
  for (const line of lines) {
    if (!line) {
      if (cur) out.push(cur);
      cur = '';
      continue;
    }
    if (/^\d{1,4}$/.test(line)) continue; // bare page numbers
    cur = cur ? (cur.endsWith('-') ? cur.slice(0, -1) + line : cur + ' ' + line) : line;
    if (/[.!?।:"”]$/.test(line) && line.length < 60) {
      out.push(cur);
      cur = '';
    }
  }
  if (cur) out.push(cur);
  return out.map(normalizeSpace).filter((p) => p.length > 1);
}

export async function hasTool(name: string): Promise<boolean> {
  try {
    await run('sh', ['-c', `command -v ${name}`]);
    return true;
  } catch {
    return false;
  }
}

async function ocrPdf(buf: Uint8Array, langs: string): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aviato-ocr-'));
  try {
    const pdfPath = path.join(dir, 'in.pdf');
    fs.writeFileSync(pdfPath, buf);
    await run('pdftoppm', ['-r', '200', '-gray', '-png', pdfPath, path.join(dir, 'pg')], { timeout: 15 * 60_000 });
    const pages = fs.readdirSync(dir).filter((f) => f.startsWith('pg') && f.endsWith('.png')).sort();
    const out: string[] = [];
    for (const p of pages) {
      const { stdout } = await run('tesseract', [path.join(dir, p), 'stdout', '-l', langs], { timeout: 5 * 60_000, maxBuffer: 20 * 1024 * 1024 });
      out.push(stdout);
    }
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function parsePdf(buf: Uint8Array, fallbackTitle: string, opts: { ocr?: boolean } = {}): Promise<ParsedBook> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const meta = await pdf.getMetadata().catch(() => null);
  const info = (meta?.info ?? {}) as Record<string, string>;
  let { text: pages } = await extractText(pdf, { mergePages: false });
  let statusDetail: string | undefined;
  let status: ParsedBook['status'] = 'ready';

  const textChars = pages.join('').replace(/\s/g, '').length;
  if (textChars < Math.max(200, pages.length * 30)) {
    // Probably a scanned PDF
    if (opts.ocr && (await hasTool('tesseract')) && (await hasTool('pdftoppm'))) {
      pages = await ocrPdf(buf, 'eng+hin');
      statusDetail = 'Text recognised with OCR; expect some errors.';
    } else {
      status = 'needs_ocr';
      statusDetail = 'This PDF looks scanned. Install Tesseract and poppler (included in the Docker image) and re-import with OCR.';
    }
  }

  const chapters: ParsedChapter[] = [];
  for (let start = 0; start < pages.length; start += PAGES_PER_SECTION) {
    const end = Math.min(pages.length, start + PAGES_PER_SECTION);
    const blocks = pages.slice(start, end).flatMap((p) => pageToParagraphs(p)).map((t) => ({ kind: 'p' as const, text: t }));
    if (blocks.length) chapters.push({ title: `Pages ${start + 1}–${end}`, blocks });
  }
  if (!chapters.length) chapters.push({ title: 'Pages', blocks: [{ kind: 'p', text: statusDetail ?? 'No text found.' }] });
  return {
    title: (info.Title || '').trim() || fallbackTitle,
    author: (info.Author || '').trim(),
    language: 'en',
    chapters,
    status,
    statusDetail,
  };
}

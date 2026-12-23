import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTxt, parseMarkdown } from '../src/library/plaintext.js';
import { parseEpub, safeUnzip } from '../src/library/epub.js';
import { parsePdf } from '../src/library/pdf.js';
import { BookParseError } from '../src/library/types.js';
import { detectFormat } from '../src/library/import.js';
import { makeEpub, makePdf, PDF_PAGES } from '../scripts/fixtures-lib.js';
import { zipSync } from 'fflate';
import { FIXTURES, importFixture, makeApp } from './helpers.js';

describe('book parsers', () => {
  it('TXT: title, author and chapter headings', () => {
    const b = parseTxt(fs.readFileSync(path.join(FIXTURES, 'books', 'the-salt-clockmaker.txt'), 'utf8'), 'x');
    expect(b.title).toBe('The Salt Clockmaker');
    expect(b.author).toBe('A. N. Fixture');
    expect(b.chapters).toHaveLength(5);
    expect(b.chapters[3].title).toBe('Chapter 4: The Mirror Key');
  });

  it('Markdown: front matter, headings, inline markup stripped', () => {
    const b = parseMarkdown(fs.readFileSync(path.join(FIXTURES, 'books', 'pocket-economics.md'), 'utf8'), 'x');
    expect(b.title).toBe('Pocket Economics');
    expect(b.author).toBe('Demo Author');
    expect(b.chapters.map((c) => c.title)).toEqual(['Chapter 1: Prices', 'Chapter 2: Inflation', 'Chapter 3: Compound Growth']);
    const text = b.chapters.flatMap((c) => c.blocks.map((x) => x.text)).join(' ');
    expect(text).toContain('Opportunity cost is the value');
    expect(text).not.toContain('**');
  });

  it('EPUB 3: metadata, nav titles, spine order, scripts dropped', () => {
    const b = parseEpub(makeEpub());
    expect(b.title).toBe('The River Atlas');
    expect(b.author).toBe('Fixture Press');
    expect(b.chapters.map((c) => c.title)).toEqual(['Sources of Rivers', 'Deltas']);
    const all = JSON.stringify(b.chapters);
    expect(all).toContain('Gangotri glacier');
    expect(all).not.toContain('alert(1)');
  });

  it('EPUB with DRM is rejected, never decrypted', () => {
    expect(() => parseEpub(makeEpub({ drm: true }))).toThrow(/DRM/);
  });

  it('zip bombs and non-zips are rejected', () => {
    const big = new Uint8Array(61 * 1024 * 1024); // compresses to almost nothing
    const bomb = zipSync({ 'a.txt': big });
    expect(() => safeUnzip(bomb)).toThrow(BookParseError);
    expect(() => parseEpub(new Uint8Array([1, 2, 3, 4]))).toThrow(BookParseError);
  });

  it('PDF with a text layer is extracted', async () => {
    const b = await parsePdf(makePdf(PDF_PAGES, 'Water at Home'), 'fallback');
    expect(b.title).toBe('Water at Home');
    expect(b.status).toBe('ready');
    expect(JSON.stringify(b.chapters)).toContain('rooftop tank');
  });

  it('PDF without text is flagged for OCR, not imported as garbage', async () => {
    const b = await parsePdf(makePdf([['x'], ['y']]), 'scan');
    expect(b.status).toBe('needs_ocr');
  });

  it('detects formats by magic bytes before extension', () => {
    expect(detectFormat('book.txt', new Uint8Array([0x50, 0x4b, 3, 4]))).toBe('epub');
    expect(detectFormat('x.pdf', new TextEncoder().encode('%PDF-1.4'))).toBe('pdf');
    expect(detectFormat('notes.md', new TextEncoder().encode('# hi'))).toBe('md');
  });

  it('import stores stable passage ordinals and FTS, and dedupes by hash', async () => {
    const built = await makeApp();
    try {
      const a = await importFixture(built, 'the-salt-clockmaker.txt');
      const again = await importFixture(built, 'the-salt-clockmaker.txt');
      expect(again.duplicate).toBe(true);
      expect(again.bookId).toBe(a.bookId);
      const rows = built.ctx.sqlite.prepare('SELECT ordinal FROM passages WHERE book_id = ? ORDER BY ordinal').all(a.bookId) as { ordinal: number }[];
      expect(rows.map((r) => r.ordinal)).toEqual(rows.map((_, i) => i));
      const fts = built.ctx.sqlite.prepare("SELECT count(*) AS c FROM passages_fts WHERE passages_fts MATCH 'harbourmaster'").get() as { c: number };
      expect(fts.c).toBeGreaterThan(0);
      for (const f of ['pocket-economics.md', 'the-river-atlas.epub', 'water-at-home.pdf']) expect((await importFixture(built, f)).status).toBe('ready');
    } finally {
      await built.cleanup();
    }
  });
});

// Imports an uploaded ebook: detect format, parse, then store the book,
// chapters and ordered passages in one transaction.
import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { schema, type DB, OWNER_ID } from '../db/client.js';
import type { Config } from '../config.js';
import { sha256, splitAtSentences } from '../lib/text.js';
import { parseEpub } from './epub.js';
import { parseMarkdown, parseTxt } from './plaintext.js';
import { parsePdf } from './pdf.js';
import { BookParseError, type ParsedBook } from './types.js';

// Passages longer than this are split at sentence boundaries so that any
// single passage fits on one Kindle page even at the largest font size.
export const MAX_PASSAGE_CHARS = 520;

export type BookFormat = 'epub' | 'txt' | 'md' | 'pdf';

export function detectFormat(filename: string, head: Uint8Array): BookFormat {
  const ext = path.extname(filename).toLowerCase();
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46;
  // File content wins over the name: a renamed zip is still a zip.
  if (isZip) return 'epub';
  if (isPdf) return 'pdf';
  if (ext === '.md' || ext === '.markdown') return 'md';
  if (ext === '.txt' || ext === '.text') return 'txt';
  throw new BookParseError('Unsupported file. Use EPUB, TXT, Markdown or PDF.');
}

export interface ImportResult {
  bookId: number;
  duplicate: boolean;
  title: string;
  status: string;
  statusDetail?: string;
}

export async function importBook(
  db: DB,
  cfg: Config,
  input: { filename: string; data: Uint8Array; permissionConfirmed: boolean; ocr?: boolean },
): Promise<ImportResult> {
  if (!input.permissionConfirmed) throw new BookParseError('Please confirm you own this book or have permission to use it.');
  if (input.data.length === 0) throw new BookParseError('The file is empty.');
  const format = detectFormat(input.filename, input.data.subarray(0, 8));
  const hash = sha256(Buffer.from(input.data));

  const existing = db
    .select()
    .from(schema.books)
    .where(and(eq(schema.books.userId, OWNER_ID), eq(schema.books.fileSha256, hash)))
    .get();
  if (existing) return { bookId: existing.id, duplicate: true, title: existing.title, status: existing.status };

  const fallbackTitle = path.basename(input.filename, path.extname(input.filename)).replace(/[_-]+/g, ' ').trim() || 'Untitled';
  let parsed: ParsedBook;
  if (format === 'epub') parsed = parseEpub(input.data);
  else if (format === 'pdf') parsed = await parsePdf(input.data, fallbackTitle, { ocr: input.ocr });
  else {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(input.data);
    if (text.includes('\u0000')) throw new BookParseError('This text file looks binary.');
    parsed = format === 'md' ? parseMarkdown(text, fallbackTitle) : parseTxt(text, fallbackTitle);
  }
  if (!parsed.chapters.length) throw new BookParseError('No readable text was found.');

  // Keep the original file (content-addressed) for backups and re-processing.
  const filePath = path.join(cfg.booksDir, `${hash}.${format}`);
  fs.writeFileSync(filePath, input.data, { mode: 0o600 });

  const bookId = storeParsedBook(db, parsed, { format, filePath, hash, permissionConfirmed: true });
  if (parsed.cover) {
    const coverPath = path.join(cfg.coversDir, `${bookId}.${parsed.cover.ext}`);
    fs.writeFileSync(coverPath, parsed.cover.data, { mode: 0o600 });
    db.update(schema.books).set({ coverPath }).where(eq(schema.books.id, bookId)).run();
  }
  return { bookId, duplicate: false, title: parsed.title, status: parsed.status ?? 'ready', statusDetail: parsed.statusDetail };
}

// Separate from importBook so fixtures/tests can store a parsed book directly.
export function storeParsedBook(
  db: DB,
  parsed: ParsedBook,
  file: { format: BookFormat; filePath: string | null; hash: string; permissionConfirmed: boolean },
): number {
  return db.transaction((tx) => {
    const book = tx
      .insert(schema.books)
      .values({
        userId: OWNER_ID,
        title: parsed.title.slice(0, 300),
        author: parsed.author.slice(0, 300),
        language: parsed.language,
        publisher: parsed.publisher,
        description: parsed.description,
        format: file.format,
        filePath: file.filePath,
        fileSha256: file.hash,
        status: parsed.status ?? 'ready',
        statusDetail: parsed.statusDetail,
        permissionConfirmed: file.permissionConfirmed,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .returning({ id: schema.books.id })
      .get();

    let ordinal = 0;
    let totalChars = 0;
    parsed.chapters.forEach((ch, idx) => {
      const start = ordinal;
      for (const block of ch.blocks) {
        const pieces = block.kind === 'pre' ? [block.text.slice(0, 4000)] : splitAtSentences(block.text, MAX_PASSAGE_CHARS);
        pieces.forEach((piece, i) => {
          tx.insert(schema.passages)
            .values({ bookId: book.id, chapterIdx: idx, ordinal, kind: block.kind, cont: i > 0, text: piece, charCount: piece.length })
            .run();
          totalChars += piece.length;
          ordinal++;
        });
      }
      if (ordinal > start) {
        tx.insert(schema.chapters).values({ bookId: book.id, idx, title: ch.title || `Chapter ${idx + 1}`, startOrdinal: start, endOrdinal: ordinal - 1 }).run();
      }
    });
    tx.update(schema.books).set({ totalPassages: ordinal, totalChars }).where(eq(schema.books.id, book.id)).run();
    return book.id;
  });
}

export function deleteBook(db: DB, bookId: number) {
  const book = db.select().from(schema.books).where(eq(schema.books.id, bookId)).get();
  if (!book) return false;
  db.delete(schema.books).where(eq(schema.books.id, bookId)).run();
  // The original file is kept only if another book row still references it.
  for (const p of [book.filePath, book.coverPath]) {
    if (p && fs.existsSync(p)) {
      const stillUsed = book.filePath === p && db.select().from(schema.books).where(eq(schema.books.fileSha256, book.fileSha256)).get();
      if (!stillUsed) fs.rmSync(p, { force: true });
    }
  }
  return true;
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { scanLibrary } from '../src/library/scan.js';
import { parseEpub } from '../src/library/epub.js';
import { schema } from '../src/db/client.js';
import { makeEpub } from '../scripts/fixtures-lib.js';
import { FIXTURES, makeApp } from './helpers.js';

describe('shared library folder', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  let lib: string;
  afterEach(async () => {
    await built?.cleanup();
    fs.rmSync(lib, { recursive: true, force: true });
  });

  it('imports new books once, skips unchanged files, never writes to the folder', async () => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), 'aviato-lib-'));
    fs.mkdirSync(path.join(lib, 'Apple Books'));
    fs.writeFileSync(path.join(lib, 'Apple Books', 'The River Atlas - 0123456789abcdef.epub'), makeEpub());
    fs.copyFileSync(path.join(FIXTURES, 'books', 'pocket-economics.md'), path.join(lib, 'Apple Books', 'pocket.md'));
    fs.writeFileSync(path.join(lib, 'Apple Books', 'broken.epub'), 'not a zip');
    const before = fs.readdirSync(path.join(lib, 'Apple Books')).sort();
    built = await makeApp({ env: { LIBRARY_DIR: lib } });

    const first = await scanLibrary(built.ctx.db, built.cfg);
    expect(first).toMatchObject({ found: 3, imported: 2, duplicates: 0, unchanged: 0 });
    expect(first.failed.map((f) => f.file)).toEqual([path.join('Apple Books', 'broken.epub')]);
    expect(built.ctx.db.select().from(schema.books).all().map((b) => b.title).sort()).toEqual(['Pocket Economics', 'The River Atlas']);

    const second = await scanLibrary(built.ctx.db, built.cfg);
    expect(second).toMatchObject({ found: 3, imported: 0, unchanged: 3 });

    fs.copyFileSync(path.join(FIXTURES, 'books', 'the-salt-clockmaker.txt'), path.join(lib, 'new.txt'));
    expect((await scanLibrary(built.ctx.db, built.cfg)).imported).toBe(1);
    expect(fs.readdirSync(path.join(lib, 'Apple Books')).sort()).toEqual(before);
    // A failed file is skipped by normal scans but retried by a forced scan
    expect((await scanLibrary(built.ctx.db, built.cfg)).failed).toHaveLength(0);
    expect((await scanLibrary(built.ctx.db, built.cfg, { force: true })).failed).toHaveLength(1);
  });

  it('a huge picture is skipped, not a reason to reject the book', () => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), 'aviato-lib-'));
    built = undefined as never;
    const files = unzipSync(makeEpub());
    files['OEBPS/images/huge.png'] = new Uint8Array(70 * 1024 * 1024);
    const b = parseEpub(zipSync(files));
    expect(b.title).toBe('The River Atlas');
    expect(b.chapters).toHaveLength(2);
  });

  it('rejects Apple FairPlay EPUBs (META-INF/sinf.xml)', () => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), 'aviato-lib-'));
    built = undefined as never;
    const files = unzipSync(makeEpub());
    files['META-INF/sinf.xml'] = strToU8('<fairplay/>');
    expect(() => parseEpub(zipSync(files))).toThrow(/DRM/);
  });
});

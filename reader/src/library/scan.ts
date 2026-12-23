// Shared library folder (LIBRARY_DIR): books already kept on Aviato, e.g.
// ~/kindle-library that the dashboard's catalog serves. Mounted read-only;
// new or changed files are imported, unchanged ones are skipped by size+mtime.
// Setting LIBRARY_DIR is the owner's confirmation that these books are theirs.
import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { schema, type DB, OWNER_ID } from '../db/client.js';
import type { Config } from '../config.js';
import { importBook } from './import.js';
import { BookParseError } from './types.js';

const EXT = /\.(epub|pdf|txt|md|markdown)$/i;
const INDEX_KEY = 'library_scan_index'; // { [relative path]: "size:mtime" }

export interface ScanResult {
  found: number;
  imported: number;
  unchanged: number;
  duplicates: number;
  failed: { file: string; reason: string }[];
}

function walk(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > 4) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, depth + 1, out);
    else if (e.isFile() && EXT.test(e.name)) out.push(p);
  }
  return out;
}

function readIndex(db: DB): Record<string, string> {
  const row = db.select().from(schema.preferences).where(and(eq(schema.preferences.userId, OWNER_ID), eq(schema.preferences.key, INDEX_KEY))).get();
  try {
    return row ? (JSON.parse(row.value) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeIndex(db: DB, index: Record<string, string>) {
  const value = JSON.stringify(index);
  db.insert(schema.preferences)
    .values({ userId: OWNER_ID, key: INDEX_KEY, value, updatedAt: Date.now() })
    .onConflictDoUpdate({ target: [schema.preferences.userId, schema.preferences.key], set: { value, updatedAt: Date.now() } })
    .run();
}

// force: ignore the index and look at every file again (e.g. after a parser fix).
export async function scanLibrary(db: DB, cfg: Config, opts: { force?: boolean } = {}): Promise<ScanResult> {
  const res: ScanResult = { found: 0, imported: 0, unchanged: 0, duplicates: 0, failed: [] };
  if (!cfg.LIBRARY_DIR || !fs.existsSync(cfg.LIBRARY_DIR)) return res;
  const index = readIndex(db);
  for (const file of walk(cfg.LIBRARY_DIR)) {
    res.found++;
    const rel = path.relative(cfg.LIBRARY_DIR, file);
    const st = fs.statSync(file);
    const sig = `${st.size}:${Math.round(st.mtimeMs)}`;
    if (!opts.force && (index[rel] === sig || index[rel] === `fail:${sig}`)) {
      res.unchanged++;
      continue;
    }
    if (st.size > cfg.LIBRARY_MAX_FILE_BYTES) {
      res.failed.push({ file: rel, reason: 'larger than LIBRARY_MAX_FILE_BYTES' });
      index[rel] = `fail:${sig}`;
      continue;
    }
    try {
      const r = await importBook(db, cfg, { filename: path.basename(file), data: fs.readFileSync(file), permissionConfirmed: true });
      if (r.duplicate) res.duplicates++;
      else res.imported++;
      index[rel] = sig;
    } catch (e) {
      res.failed.push({ file: rel, reason: e instanceof BookParseError ? e.message : `could not read (${(e as Error).message.slice(0, 80)})` });
      index[rel] = `fail:${sig}`; // not retried until the file changes or a forced scan
    }
    writeIndex(db, index); // save progress as we go, so a restart does not redo work
  }
  writeIndex(db, index);
  return res;
}

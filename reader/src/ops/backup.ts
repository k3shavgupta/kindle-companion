// Backups, restore and data export.
// A backup is a consistent SQLite snapshot (online backup API, safe while the
// server runs) plus a shared, de-duplicated pool of book files and covers.
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { schema, type DB, type Sqlite, OWNER_ID } from '../db/client.js';
import type { Config } from '../config.js';
import { istParts } from '../lib/time.js';

const stamp = () => {
  const p = istParts();
  const two = (n: number) => String(n).padStart(2, '0');
  const s = new Date().getUTCSeconds();
  return `${p.year}${two(p.month)}${two(p.day)}-${two(p.hour)}${two(p.minute)}${two(s)}`;
};

function copyPool(srcDir: string, poolDir: string) {
  if (!fs.existsSync(srcDir)) return 0;
  fs.mkdirSync(poolDir, { recursive: true, mode: 0o700 });
  let n = 0;
  for (const f of fs.readdirSync(srcDir)) {
    const dst = path.join(poolDir, f);
    if (!fs.existsSync(dst)) {
      fs.copyFileSync(path.join(srcDir, f), dst);
      n++;
    }
  }
  return n;
}

export async function createBackup(sqlite: Sqlite, cfg: Config, reason = 'manual') {
  const name = stamp();
  const dir = path.join(cfg.backupsDir, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  await sqlite.backup(path.join(dir, 'aviato.sqlite'));
  const books = copyPool(cfg.booksDir, path.join(cfg.backupsDir, 'files', 'books'));
  const covers = copyPool(cfg.coversDir, path.join(cfg.backupsDir, 'files', 'covers'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name, reason, createdAt: new Date().toISOString(), newBookFiles: books, newCovers: covers }, null, 2));
  rotate(cfg);
  return { name, dir };
}

export function listBackups(cfg: Config) {
  if (!fs.existsSync(cfg.backupsDir)) return [];
  return fs
    .readdirSync(cfg.backupsDir)
    .filter((d) => /^\d{8}-\d{6}$/.test(d) && fs.existsSync(path.join(cfg.backupsDir, d, 'aviato.sqlite')))
    .sort()
    .reverse()
    .map((d) => ({ name: d, bytes: fs.statSync(path.join(cfg.backupsDir, d, 'aviato.sqlite')).size }));
}

function rotate(cfg: Config) {
  for (const old of listBackups(cfg).slice(cfg.BACKUP_KEEP)) fs.rmSync(path.join(cfg.backupsDir, old.name), { recursive: true, force: true });
}

// Restore must run with the server stopped (CLI only). The current database
// is kept next to it as aviato.sqlite.before-restore-<time>.
export function restoreBackup(cfg: Config, name: string) {
  if (!/^\d{8}-\d{6}$/.test(name)) throw new Error('Invalid backup name');
  const src = path.join(cfg.backupsDir, name, 'aviato.sqlite');
  if (!fs.existsSync(src)) throw new Error(`Backup ${name} not found`);
  if (fs.existsSync(cfg.dbPath)) fs.copyFileSync(cfg.dbPath, `${cfg.dbPath}.before-restore-${stamp()}`);
  for (const suffix of ['-wal', '-shm']) fs.rmSync(cfg.dbPath + suffix, { force: true });
  fs.copyFileSync(src, cfg.dbPath);
  copyPool(path.join(cfg.backupsDir, 'files', 'books'), cfg.booksDir);
  copyPool(path.join(cfg.backupsDir, 'files', 'covers'), cfg.coversDir);
  return { restored: name };
}

// Human-readable JSON export of everything personal (not the book text itself).
export function exportData(db: DB, cfg: Config) {
  const out = {
    exportedAt: new Date().toISOString(),
    books: db.select({ id: schema.books.id, title: schema.books.title, author: schema.books.author, format: schema.books.format, createdAt: schema.books.createdAt }).from(schema.books).where(eq(schema.books.userId, OWNER_ID)).all(),
    progress: db.select().from(schema.readingProgress).all(),
    sessions: db.select().from(schema.readingSessions).all(),
    bookmarks: db.select().from(schema.bookmarks).all(),
    highlights: db.select().from(schema.highlights).all(),
    notes: db.select().from(schema.notes).all(),
    flashcards: db.select().from(schema.flashcards).all(),
    reviews: db.select().from(schema.flashcardReviews).all(),
    preferences: db.select().from(schema.preferences).all(),
    newsSources: db.select().from(schema.newsSources).all(),
  };
  const file = path.join(cfg.exportsDir, `aviato-export-${stamp()}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2), { mode: 0o600 });
  return file;
}

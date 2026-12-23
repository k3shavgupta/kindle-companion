// Opens SQLite, applies migrations and exposes both the Drizzle client
// (typed queries) and the raw better-sqlite3 handle (FTS5, backups).
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import * as schema from './schema.js';
import type { Config } from '../config.js';

export type DB = BetterSQLite3Database<typeof schema>;
export type Sqlite = Database.Database;

export function openDb(cfg: Config): { db: DB; sqlite: Sqlite } {
  const sqlite = new Database(cfg.dbPath);
  // WAL lets the Kindle read while background jobs write.
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('synchronous = NORMAL');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: cfg.migrationsDir });
  ensureOwner(db, cfg.READER_NAME);
  return { db, sqlite };
}

// Single-user app: user 1 always exists and owns everything.
export const OWNER_ID = 1;

function ensureOwner(db: DB, name: string) {
  const existing = db.select().from(schema.users).where(eq(schema.users.id, OWNER_ID)).get();
  if (!existing) db.insert(schema.users).values({ id: OWNER_ID, name, createdAt: Date.now() }).run();
  else if (existing.name !== name && name !== 'Reader') db.update(schema.users).set({ name }).where(eq(schema.users.id, OWNER_ID)).run();
}

export { schema };

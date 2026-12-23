// Central configuration, read once from environment variables.
// Every value has a safe default so `npm run dev` works with no .env at all
// (AI then runs in clearly-labelled demo mode).
import { z } from 'zod';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Walk up from this file until we find package.json, so paths work both
// from src/ (tsx) and from dist/src/ (compiled).
function findAppRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}
export const APP_ROOT = findAppRoot();

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default('0.0.0.0'),
  DATA_DIR: z.string().default(path.join(APP_ROOT, 'data')),
  READER_NAME: z.string().default('Reader'),
  // Upload limits (bytes)
  MAX_UPLOAD_BYTES: z.coerce.number().int().default(100 * 1024 * 1024),
  // Folder of books already on the server (read-only); scanned for new files.
  LIBRARY_DIR: z.string().default(''),
  LIBRARY_SCAN_EVERY_HOURS: z.coerce.number().int().min(1).default(6),
  LIBRARY_MAX_FILE_BYTES: z.coerce.number().int().default(512 * 1024 * 1024),
  // ---- AI providers ----
  OLLAMA_BASE_URL: z.string().default(''),
  OPENAI_COMPAT_BASE_URL: z.string().default(''), // e.g. LiteLLM http://127.0.0.1:4000/v1
  OPENAI_COMPAT_API_KEY: z.string().default(''),
  OPENAI_COMPAT_LABEL: z.string().default('litellm'),
  OPENAI_COMPAT_IS_LOCAL: bool, // true only if the endpoint never forwards to a cloud model
  ANTHROPIC_API_KEY: z.string().default(''),
  ANTHROPIC_BASE_URL: z.string().default('https://api.anthropic.com'),
  // Claude CLI on the Aviato host via scripts/claude-bridge.py (uses the host's claude.ai login)
  CLAUDE_BRIDGE_URL: z.string().default(''), // e.g. http://127.0.0.1:8091
  CLAUDE_BRIDGE_TOKEN: z.string().default(''),
  CLAUDE_BRIDGE_EFFORT: z.enum(['', 'low', 'medium', 'high']).default('low'), // low = fastest answers on the Kindle
  CLAUDE_BRIDGE_AGENT_EFFORT: z.enum(['', 'low', 'medium', 'high']).default('medium'),
  // Minutes to rest Claude after a plan limit is hit (requests use the fallback meanwhile)
  CLAUDE_BRIDGE_COOLDOWN_MIN: z.coerce.number().int().min(1).default(20),
  // Routing: provider:model per task. Empty = automatic (first local provider, else demo).
  AI_ROUTE_DEFAULT: z.string().default(''),
  AI_ROUTE_EXPLAIN: z.string().default(''),
  AI_ROUTE_TRANSLATE: z.string().default(''),
  AI_ROUTE_SUMMARIZE: z.string().default(''),
  AI_ROUTE_NEWSPAPER: z.string().default(''),
  AI_ROUTE_FLASHCARDS: z.string().default(''),
  AI_ROUTE_MEMORY: z.string().default(''),
  AI_ROUTE_AGENT: z.string().default(''), // opportunity scout; needs a provider with web research (claude)
  // Used when the routed provider fails or is resting after a plan limit, e.g. ollama:qwen2.5:3b
  AI_ROUTE_FALLBACK: z.string().default(''),
  // Book text and notes are only sent to non-local providers if this is true.
  AI_ALLOW_EXTERNAL_BOOK_CONTENT: bool,
  AI_DAILY_BUDGET_USD: z.coerce.number().default(0.5),
  AI_TIMEOUT_MS: z.coerce.number().int().default(180_000),
  AI_SYNC_WAIT_MS: z.coerce.number().int().default(25_000),
  AI_MAX_RETRIES: z.coerce.number().int().default(1),
  // USD per million tokens, used for the daily spending limit
  ANTHROPIC_PRICE_IN: z.coerce.number().default(1),
  ANTHROPIC_PRICE_OUT: z.coerce.number().default(5),
  OPENAI_COMPAT_PRICE_IN: z.coerce.number().default(0.5),
  OPENAI_COMPAT_PRICE_OUT: z.coerce.number().default(1.5),
  // ---- Newspaper ----
  NEWSPAPER_HOUR_IST: z.coerce.number().int().min(0).max(23).default(4),
  NEWSPAPER_MINUTE_IST: z.coerce.number().int().min(0).max(59).default(30),
  NEWS_WINDOW_HOURS: z.coerce.number().int().default(36),
  NEWS_FETCH_EVERY_HOURS: z.coerce.number().int().default(3),
  ALLOW_FILE_FEEDS: bool, // tests and demo fixtures only
  // ---- Opportunity scout (runs before the newspaper so the Daily can include it) ----
  SCOUT_HOUR_IST: z.coerce.number().int().min(0).max(23).default(4),
  SCOUT_MINUTE_IST: z.coerce.number().int().min(0).max(59).default(0),
  SCOUT_MAX_TURNS: z.coerce.number().int().min(4).max(40).default(30),
  SCOUT_TIMEOUT_MIN: z.coerce.number().int().min(2).max(15).default(10),
  // ---- Ops ----
  BACKUP_KEEP: z.coerce.number().int().default(14),
  BACKUP_HOUR_IST: z.coerce.number().int().default(3),
  DISABLE_SCHEDULER: bool,
  LOG_LEVEL: z.string().default('info'),
  COOKIE_SECURE: bool,
});

export type Config = z.infer<typeof schema> & {
  dbPath: string;
  booksDir: string;
  coversDir: string;
  backupsDir: string;
  exportsDir: string;
  editionsDir: string;
  publicDir: string;
  migrationsDir: string;
};

export function loadConfig(overrides: Record<string, string | undefined> = {}): Config {
  const env = { ...process.env, ...overrides };
  const parsed = schema.parse(env);
  const dataDir = path.resolve(parsed.DATA_DIR);
  return {
    ...parsed,
    DATA_DIR: dataDir,
    dbPath: path.join(dataDir, 'aviato.sqlite'),
    booksDir: path.join(dataDir, 'books'),
    coversDir: path.join(dataDir, 'covers'),
    backupsDir: path.join(dataDir, 'backups'),
    exportsDir: path.join(dataDir, 'exports'),
    editionsDir: path.join(dataDir, 'editions'),
    publicDir: path.join(APP_ROOT, 'public'),
    migrationsDir: path.join(APP_ROOT, 'drizzle'),
  };
}

export function ensureDataDirs(cfg: Config) {
  for (const d of [cfg.DATA_DIR, cfg.booksDir, cfg.coversDir, cfg.backupsDir, cfg.exportsDir, cfg.editionsDir]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  }
}

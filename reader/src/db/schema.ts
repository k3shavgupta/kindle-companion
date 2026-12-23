// Drizzle schema for Aviato Reader.
// Conventions:
// - every timestamp is epoch milliseconds (integer), so JS Date conversion is trivial
// - JSON blobs are stored as TEXT and parsed by the code that owns them
// - a passage's (book_id, ordinal) pair is its stable location: bookmarks,
//   highlights, progress and the spoiler boundary all point at ordinals, so
//   changing font size or page layout never breaks them
import { sql } from 'drizzle-orm';
import { sqliteTable, integer, text, real, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

const now = sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`;

export const users = sqliteTable('users', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull().default(now),
});

// A paired browser or KOReader plugin. Only a SHA-256 of the session token is stored.
export const devices = sqliteTable('devices', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kind: text('kind').notNull(), // 'browser' | 'koreader'
  tokenHash: text('token_hash').notNull(),
  createdAt: integer('created_at').notNull().default(now),
  lastSeenAt: integer('last_seen_at'),
  revokedAt: integer('revoked_at'),
}, (t) => [uniqueIndex('devices_token_hash_uq').on(t.tokenHash)]);

// Short-lived 6-digit PINs used to pair a new device.
export const pairingPins = sqliteTable('pairing_pins', {
  id: integer('id').primaryKey(),
  pinHash: text('pin_hash').notNull(),
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  createdAt: integer('created_at').notNull().default(now),
});

export const books = sqliteTable('books', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  author: text('author').notNull().default(''),
  language: text('language').notNull().default('en'),
  publisher: text('publisher'),
  description: text('description'),
  format: text('format').notNull(), // epub | txt | md | pdf
  filePath: text('file_path'),
  fileSha256: text('file_sha256').notNull(),
  coverPath: text('cover_path'),
  status: text('status').notNull().default('ready'), // ready | needs_ocr | failed
  statusDetail: text('status_detail'),
  totalPassages: integer('total_passages').notNull().default(0),
  totalChars: integer('total_chars').notNull().default(0),
  permissionConfirmed: integer('permission_confirmed', { mode: 'boolean' }).notNull().default(false),
  koreaderMd5: text('koreader_md5'), // learned from the KOReader plugin on first match
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
}, (t) => [
  uniqueIndex('books_user_sha_uq').on(t.userId, t.fileSha256),
  index('books_koreader_md5_idx').on(t.koreaderMd5),
]);

export const chapters = sqliteTable('chapters', {
  id: integer('id').primaryKey(),
  bookId: integer('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  idx: integer('idx').notNull(),
  title: text('title').notNull(),
  startOrdinal: integer('start_ordinal').notNull(),
  endOrdinal: integer('end_ordinal').notNull(),
}, (t) => [uniqueIndex('chapters_book_idx_uq').on(t.bookId, t.idx)]);

export const passages = sqliteTable('passages', {
  id: integer('id').primaryKey(),
  bookId: integer('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  chapterIdx: integer('chapter_idx').notNull(),
  ordinal: integer('ordinal').notNull(),
  kind: text('kind').notNull().default('p'), // p | h | quote | li | pre
  cont: integer('cont', { mode: 'boolean' }).notNull().default(false), // continuation of a split paragraph
  text: text('text').notNull(),
  charCount: integer('char_count').notNull(),
}, (t) => [
  uniqueIndex('passages_book_ordinal_uq').on(t.bookId, t.ordinal),
  index('passages_book_chapter_idx').on(t.bookId, t.chapterIdx),
]);

export const readingProgress = sqliteTable('reading_progress', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  bookId: integer('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  currentOrdinal: integer('current_ordinal').notNull().default(0), // start of the page last shown
  furthestOrdinal: integer('furthest_ordinal').notNull().default(-1), // spoiler boundary (high-water mark)
  percent: real('percent').notNull().default(0),
  lastOpenedAt: integer('last_opened_at'),
  finishedAt: integer('finished_at'),
  updatedAt: integer('updated_at').notNull().default(now),
}, (t) => [uniqueIndex('progress_user_book_uq').on(t.userId, t.bookId)]);

export const readingSessions = sqliteTable('reading_sessions', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  bookId: integer('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  deviceId: integer('device_id'),
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at').notNull(),
  startOrdinal: integer('start_ordinal').notNull(),
  endOrdinal: integer('end_ordinal').notNull(),
  pagesViewed: integer('pages_viewed').notNull().default(1),
}, (t) => [index('sessions_user_book_idx').on(t.userId, t.bookId, t.endedAt)]);

export const bookmarks = sqliteTable('bookmarks', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  bookId: integer('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
  label: text('label'),
  createdAt: integer('created_at').notNull().default(now),
}, (t) => [uniqueIndex('bookmarks_uq').on(t.userId, t.bookId, t.ordinal)]);

export const highlights = sqliteTable('highlights', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  bookId: integer('book_id').references(() => books.id, { onDelete: 'set null' }),
  ordinal: integer('ordinal'),
  text: text('text').notNull(),
  note: text('note'),
  source: text('source').notNull().default('reader'), // reader | kindle_clippings | koreader
  sourceTitle: text('source_title'), // book title as written in the clippings file
  dedupeKey: text('dedupe_key').notNull(),
  createdAt: integer('created_at').notNull().default(now),
}, (t) => [uniqueIndex('highlights_dedupe_uq').on(t.userId, t.dedupeKey)]);

export const notes = sqliteTable('notes', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  bookId: integer('book_id').references(() => books.id, { onDelete: 'set null' }),
  ordinal: integer('ordinal'),
  articleId: integer('article_id'),
  title: text('title').notNull(),
  body: text('body').notNull(),
  source: text('source').notNull().default('manual'), // manual | passage | ai | article
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
}, (t) => [index('notes_user_created_idx').on(t.userId, t.createdAt)]);

export const conversations = sqliteTable('conversations', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  bookId: integer('book_id').references(() => books.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
});

export const conversationMessages = sqliteTable('conversation_messages', {
  id: integer('id').primaryKey(),
  conversationId: integer('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  role: text('role').notNull(), // user | assistant
  content: text('content').notNull(),
  boundaryOrdinal: integer('boundary_ordinal'),
  refs: text('refs'), // JSON: [{chapterIdx, title, ordinals}]
  isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull().default(now),
}, (t) => [index('messages_conversation_idx').on(t.conversationId, t.createdAt)]);

// Cached AI output. cache_key covers book, passage, reading boundary, language and action.
export const aiResponses = sqliteTable('ai_responses', {
  id: integer('id').primaryKey(),
  cacheKey: text('cache_key').notNull(),
  task: text('task').notNull(),
  action: text('action'),
  bookId: integer('book_id').references(() => books.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal'),
  boundaryOrdinal: integer('boundary_ordinal'),
  language: text('language'),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  output: text('output').notNull(),
  meta: text('meta'), // JSON (e.g. parsed word list)
  isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull().default(now),
}, (t) => [uniqueIndex('ai_responses_cache_uq').on(t.cacheKey)]);

export const chapterSummaries = sqliteTable('chapter_summaries', {
  id: integer('id').primaryKey(),
  bookId: integer('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  chapterIdx: integer('chapter_idx').notNull(),
  uptoOrdinal: integer('upto_ordinal').notNull(), // last ordinal the summary was allowed to see
  summary: text('summary').notNull(),
  keyPoints: text('key_points').notNull().default('[]'), // JSON string[]
  isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
  model: text('model'),
  createdAt: integer('created_at').notNull().default(now),
}, (t) => [uniqueIndex('chapter_summaries_uq').on(t.bookId, t.chapterIdx, t.uptoOrdinal)]);

export const bookEntities = sqliteTable('book_entities', {
  id: integer('id').primaryKey(),
  bookId: integer('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(), // character | place | concept | term | organization
  name: text('name').notNull(),
  normalizedName: text('normalized_name').notNull(),
  firstSeenOrdinal: integer('first_seen_ordinal').notNull(),
}, (t) => [uniqueIndex('book_entities_uq').on(t.bookId, t.kind, t.normalizedName)]);

// Versioned memory: each snapshot only contains facts derived from passages <= upto_ordinal.
export const memorySnapshots = sqliteTable('memory_snapshots', {
  id: integer('id').primaryKey(),
  bookId: integer('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(), // entities | timeline | learned
  chapterIdx: integer('chapter_idx').notNull(),
  uptoOrdinal: integer('upto_ordinal').notNull(),
  content: text('content').notNull(), // JSON
  isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull().default(now),
}, (t) => [uniqueIndex('memory_snapshots_uq').on(t.bookId, t.kind, t.uptoOrdinal)]);

export const flashcards = sqliteTable('flashcards', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(), // qa | vocab | concept | cloze
  question: text('question').notNull(),
  answer: text('answer').notNull(),
  sourceType: text('source_type').notNull(), // book | article | manual | note | highlight | explanation
  bookId: integer('book_id').references(() => books.id, { onDelete: 'set null' }),
  articleId: integer('article_id'),
  ordinal: integer('ordinal'),
  sourceLabel: text('source_label'), // e.g. "Pocket Economics · Ch 2"
  dedupeKey: text('dedupe_key').notNull(),
  // FSRS scheduling state (ts-fsrs Card)
  due: integer('due').notNull(),
  stability: real('stability').notNull().default(0),
  difficulty: real('difficulty').notNull().default(0),
  elapsedDays: real('elapsed_days').notNull().default(0),
  scheduledDays: real('scheduled_days').notNull().default(0),
  learningSteps: integer('learning_steps').notNull().default(0),
  reps: integer('reps').notNull().default(0),
  lapses: integer('lapses').notNull().default(0),
  state: integer('state').notNull().default(0), // 0 New, 1 Learning, 2 Review, 3 Relearning
  lastReview: integer('last_review'),
  suspended: integer('suspended', { mode: 'boolean' }).notNull().default(false),
  isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
}, (t) => [
  uniqueIndex('flashcards_dedupe_uq').on(t.userId, t.dedupeKey),
  index('flashcards_due_idx').on(t.userId, t.suspended, t.due),
]);

export const flashcardReviews = sqliteTable('flashcard_reviews', {
  id: integer('id').primaryKey(),
  flashcardId: integer('flashcard_id').notNull().references(() => flashcards.id, { onDelete: 'cascade' }),
  rating: integer('rating').notNull(), // 1 Again, 2 Hard, 3 Good, 4 Easy
  stateBefore: integer('state_before').notNull(),
  dueBefore: integer('due_before').notNull(),
  dueAfter: integer('due_after').notNull(),
  stability: real('stability').notNull(),
  difficulty: real('difficulty').notNull(),
  scheduledDays: real('scheduled_days').notNull(),
  reviewedAt: integer('reviewed_at').notNull(),
}, (t) => [index('reviews_card_idx').on(t.flashcardId, t.reviewedAt), index('reviews_time_idx').on(t.reviewedAt)]);

export const newsSources = sqliteTable('news_sources', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  section: text('section').notNull(),
  weight: real('weight').notNull().default(1),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  maxItems: integer('max_items').notNull().default(30),
  etag: text('etag'),
  lastModified: text('last_modified'),
  lastFetchedAt: integer('last_fetched_at'),
  lastStatus: text('last_status'), // ok | not_modified | error
  lastError: text('last_error'),
  failureCount: integer('failure_count').notNull().default(0),
  createdAt: integer('created_at').notNull().default(now),
}, (t) => [uniqueIndex('news_sources_url_uq').on(t.url)]);

export const newsArticles = sqliteTable('news_articles', {
  id: integer('id').primaryKey(),
  sourceId: integer('source_id').notNull().references(() => newsSources.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  urlHash: text('url_hash').notNull(), // hash of the canonicalised URL, for exact duplicates
  title: text('title').notNull(),
  summaryText: text('summary_text').notNull().default(''), // sanitised plain text from the feed
  author: text('author'),
  publishedAt: integer('published_at'),
  dateVerified: integer('date_verified', { mode: 'boolean' }).notNull().default(true),
  fetchedAt: integer('fetched_at').notNull(),
  section: text('section').notNull(),
  openCount: integer('open_count').notNull().default(0),
  openedAt: integer('opened_at'),
  feedback: integer('feedback').notNull().default(0), // -1 less like this, +1 more like this
}, (t) => [
  uniqueIndex('news_articles_url_hash_uq').on(t.urlHash),
  index('news_articles_published_idx').on(t.publishedAt),
]);

export const newspaperEditions = sqliteTable('newspaper_editions', {
  id: integer('id').primaryKey(),
  editionDate: text('edition_date').notNull(), // YYYY-MM-DD in India time
  status: text('status').notNull().default('pending'), // pending | ready | failed
  startedAt: integer('started_at'),
  readyAt: integer('ready_at'),
  isDemo: integer('is_demo', { mode: 'boolean' }).notNull().default(false),
  model: text('model'),
  stats: text('stats'), // JSON: counts, failed sources
  error: text('error'),
}, (t) => [uniqueIndex('editions_date_uq').on(t.editionDate)]);

export const newspaperSections = sqliteTable('newspaper_sections', {
  id: integer('id').primaryKey(),
  editionId: integer('edition_id').notNull().references(() => newspaperEditions.id, { onDelete: 'cascade' }),
  idx: integer('idx').notNull(),
  key: text('key').notNull(),
  title: text('title').notNull(),
  kind: text('kind').notNull(), // sourced | analysis
  content: text('content').notNull(), // JSON
}, (t) => [uniqueIndex('sections_edition_key_uq').on(t.editionId, t.key)]);

export const preferences = sqliteTable('preferences', {
  id: integer('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  value: text('value').notNull(), // JSON
  updatedAt: integer('updated_at').notNull().default(now),
}, (t) => [uniqueIndex('preferences_user_key_uq').on(t.userId, t.key)]);

// Persistent job queue. dedupe_key stops the same scheduled job being queued twice.
export const scheduledJobs = sqliteTable('scheduled_jobs', {
  id: integer('id').primaryKey(),
  type: text('type').notNull(),
  payload: text('payload').notNull().default('{}'),
  status: text('status').notNull().default('queued'), // queued | running | done | failed
  runAt: integer('run_at').notNull(),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  lastError: text('last_error'),
  dedupeKey: text('dedupe_key'),
  lockedAt: integer('locked_at'),
  finishedAt: integer('finished_at'),
  createdAt: integer('created_at').notNull().default(now),
}, (t) => [
  uniqueIndex('jobs_dedupe_uq').on(t.dedupeKey),
  index('jobs_status_run_idx').on(t.status, t.runAt),
]);

// One row per provider call (or cache hit). Never stores prompt or passage text.
export const aiUsage = sqliteTable('ai_usage', {
  id: integer('id').primaryKey(),
  createdAt: integer('created_at').notNull().default(now),
  task: text('task').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  costUsd: real('cost_usd').notNull().default(0),
  latencyMs: integer('latency_ms').notNull().default(0),
  ok: integer('ok', { mode: 'boolean' }).notNull().default(true),
  cached: integer('cached', { mode: 'boolean' }).notNull().default(false),
  error: text('error'),
}, (t) => [index('ai_usage_created_idx').on(t.createdAt)]);

// Opportunity scout: one row per IST day. picks is JSON (see src/agent/opportunities.ts).
export const scoutRuns = sqliteTable('scout_runs', {
  id: integer('id').primaryKey(),
  runDate: text('run_date').notNull(), // YYYY-MM-DD in India time
  status: text('status').notNull().default('pending'), // pending | ready | failed
  startedAt: integer('started_at'),
  readyAt: integer('ready_at'),
  model: text('model'),
  picks: text('picks').notNull().default('[]'),
  error: text('error'),
}, (t) => [uniqueIndex('scout_runs_date_uq').on(t.runDate)]);

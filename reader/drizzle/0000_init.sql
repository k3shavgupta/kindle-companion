CREATE TABLE `ai_responses` (
	`id` integer PRIMARY KEY NOT NULL,
	`cache_key` text NOT NULL,
	`task` text NOT NULL,
	`action` text,
	`book_id` integer,
	`ordinal` integer,
	`boundary_ordinal` integer,
	`language` text,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`output` text NOT NULL,
	`meta` text,
	`is_demo` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_responses_cache_uq` ON `ai_responses` (`cache_key`);--> statement-breakpoint
CREATE TABLE `ai_usage` (
	`id` integer PRIMARY KEY NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`task` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`latency_ms` integer DEFAULT 0 NOT NULL,
	`ok` integer DEFAULT true NOT NULL,
	`cached` integer DEFAULT false NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `ai_usage_created_idx` ON `ai_usage` (`created_at`);--> statement-breakpoint
CREATE TABLE `book_entities` (
	`id` integer PRIMARY KEY NOT NULL,
	`book_id` integer NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`first_seen_ordinal` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `book_entities_uq` ON `book_entities` (`book_id`,`kind`,`normalized_name`);--> statement-breakpoint
CREATE TABLE `bookmarks` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`book_id` integer NOT NULL,
	`ordinal` integer NOT NULL,
	`label` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bookmarks_uq` ON `bookmarks` (`user_id`,`book_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `books` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`title` text NOT NULL,
	`author` text DEFAULT '' NOT NULL,
	`language` text DEFAULT 'en' NOT NULL,
	`publisher` text,
	`description` text,
	`format` text NOT NULL,
	`file_path` text,
	`file_sha256` text NOT NULL,
	`cover_path` text,
	`status` text DEFAULT 'ready' NOT NULL,
	`status_detail` text,
	`total_passages` integer DEFAULT 0 NOT NULL,
	`total_chars` integer DEFAULT 0 NOT NULL,
	`permission_confirmed` integer DEFAULT false NOT NULL,
	`koreader_md5` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `books_user_sha_uq` ON `books` (`user_id`,`file_sha256`);--> statement-breakpoint
CREATE INDEX `books_koreader_md5_idx` ON `books` (`koreader_md5`);--> statement-breakpoint
CREATE TABLE `chapter_summaries` (
	`id` integer PRIMARY KEY NOT NULL,
	`book_id` integer NOT NULL,
	`chapter_idx` integer NOT NULL,
	`upto_ordinal` integer NOT NULL,
	`summary` text NOT NULL,
	`key_points` text DEFAULT '[]' NOT NULL,
	`is_demo` integer DEFAULT false NOT NULL,
	`model` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapter_summaries_uq` ON `chapter_summaries` (`book_id`,`chapter_idx`,`upto_ordinal`);--> statement-breakpoint
CREATE TABLE `chapters` (
	`id` integer PRIMARY KEY NOT NULL,
	`book_id` integer NOT NULL,
	`idx` integer NOT NULL,
	`title` text NOT NULL,
	`start_ordinal` integer NOT NULL,
	`end_ordinal` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapters_book_idx_uq` ON `chapters` (`book_id`,`idx`);--> statement-breakpoint
CREATE TABLE `conversation_messages` (
	`id` integer PRIMARY KEY NOT NULL,
	`conversation_id` integer NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`boundary_ordinal` integer,
	`refs` text,
	`is_demo` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `messages_conversation_idx` ON `conversation_messages` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`book_id` integer,
	`title` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `devices` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`last_seen_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `devices_token_hash_uq` ON `devices` (`token_hash`);--> statement-breakpoint
CREATE TABLE `flashcard_reviews` (
	`id` integer PRIMARY KEY NOT NULL,
	`flashcard_id` integer NOT NULL,
	`rating` integer NOT NULL,
	`state_before` integer NOT NULL,
	`due_before` integer NOT NULL,
	`due_after` integer NOT NULL,
	`stability` real NOT NULL,
	`difficulty` real NOT NULL,
	`scheduled_days` real NOT NULL,
	`reviewed_at` integer NOT NULL,
	FOREIGN KEY (`flashcard_id`) REFERENCES `flashcards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `reviews_card_idx` ON `flashcard_reviews` (`flashcard_id`,`reviewed_at`);--> statement-breakpoint
CREATE INDEX `reviews_time_idx` ON `flashcard_reviews` (`reviewed_at`);--> statement-breakpoint
CREATE TABLE `flashcards` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`kind` text NOT NULL,
	`question` text NOT NULL,
	`answer` text NOT NULL,
	`source_type` text NOT NULL,
	`book_id` integer,
	`article_id` integer,
	`ordinal` integer,
	`source_label` text,
	`dedupe_key` text NOT NULL,
	`due` integer NOT NULL,
	`stability` real DEFAULT 0 NOT NULL,
	`difficulty` real DEFAULT 0 NOT NULL,
	`elapsed_days` real DEFAULT 0 NOT NULL,
	`scheduled_days` real DEFAULT 0 NOT NULL,
	`learning_steps` integer DEFAULT 0 NOT NULL,
	`reps` integer DEFAULT 0 NOT NULL,
	`lapses` integer DEFAULT 0 NOT NULL,
	`state` integer DEFAULT 0 NOT NULL,
	`last_review` integer,
	`suspended` integer DEFAULT false NOT NULL,
	`is_demo` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `flashcards_dedupe_uq` ON `flashcards` (`user_id`,`dedupe_key`);--> statement-breakpoint
CREATE INDEX `flashcards_due_idx` ON `flashcards` (`user_id`,`suspended`,`due`);--> statement-breakpoint
CREATE TABLE `highlights` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`book_id` integer,
	`ordinal` integer,
	`text` text NOT NULL,
	`note` text,
	`source` text DEFAULT 'reader' NOT NULL,
	`source_title` text,
	`dedupe_key` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `highlights_dedupe_uq` ON `highlights` (`user_id`,`dedupe_key`);--> statement-breakpoint
CREATE TABLE `memory_snapshots` (
	`id` integer PRIMARY KEY NOT NULL,
	`book_id` integer NOT NULL,
	`kind` text NOT NULL,
	`chapter_idx` integer NOT NULL,
	`upto_ordinal` integer NOT NULL,
	`content` text NOT NULL,
	`is_demo` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memory_snapshots_uq` ON `memory_snapshots` (`book_id`,`kind`,`upto_ordinal`);--> statement-breakpoint
CREATE TABLE `news_articles` (
	`id` integer PRIMARY KEY NOT NULL,
	`source_id` integer NOT NULL,
	`url` text NOT NULL,
	`url_hash` text NOT NULL,
	`title` text NOT NULL,
	`summary_text` text DEFAULT '' NOT NULL,
	`author` text,
	`published_at` integer,
	`date_verified` integer DEFAULT true NOT NULL,
	`fetched_at` integer NOT NULL,
	`section` text NOT NULL,
	`open_count` integer DEFAULT 0 NOT NULL,
	`opened_at` integer,
	`feedback` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `news_sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `news_articles_url_hash_uq` ON `news_articles` (`url_hash`);--> statement-breakpoint
CREATE INDEX `news_articles_published_idx` ON `news_articles` (`published_at`);--> statement-breakpoint
CREATE TABLE `news_sources` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`section` text NOT NULL,
	`weight` real DEFAULT 1 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`max_items` integer DEFAULT 30 NOT NULL,
	`etag` text,
	`last_modified` text,
	`last_fetched_at` integer,
	`last_status` text,
	`last_error` text,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `news_sources_url_uq` ON `news_sources` (`url`);--> statement-breakpoint
CREATE TABLE `newspaper_editions` (
	`id` integer PRIMARY KEY NOT NULL,
	`edition_date` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`started_at` integer,
	`ready_at` integer,
	`is_demo` integer DEFAULT false NOT NULL,
	`model` text,
	`stats` text,
	`error` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `editions_date_uq` ON `newspaper_editions` (`edition_date`);--> statement-breakpoint
CREATE TABLE `newspaper_sections` (
	`id` integer PRIMARY KEY NOT NULL,
	`edition_id` integer NOT NULL,
	`idx` integer NOT NULL,
	`key` text NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`content` text NOT NULL,
	FOREIGN KEY (`edition_id`) REFERENCES `newspaper_editions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sections_edition_key_uq` ON `newspaper_sections` (`edition_id`,`key`);--> statement-breakpoint
CREATE TABLE `notes` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`book_id` integer,
	`ordinal` integer,
	`article_id` integer,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `notes_user_created_idx` ON `notes` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `pairing_pins` (
	`id` integer PRIMARY KEY NOT NULL,
	`pin_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`failed_attempts` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `passages` (
	`id` integer PRIMARY KEY NOT NULL,
	`book_id` integer NOT NULL,
	`chapter_idx` integer NOT NULL,
	`ordinal` integer NOT NULL,
	`kind` text DEFAULT 'p' NOT NULL,
	`cont` integer DEFAULT false NOT NULL,
	`text` text NOT NULL,
	`char_count` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `passages_book_ordinal_uq` ON `passages` (`book_id`,`ordinal`);--> statement-breakpoint
CREATE INDEX `passages_book_chapter_idx` ON `passages` (`book_id`,`chapter_idx`);--> statement-breakpoint
CREATE TABLE `preferences` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `preferences_user_key_uq` ON `preferences` (`user_id`,`key`);--> statement-breakpoint
CREATE TABLE `reading_progress` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`book_id` integer NOT NULL,
	`current_ordinal` integer DEFAULT 0 NOT NULL,
	`furthest_ordinal` integer DEFAULT -1 NOT NULL,
	`percent` real DEFAULT 0 NOT NULL,
	`last_opened_at` integer,
	`finished_at` integer,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `progress_user_book_uq` ON `reading_progress` (`user_id`,`book_id`);--> statement-breakpoint
CREATE TABLE `reading_sessions` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`book_id` integer NOT NULL,
	`device_id` integer,
	`started_at` integer NOT NULL,
	`ended_at` integer NOT NULL,
	`start_ordinal` integer NOT NULL,
	`end_ordinal` integer NOT NULL,
	`pages_viewed` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_user_book_idx` ON `reading_sessions` (`user_id`,`book_id`,`ended_at`);--> statement-breakpoint
CREATE TABLE `scheduled_jobs` (
	`id` integer PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`run_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`last_error` text,
	`dedupe_key` text,
	`locked_at` integer,
	`finished_at` integer,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_dedupe_uq` ON `scheduled_jobs` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `jobs_status_run_idx` ON `scheduled_jobs` (`status`,`run_at`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);

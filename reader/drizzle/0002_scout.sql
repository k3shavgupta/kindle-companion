CREATE TABLE `scout_runs` (
	`id` integer PRIMARY KEY NOT NULL,
	`run_date` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`started_at` integer,
	`ready_at` integer,
	`model` text,
	`picks` text DEFAULT '[]' NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scout_runs_date_uq` ON `scout_runs` (`run_date`);
CREATE TABLE `chapter_asks` (
	`id` text PRIMARY KEY NOT NULL,
	`chapter_id` text NOT NULL,
	`question` text NOT NULL,
	`answer` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`session_id` text,
	`error` text,
	`asked_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`answered_at` integer,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `chapter_asks_chapter` ON `chapter_asks` (`chapter_id`,`asked_at`);--> statement-breakpoint
CREATE TABLE `transcript` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`space_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`turn_id` text,
	`kind` text NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`turn_id`) REFERENCES `turns`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `transcript_chapter` ON `transcript` (`chapter_id`,`seq`);--> statement-breakpoint
CREATE INDEX `transcript_space` ON `transcript` (`space_id`,`seq`);--> statement-breakpoint
CREATE TABLE `turns` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`seq` integer NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`model` text,
	`usage` text DEFAULT '{}' NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`provider_cost_usd` real,
	`error` text,
	`started_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `turns_chapter_seq` ON `turns` (`chapter_id`,`seq`);--> statement-breakpoint
CREATE INDEX `turns_space` ON `turns` (`space_id`,`started_at`);--> statement-breakpoint
ALTER TABLE `chapters` ADD `title` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `chapters` ADD `status` text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE `chapters` ADD `agent_provider` text;--> statement-breakpoint
ALTER TABLE `chapters` ADD `model` text;--> statement-breakpoint
ALTER TABLE `chapters` ADD `effort` text;--> statement-breakpoint
ALTER TABLE `chapters` ADD `context_used` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `chapters` ADD `context_window` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `chapters` ADD `turns` integer DEFAULT 0 NOT NULL;
CREATE TABLE `home_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`chapter_id` text,
	`kind` text NOT NULL,
	`path` text,
	`title` text NOT NULL,
	`input` text DEFAULT '{}' NOT NULL,
	`found` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`result` text,
	`error` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`chapter_id`) REFERENCES `home_chapters`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `home_actions_status` ON `home_actions` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `home_chapters` (
	`id` text PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`agent_provider` text,
	`agent_session_id` text,
	`model` text,
	`context_used` integer DEFAULT 0 NOT NULL,
	`context_window` integer DEFAULT 0 NOT NULL,
	`turns` integer DEFAULT 0 NOT NULL,
	`handover` text,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`usage_mark` text,
	`day` text NOT NULL,
	`started_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`ended_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `home_chapters_seq` ON `home_chapters` (`seq`);--> statement-breakpoint
CREATE TABLE `home_memory` (
	`id` text PRIMARY KEY NOT NULL,
	`group` text NOT NULL,
	`text` text NOT NULL,
	`project_id` text,
	`source` text DEFAULT 'you' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `home_messages` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` text NOT NULL,
	`kind` text NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `home_chapters`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `home_messages_chapter` ON `home_messages` (`chapter_id`,`seq`);
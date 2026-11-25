CREATE TABLE `calls` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`service` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`purpose` text DEFAULT 'space' NOT NULL,
	`space_id` text,
	`turn_id` text,
	`model` text,
	`outcome` text DEFAULT 'running' NOT NULL,
	`usage` text DEFAULT '{}' NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`error` text,
	`started_at` integer NOT NULL,
	`first_byte_ms` integer,
	`ended_at` integer
);
--> statement-breakpoint
CREATE INDEX `calls_started` ON `calls` (`started_at`);--> statement-breakpoint
CREATE INDEX `calls_service` ON `calls` (`service`,`started_at`);--> statement-breakpoint
CREATE INDEX `calls_space` ON `calls` (`space_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `presence` (
	`minute` integer PRIMARY KEY NOT NULL,
	`space_id` text,
	`focused` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE `chapters` ADD `usage_mark` text;
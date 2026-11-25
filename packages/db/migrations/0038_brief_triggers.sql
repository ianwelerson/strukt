CREATE TABLE `brief_triggers` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`project_id` text NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`when` text NOT NULL,
	`options` text DEFAULT '{}' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`next_run_at` integer,
	`event_cursor` integer DEFAULT 0 NOT NULL,
	`last_run_at` integer,
	`last_item_id` text,
	`last_skipped` text,
	`day` text,
	`day_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `brief_triggers_project` ON `brief_triggers` (`project_id`);--> statement-breakpoint
ALTER TABLE `queue_items` ADD `trigger_id` text;
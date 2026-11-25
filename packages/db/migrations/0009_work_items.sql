CREATE TABLE `work_items` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`key` text NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`status_id` text NOT NULL,
	`status_name` text NOT NULL,
	`status_type` text NOT NULL,
	`estimate` real,
	`parent` text,
	`blocked_by` text DEFAULT '[]' NOT NULL,
	`labels` text DEFAULT '[]' NOT NULL,
	`container` text,
	`project_id` text,
	`space_id` text,
	`assigned` integer DEFAULT true NOT NULL,
	`item_updated_at` integer NOT NULL,
	`came_back_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `work_items_provider` ON `work_items` (`provider`);--> statement-breakpoint
CREATE INDEX `work_items_space` ON `work_items` (`space_id`);--> statement-breakpoint
CREATE TABLE `work_sources` (
	`provider` text PRIMARY KEY NOT NULL,
	`synced_at` integer,
	`attempted_at` integer,
	`error` text,
	`count` integer DEFAULT 0 NOT NULL,
	`statuses` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
ALTER TABLE `queue_items` ADD `mode` text;
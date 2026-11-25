CREATE TABLE `project_references` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`src` text NOT NULL,
	`role` text DEFAULT 'context' NOT NULL,
	`branch` text,
	`folder` text,
	`run` text,
	`copy` integer DEFAULT true NOT NULL,
	`sizes` text,
	`wait_for` text,
	`notify` integer DEFAULT true NOT NULL,
	`envs` text DEFAULT '{}' NOT NULL,
	`state` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `project_references_project` ON `project_references` (`project_id`);--> statement-breakpoint
CREATE TABLE `verify_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`sha` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'waiting' NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`preview_url` text,
	`preview_sha` text,
	`preview_at` integer,
	`shots` text DEFAULT '[]' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`started_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `verify_runs_space` ON `verify_runs` (`space_id`,`sha`,`kind`);
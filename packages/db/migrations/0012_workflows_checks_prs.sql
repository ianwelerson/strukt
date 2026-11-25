CREATE TABLE `check_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`project_id` text NOT NULL,
	`sha` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`flaky` integer DEFAULT false NOT NULL,
	`commands` text DEFAULT '[]' NOT NULL,
	`rewrote` text DEFAULT '[]' NOT NULL,
	`error` text,
	`started_at` integer,
	`ended_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `check_runs_space` ON `check_runs` (`space_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `check_runs_sha` ON `check_runs` (`space_id`,`sha`);--> statement-breakpoint
CREATE TABLE `pull_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`provider` text NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`number` integer NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`draft` integer DEFAULT true NOT NULL,
	`base` text NOT NULL,
	`head` text NOT NULL,
	`head_sha` text NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `pull_requests_space` ON `pull_requests` (`space_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `pull_requests_number` ON `pull_requests` (`provider`,`owner`,`name`,`number`);--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`sha` text NOT NULL,
	`base` text NOT NULL,
	`base_sha` text NOT NULL,
	`kind` text DEFAULT 'full' NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`files` text DEFAULT '[]' NOT NULL,
	`findings` text DEFAULT '[]' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`error` text,
	`started_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `reviews_space` ON `reviews` (`space_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `space_workflows` (
	`space_id` text PRIMARY KEY NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workflows` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`name` text NOT NULL,
	`yaml` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `workflows_project` ON `workflows` (`project_id`);
CREATE TABLE `dashboard_space_changes` (
	`project_id` text NOT NULL,
	`dashboard_id` text NOT NULL,
	`space_id` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `dashboard_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `home_dashboard_changes` (
	`dashboard_id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`spec` text,
	`base_hash` text,
	`state` text DEFAULT 'local' NOT NULL,
	`branch` text,
	`pr_number` integer,
	`pr_url` text,
	`error` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `home_dashboard_repo` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`default_branch` text NOT NULL,
	`head_sha` text,
	`fetched_at` integer,
	`fetch_error` text,
	`connected_at` integer NOT NULL
);

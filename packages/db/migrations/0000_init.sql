CREATE TABLE `chapters` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`seq` integer NOT NULL,
	`agent_session_id` text,
	`handover` text,
	`summary` text,
	`usage` text DEFAULT '{}' NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`started_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapters_space_seq` ON `chapters` (`space_id`,`seq`);--> statement-breakpoint
CREATE TABLE `environments` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`base_branch` text NOT NULL,
	`url` text,
	`query_params` text DEFAULT '{}' NOT NULL,
	`preview_url_template` text,
	`cms_workspace` text,
	`reference_repos` text DEFAULT '[]' NOT NULL,
	`workflow_id` text,
	`notes` text DEFAULT '' NOT NULL,
	`use_for_new` integer DEFAULT false NOT NULL,
	`long_lived` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `environments_project` ON `environments` (`project_id`);--> statement-breakpoint
CREATE TABLE `events` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`type` text NOT NULL,
	`subject_type` text,
	`subject_id` text,
	`data` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `events_type` ON `events` (`type`,`seq`);--> statement-breakpoint
CREATE INDEX `events_subject` ON `events` (`subject_type`,`subject_id`);--> statement-breakpoint
CREATE TABLE `inbox_items` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`space_id` text,
	`title` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`recommendation` text,
	`state` text DEFAULT 'open' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `inbox_state` ON `inbox_items` (`state`);--> statement-breakpoint
CREATE TABLE `integrations` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`kind` text NOT NULL,
	`category` text NOT NULL,
	`name` text NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`capabilities` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'connected' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`repo_id` text NOT NULL,
	`name` text NOT NULL,
	`app_path` text DEFAULT '.' NOT NULL,
	`icon` text,
	`extends_id` text,
	`trackers` text DEFAULT '[]' NOT NULL,
	`status_map` text DEFAULT '{}' NOT NULL,
	`commands` text DEFAULT '{}' NOT NULL,
	`files_to_copy` text DEFAULT '[]' NOT NULL,
	`resource_limits` text DEFAULT '{}' NOT NULL,
	`ai_settings` text DEFAULT '{}' NOT NULL,
	`pr_settings` text DEFAULT '{}' NOT NULL,
	`config_location` text DEFAULT 'local' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_repo_app` ON `projects` (`repo_id`,`app_path`);--> statement-breakpoint
CREATE TABLE `queue_items` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`work_item` text,
	`instructions` text DEFAULT '' NOT NULL,
	`attachments` text DEFAULT '[]' NOT NULL,
	`project_id` text NOT NULL,
	`environment_id` text,
	`position` real NOT NULL,
	`depends_on` text DEFAULT '[]' NOT NULL,
	`start_option` text DEFAULT 'start' NOT NULL,
	`run_mode` text DEFAULT 'normal' NOT NULL,
	`decide_mode` text DEFAULT 'ask' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`space_id` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `queue_status_position` ON `queue_items` (`status`,`position`);--> statement-breakpoint
CREATE TABLE `repos` (
	`id` text PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`remote_url` text,
	`default_branch` text DEFAULT 'main' NOT NULL,
	`kind` text DEFAULT 'single' NOT NULL,
	`code_host_provider` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `repos_path_unique` ON `repos` (`path`);--> statement-breakpoint
CREATE TABLE `settings` (
	`scope` text NOT NULL,
	`scope_id` text DEFAULT '' NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`scope`, `scope_id`, `key`)
);
--> statement-breakpoint
CREATE TABLE `spaces` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`environment_id` text,
	`title` text NOT NULL,
	`ticket` text,
	`branch` text NOT NULL,
	`base` text NOT NULL,
	`stacked_on` text,
	`worktree_path` text,
	`port_start` integer,
	`status` text DEFAULT 'new' NOT NULL,
	`mode` text DEFAULT 'ai' NOT NULL,
	`run_mode` text DEFAULT 'normal' NOT NULL,
	`decide_mode` text DEFAULT 'ask' NOT NULL,
	`workflow_id` text,
	`phase` text,
	`pr` text,
	`round` integer DEFAULT 1 NOT NULL,
	`agent_provider` text,
	`model` text,
	`effort` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `spaces_project` ON `spaces` (`project_id`);--> statement-breakpoint
CREATE INDEX `spaces_status` ON `spaces` (`status`);
CREATE TABLE `dashboard_approvals` (
	`scope` text NOT NULL,
	`dashboard_id` text NOT NULL,
	`source_id` text NOT NULL,
	`hash` text NOT NULL,
	`approved_at` integer NOT NULL,
	PRIMARY KEY(`scope`, `dashboard_id`, `source_id`)
);
--> statement-breakpoint
CREATE TABLE `dashboard_history` (
	`scope` text NOT NULL,
	`dashboard_id` text NOT NULL,
	`source_id` text NOT NULL,
	`at` integer NOT NULL,
	`rows` text DEFAULT '[]' NOT NULL,
	PRIMARY KEY(`scope`, `dashboard_id`, `source_id`, `at`)
);
--> statement-breakpoint
CREATE INDEX `dashboard_history_at` ON `dashboard_history` (`at`);--> statement-breakpoint
CREATE TABLE `dashboard_sources` (
	`scope` text NOT NULL,
	`dashboard_id` text NOT NULL,
	`source_id` text NOT NULL,
	`call_key` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`rows` text DEFAULT '[]' NOT NULL,
	`truncated` integer DEFAULT false NOT NULL,
	`fetched_at` integer,
	`attempted_at` integer,
	`error` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`retry_at` integer,
	PRIMARY KEY(`scope`, `dashboard_id`, `source_id`)
);
--> statement-breakpoint
CREATE INDEX `dashboard_sources_call` ON `dashboard_sources` (`call_key`);
CREATE TABLE `code_review_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`code_review_id` text NOT NULL,
	`role` text NOT NULL,
	`text` text NOT NULL,
	`quote` text,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`code_review_id`) REFERENCES `code_reviews`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `code_review_messages_review` ON `code_review_messages` (`code_review_id`,`at`);--> statement-breakpoint
CREATE TABLE `code_review_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`code_review_id` text NOT NULL,
	`kind` text NOT NULL,
	`sha` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`verdict` text,
	`headline` text DEFAULT '' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`holds` text DEFAULT '[]' NOT NULL,
	`findings` text DEFAULT '[]' NOT NULL,
	`nits` text DEFAULT '[]' NOT NULL,
	`verified` text DEFAULT '[]' NOT NULL,
	`provider` text,
	`model` text,
	`error` text,
	`started_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`code_review_id`) REFERENCES `code_reviews`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `code_review_reports_review` ON `code_review_reports` (`code_review_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `code_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`number` integer NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`author` text DEFAULT '' NOT NULL,
	`is_draft` integer DEFAULT false NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`head` text DEFAULT '' NOT NULL,
	`base` text DEFAULT '' NOT NULL,
	`head_sha` text DEFAULT '' NOT NULL,
	`additions` integer,
	`deletions` integer,
	`changed_files` integer,
	`checks` text DEFAULT 'none' NOT NULL,
	`project_id` text,
	`source` text DEFAULT 'requested' NOT NULL,
	`requested` integer DEFAULT true NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`checkout_state` text DEFAULT 'none' NOT NULL,
	`checkout` text,
	`checkout_error` text,
	`review_draft` text,
	`posted` text,
	`allow_tests` integer DEFAULT false NOT NULL,
	`chat_session` text,
	`viewed` text DEFAULT '{}' NOT NULL,
	`pr_updated_at` integer,
	`synced_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `code_reviews_pr` ON `code_reviews` (`provider`,`owner`,`name`,`number`);
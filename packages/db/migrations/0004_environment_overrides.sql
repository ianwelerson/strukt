ALTER TABLE `environments` ADD `match_words` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `environments` ADD `feature_toggle` text;--> statement-breakpoint
ALTER TABLE `environments` ADD `branch_gone_at` integer;--> statement-breakpoint
ALTER TABLE `environments` ADD `kept_at` integer;
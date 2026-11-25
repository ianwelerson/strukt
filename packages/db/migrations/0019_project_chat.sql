DROP INDEX `home_chapters_seq`;--> statement-breakpoint
ALTER TABLE `home_chapters` ADD `project_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `home_chapters_seq` ON `home_chapters` (`project_id`,`seq`);--> statement-breakpoint
ALTER TABLE `home_actions` ADD `project_id` text DEFAULT '' NOT NULL;
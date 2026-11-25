ALTER TABLE `calls` ADD `project_id` text;--> statement-breakpoint
CREATE INDEX `calls_project` ON `calls` (`project_id`,`started_at`);
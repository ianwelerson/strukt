CREATE TABLE `ask_tabs` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`title` text NOT NULL,
	`session_id` text,
	`usage_mark` text,
	`closed_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ask_tabs_space` ON `ask_tabs` (`space_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `chapter_asks` ADD `tab_id` text REFERENCES ask_tabs(id);
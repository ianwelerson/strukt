CREATE TABLE `ai_hunk_marks` (
	`space_id` text NOT NULL,
	`hunk_id` text NOT NULL,
	`turn_id` text,
	`path` text NOT NULL,
	`mark` text NOT NULL,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`space_id`, `hunk_id`),
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`turn_id`) REFERENCES `turns`(`id`) ON UPDATE no action ON DELETE cascade
);

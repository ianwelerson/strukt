CREATE TABLE `memory_samples` (
	`at` integer PRIMARY KEY NOT NULL,
	`free` real NOT NULL,
	`swap` real NOT NULL,
	`pressure` integer NOT NULL,
	`level` text NOT NULL,
	`space_bytes` integer DEFAULT 0 NOT NULL,
	`strukt_bytes` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `space_samples` (
	`at` integer NOT NULL,
	`space_id` text NOT NULL,
	`bytes` integer NOT NULL,
	`agent_bytes` integer DEFAULT 0 NOT NULL,
	`tool_bytes` integer DEFAULT 0 NOT NULL,
	`server_bytes` integer DEFAULT 0 NOT NULL,
	`cpu` real DEFAULT 0 NOT NULL,
	PRIMARY KEY(`space_id`, `at`)
);
--> statement-breakpoint
CREATE INDEX `space_samples_at` ON `space_samples` (`at`);
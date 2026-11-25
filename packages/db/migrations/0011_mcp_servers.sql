CREATE TABLE `mcp_dismissed` (
	`key` text PRIMARY KEY NOT NULL,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`source` text NOT NULL,
	`registry_name` text,
	`transport` text NOT NULL,
	`config` text NOT NULL,
	`category` text DEFAULT 'other' NOT NULL,
	`mapping` text,
	`mapped_at` integer,
	`tools` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`confirmed_at` integer NOT NULL,
	`status` text DEFAULT 'unchecked' NOT NULL,
	`error` text,
	`checked_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);

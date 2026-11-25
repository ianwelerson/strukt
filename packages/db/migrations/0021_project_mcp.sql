CREATE TABLE `mcp_project_off` (
	`project_id` text NOT NULL,
	`server_id` text NOT NULL,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`project_id`, `server_id`)
);
--> statement-breakpoint
ALTER TABLE `mcp_servers` ADD `scope` text DEFAULT 'app' NOT NULL;--> statement-breakpoint
ALTER TABLE `mcp_servers` ADD `project_id` text;--> statement-breakpoint
ALTER TABLE `mcp_servers` ADD `repo_root` text;--> statement-breakpoint
ALTER TABLE `mcp_servers` ADD `repo_key` text;--> statement-breakpoint
ALTER TABLE `mcp_servers` ADD `definition_hash` text;--> statement-breakpoint
ALTER TABLE `mcp_servers` ADD `resources` text DEFAULT '[]' NOT NULL;
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workflows` (
	`id` text NOT NULL,
	`project_id` text,
	`name` text NOT NULL,
	`yaml` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_workflows`("id", "project_id", "name", "yaml", "created_at", "updated_at") SELECT "id", "project_id", "name", "yaml", "created_at", "updated_at" FROM `workflows`;--> statement-breakpoint
DROP TABLE `workflows`;--> statement-breakpoint
ALTER TABLE `__new_workflows` RENAME TO `workflows`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `workflows_project` ON `workflows` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workflows_scope_id` ON `workflows` (coalesce(`project_id`, ''),`id`);
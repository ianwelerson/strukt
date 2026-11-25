CREATE TABLE `dashboard_views` (
	`scope` text NOT NULL,
	`dashboard_id` text NOT NULL,
	`vars` text DEFAULT '{}' NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`scope`, `dashboard_id`)
);

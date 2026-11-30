CREATE TABLE `calendar_events` (
	`source_id` text NOT NULL,
	`uid` text NOT NULL,
	`series_uid` text,
	`start` integer NOT NULL,
	`end` integer NOT NULL,
	`all_day` integer DEFAULT false NOT NULL,
	`title` text NOT NULL,
	`location` text,
	`description` text,
	`join_url` text,
	`my_response` text DEFAULT 'accepted' NOT NULL,
	`busy` integer DEFAULT true NOT NULL,
	`cancelled` integer DEFAULT false NOT NULL,
	`attendee_count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`source_id`, `uid`),
	FOREIGN KEY (`source_id`) REFERENCES `calendar_sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_events_start` ON `calendar_events` (`start`);--> statement-breakpoint
CREATE TABLE `calendar_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`secret_ref` text,
	`host` text,
	`calendars` text DEFAULT '[]' NOT NULL,
	`last_sync_at` integer,
	`last_error` text,
	`notes` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `day_plans` (
	`date` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`entries` text DEFAULT '[]' NOT NULL,
	`based_on` text NOT NULL,
	`approved_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `focus_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`started_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	`ended_at` integer,
	`held` text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `meeting_links` (
	`meeting_key` text NOT NULL,
	`ref` text NOT NULL,
	`added_by` text DEFAULT 'you' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`meeting_key`, `ref`)
);
--> statement-breakpoint
CREATE TABLE `meeting_notes` (
	`event_uid` text PRIMARY KEY NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`drafts` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `people_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`kind` text NOT NULL,
	`author` text NOT NULL,
	`text` text NOT NULL,
	`url` text,
	`thread_ref` text,
	`at` integer NOT NULL,
	`read_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `people_messages_at` ON `people_messages` (`at`);--> statement-breakpoint
CREATE TABLE `standups` (
	`date` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`next_ref` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `today_item_state` (
	`key` text PRIMARY KEY NOT NULL,
	`snoozed_until` integer,
	`dismissed_at` integer,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `queue_items` ADD `not_before` integer;
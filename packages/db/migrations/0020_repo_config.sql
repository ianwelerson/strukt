CREATE TABLE `repo_config_seen` (
	`root` text NOT NULL,
	`path` text NOT NULL,
	`hash` text NOT NULL,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`root`, `path`)
);

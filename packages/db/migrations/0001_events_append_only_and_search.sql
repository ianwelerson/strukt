-- The event log is append-only: history is never rewritten.
CREATE TRIGGER `events_no_update` BEFORE UPDATE ON `events`
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `events_no_delete` BEFORE DELETE ON `events`
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;
--> statement-breakpoint
-- Full-text search across spaces, queue items and inbox items.
CREATE VIRTUAL TABLE `search` USING fts5(
  kind UNINDEXED,
  ref UNINDEXED,
  project UNINDEXED,
  title,
  body,
  tokenize = 'porter unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER `spaces_search_insert` AFTER INSERT ON `spaces`
BEGIN
  INSERT INTO `search` (kind, ref, project, title, body)
  VALUES ('space', new.id, new.project_id, new.title, new.branch || ' ' || coalesce(json_extract(new.ticket, '$.key'), ''));
END;
--> statement-breakpoint
CREATE TRIGGER `spaces_search_update` AFTER UPDATE OF title, branch, ticket ON `spaces`
BEGIN
  DELETE FROM `search` WHERE kind = 'space' AND ref = old.id;
  INSERT INTO `search` (kind, ref, project, title, body)
  VALUES ('space', new.id, new.project_id, new.title, new.branch || ' ' || coalesce(json_extract(new.ticket, '$.key'), ''));
END;
--> statement-breakpoint
CREATE TRIGGER `spaces_search_delete` AFTER DELETE ON `spaces`
BEGIN
  DELETE FROM `search` WHERE kind = 'space' AND ref = old.id;
END;
--> statement-breakpoint
CREATE TRIGGER `queue_search_insert` AFTER INSERT ON `queue_items`
BEGIN
  INSERT INTO `search` (kind, ref, project, title, body)
  VALUES ('queue_item', new.id, new.project_id, new.title, new.instructions);
END;
--> statement-breakpoint
CREATE TRIGGER `queue_search_update` AFTER UPDATE OF title, instructions ON `queue_items`
BEGIN
  DELETE FROM `search` WHERE kind = 'queue_item' AND ref = old.id;
  INSERT INTO `search` (kind, ref, project, title, body)
  VALUES ('queue_item', new.id, new.project_id, new.title, new.instructions);
END;
--> statement-breakpoint
CREATE TRIGGER `queue_search_delete` AFTER DELETE ON `queue_items`
BEGIN
  DELETE FROM `search` WHERE kind = 'queue_item' AND ref = old.id;
END;
--> statement-breakpoint
CREATE TRIGGER `inbox_search_insert` AFTER INSERT ON `inbox_items`
BEGIN
  INSERT INTO `search` (kind, ref, project, title, body)
  VALUES ('inbox_item', new.id, NULL, new.title, '');
END;
--> statement-breakpoint
CREATE TRIGGER `inbox_search_update` AFTER UPDATE OF title ON `inbox_items`
BEGIN
  DELETE FROM `search` WHERE kind = 'inbox_item' AND ref = old.id;
  INSERT INTO `search` (kind, ref, project, title, body)
  VALUES ('inbox_item', new.id, NULL, new.title, '');
END;
--> statement-breakpoint
CREATE TRIGGER `inbox_search_delete` AFTER DELETE ON `inbox_items`
BEGIN
  DELETE FROM `search` WHERE kind = 'inbox_item' AND ref = old.id;
END;

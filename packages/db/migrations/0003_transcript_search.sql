-- Full-text search over what you and the agent said, for finding things in old chapters.
CREATE VIRTUAL TABLE `transcript_search` USING fts5(
  space_id UNINDEXED,
  chapter_id UNINDEXED,
  text,
  content = 'transcript',
  content_rowid = 'seq',
  tokenize = 'porter unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER `transcript_search_insert` AFTER INSERT ON `transcript`
WHEN new.kind IN ('user', 'assistant')
BEGIN
  INSERT INTO `transcript_search` (rowid, space_id, chapter_id, text)
  VALUES (new.seq, new.space_id, new.chapter_id, new.text);
END;
--> statement-breakpoint
CREATE TRIGGER `transcript_search_delete` AFTER DELETE ON `transcript`
WHEN old.kind IN ('user', 'assistant')
BEGIN
  INSERT INTO `transcript_search` (`transcript_search`, rowid, space_id, chapter_id, text)
  VALUES ('delete', old.seq, old.space_id, old.chapter_id, old.text);
END;

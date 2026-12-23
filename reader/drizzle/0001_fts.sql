-- Full-text search over passages (external-content FTS5 table kept in sync by triggers).
-- Spoiler filtering is applied in queries by joining back to passages and limiting ordinal.
CREATE VIRTUAL TABLE `passages_fts` USING fts5(`text`, content='passages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TRIGGER `passages_ai` AFTER INSERT ON `passages` BEGIN
  INSERT INTO passages_fts(rowid, text) VALUES (new.id, new.text);
END;
--> statement-breakpoint
CREATE TRIGGER `passages_ad` AFTER DELETE ON `passages` BEGIN
  INSERT INTO passages_fts(passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
--> statement-breakpoint
CREATE TRIGGER `passages_au` AFTER UPDATE ON `passages` BEGIN
  INSERT INTO passages_fts(passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO passages_fts(rowid, text) VALUES (new.id, new.text);
END;
--> statement-breakpoint
-- Library search over titles and authors.
CREATE VIRTUAL TABLE `books_fts` USING fts5(`title`, `author`, content='books', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TRIGGER `books_ai` AFTER INSERT ON `books` BEGIN
  INSERT INTO books_fts(rowid, title, author) VALUES (new.id, new.title, new.author);
END;
--> statement-breakpoint
CREATE TRIGGER `books_ad` AFTER DELETE ON `books` BEGIN
  INSERT INTO books_fts(books_fts, rowid, title, author) VALUES ('delete', old.id, old.title, old.author);
END;
--> statement-breakpoint
CREATE TRIGGER `books_au` AFTER UPDATE OF title, author ON `books` BEGIN
  INSERT INTO books_fts(books_fts, rowid, title, author) VALUES ('delete', old.id, old.title, old.author);
  INSERT INTO books_fts(rowid, title, author) VALUES (new.id, new.title, new.author);
END;

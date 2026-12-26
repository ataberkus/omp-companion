// Read through a second connection so a test observes durable rows, never the companion's in-memory objects.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

export function withDatabase(dir, fn, readOnly = true) {
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'), { readOnly });
  try {
    db.exec('PRAGMA busy_timeout=5000');
    return fn(db);
  } finally { db.close(); }
}

export const savedWorkspace = dir => withDatabase(dir, db =>
  JSON.parse(db.prepare("SELECT value FROM meta WHERE key='workspace'").get().value));

export const savedMessages = (dir, id) => withDatabase(dir, db =>
  db.prepare('SELECT json FROM messages WHERE session=? ORDER BY pos').all(id).map(row => JSON.parse(row.json)));

// A comparison of JSON alone would miss a rewrite of the same bytes.
export function observeWrites(dir) {
  withDatabase(dir, db => db.exec(`
    CREATE TABLE observed_writes (target TEXT);
    CREATE TRIGGER observe_metadata AFTER UPDATE ON meta WHEN new.key='workspace'
      BEGIN INSERT INTO observed_writes VALUES ('workspace'); END;
    CREATE TRIGGER observe_metadata_insert AFTER INSERT ON meta WHEN new.key='workspace'
      BEGIN INSERT INTO observed_writes VALUES ('workspace'); END;
    CREATE TRIGGER observe_message_updates AFTER UPDATE ON messages
      BEGIN INSERT INTO observed_writes VALUES (new.session); END;
    CREATE TRIGGER observe_message_inserts AFTER INSERT ON messages
      BEGIN INSERT INTO observed_writes VALUES (new.session); END;
    CREATE TRIGGER observe_message_deletes AFTER DELETE ON messages
      BEGIN INSERT INTO observed_writes VALUES (old.session); END;
  `), false);
  return () => withDatabase(dir, db => db.prepare('SELECT DISTINCT target FROM observed_writes').all().map(row => row.target));
}

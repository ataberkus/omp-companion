// A separate SQLite lock covers startup, writes and shutdown. The OS releases it even on a crash.
// The workspace itself stays in WAL mode, so read-only tools can inspect it during a run.
import { legacyBackup } from './legacy-backup.mjs';
import { join } from 'node:path';
import { statSync, readFileSync, chmodSync } from 'node:fs';

export async function openDatabase(dataDir) {
 const Database = process.versions.bun ? (await import('bun:sqlite')).Database : (await import('node:sqlite')).DatabaseSync;
 const open = name => {
  const file = join(dataDir, name);
  const db = new Database(file);
  if (process.platform !== 'win32') chmodSync(file, 0o600);
  return db;
 };
 const guard = open('workspace.lock');
 let db;
 const close = () => { try { db?.close(); } finally { guard.close(); } };
 try {
  try { guard.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
  catch (e) { throw new Error('This workspace is already open. Quit the other companion before starting it here.', { cause:e }); }
  db = open('workspace.sqlite');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > 1) throw new Error('This workspace needs a newer companion.');
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
  const atomic = fn => {
   db.exec('BEGIN IMMEDIATE');
   try { const result = fn(); db.exec('COMMIT'); return result; }
   catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  if (!version) atomic(() => db.exec(`
   CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE transcripts(session TEXT PRIMARY KEY, state TEXT NOT NULL, edits TEXT NOT NULL, incomplete INTEGER DEFAULT 0);
   CREATE TABLE messages(session TEXT REFERENCES transcripts(session) ON DELETE CASCADE, pos INTEGER NOT NULL, id TEXT, json TEXT NOT NULL, PRIMARY KEY(session,pos)) WITHOUT ROWID;
   CREATE INDEX by_message ON messages(session,id);
   PRAGMA user_version=1;
  `));
  const get = key => db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value;
  const set = db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)');
  // v1 replaces files by rename. Include the directory so transcript-only saves are detected too.
  const stamp = () => JSON.stringify(['workspace.json','transcripts'].map(name => {
   try { const s = statSync(join(dataDir,name),{bigint:true}); return [s.ino,s.size,s.mtimeNs].join('/'); }
   catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
  }));
  const expected = stamp(), previous = get('v1'), backup = legacyBackup(dataDir);
  let proof = get('v1Contents');
  function changed() {
   throw new Error('The 1.x workspace changed after migration. Stop both versions and keep a copy of both workspaces before continuing. No files were merged.');
  }
  function checkLegacy() {
   if (stamp() !== expected) changed();
  }
  if (previous && previous !== expected) {
   if (!proof || await backup.digest() !== proof) changed();
   checkLegacy();
   set.run('v1',expected);
  }
  async function sealLegacy(cancelled) {
   if (proof || cancelled()) return;
   const digest = await backup.digest(cancelled);
   if (!digest || cancelled()) return;
   checkLegacy();
   set.run('v1Contents',digest);
   proof = digest;
  }
  let saved = get('workspace'), store;
  try {
   const original = saved ?? readFileSync(join(dataDir,'workspace.json'));
   if (!saved) backup.record('workspace.json',original);
   store = JSON.parse(original.toString());
  }
  catch (e) {
   if (e.code !== 'ENOENT') throw new Error('Cannot read workspace: '+e.message);
   store = { projects:[], sessions:[], activity:[] };
  }
  if (!saved) atomic(() => {
   checkLegacy();
   set.run('v1', expected);
   set.run('workspace', JSON.stringify(store));
   const add = db.prepare("INSERT INTO transcripts(session,state,edits) VALUES(?,'pending','[]')");
   for (const s of store.sessions) add.run(s.id);
  });
  return { db, store, atomic, close, checkLegacy, sealLegacy, recordLegacy:backup.record, saved, save: text => set.run('workspace', text) };
 } catch (e) { close(); throw e; }
}

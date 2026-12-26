// A separate SQLite lock covers startup, writes and shutdown. The OS releases it even on a crash.
// The workspace itself stays in WAL mode, so read-only tools can inspect it during a run.
import { legacyBackup } from './legacy-backup.mjs';
import { join } from 'node:path';
import { statSync, readFileSync, chmodSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

// Commits and checkpoints that flush the disk held this thread, and with it every session and request, for up to
// seconds. Commits leave the flush to a checkpoint (a crash of the companion loses nothing), and those run in a thread
// with its own connection, open only meanwhile so the files can be moved or deleted right after close.
const CHECKPOINT = `
const { parentPort, workerData } = require('node:worker_threads');
const Database = process.versions.bun ? require('bun:sqlite').Database : require('node:sqlite').DatabaseSync;
const busy = new Int32Array(workerData.busy);
parentPort.on('message', () => {
 let db;
 try { db = new Database(workerData.file); db.exec('PRAGMA synchronous=NORMAL; PRAGMA wal_checkpoint(PASSIVE)'); } catch {}
 try { db?.close(); } catch {}
 Atomics.store(busy, 0, 0); Atomics.notify(busy, 0);
 parentPort.postMessage(null);
});`;
function checkpoints(db, file) {
 const busy = new Int32Array(new SharedArrayBuffer(4));
 let worker, running, finish, timer, failed = false, closed = false;
 function fail() {
  failed = true;
  // SQLite checkpoints within commits again.
  if (!closed) db.exec('PRAGMA wal_autocheckpoint=1000');
  Atomics.store(busy, 0, 0);
  finish?.();
 }
 function start() {
  try { worker = new Worker(CHECKPOINT, { eval: true, workerData: { file, busy: busy.buffer } }); }
  catch { fail(); return; }
  worker.on('message', () => finish?.());
  worker.on('error', fail);
  worker.on('exit', () => { if (!closed) fail(); });
  worker.unref();
 }
 function checkpoint() {
  if (closed || failed) return Promise.resolve();
  return running ??= new Promise(resolve => {
   finish = () => { running = finish = undefined; resolve(); };
   Atomics.store(busy, 0, 1);
   if (!worker) start();
   if (!failed) worker.postMessage(null);
  });
 }
 return {
  checkpoint,
  // Once per second at most, however often sessions save.
  soon() { timer ??= setTimeout(() => { timer = undefined; void checkpoint(); }, 1000); timer.unref?.(); },
  close() {
   closed = true;
   clearTimeout(timer);
   Atomics.wait(busy, 0, 1, 5000);
   finish?.();
   void worker?.terminate();
  },
 };
}

export async function openDatabase(dataDir) {
 const Database = process.versions.bun ? (await import('bun:sqlite')).Database : (await import('node:sqlite')).DatabaseSync;
 const open = name => {
  const file = join(dataDir, name);
  const db = new Database(file);
  if (process.platform !== 'win32') chmodSync(file, 0o600);
  return db;
 };
 const guard = open('workspace.lock');
 let db, log;
 const close = () => { try { log?.close(); db?.close(); } finally { guard.close(); } };
 try {
  try { guard.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
  catch (e) { throw new Error('This workspace is already open. Quit the other companion before starting it here.', { cause:e }); }
  db = open('workspace.sqlite');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > 1) throw new Error('This workspace needs a newer companion.');
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0; PRAGMA foreign_keys=ON');
  log = checkpoints(db, join(dataDir, 'workspace.sqlite'));
  const atomic = fn => {
   db.exec('BEGIN IMMEDIATE');
   try { const result = fn(); db.exec('COMMIT'); log.soon(); return result; }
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
  return { db, store, atomic, close, checkpoint: log.checkpoint, checkLegacy, sealLegacy, recordLegacy:backup.record, saved, save: text => set.run('workspace', text) };
 } catch (e) { close(); throw e; }
}

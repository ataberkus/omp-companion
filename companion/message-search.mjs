// Search is a derived index. The source tables and engine histories stay authoritative.
// No directory supplied in a search request is ever opened.
import { createHash } from 'node:crypto';
import { error } from './util.mjs';
import { importMessages } from './transcript.mjs';
import { claudeTranscript } from './claude-history.mjs';
import { rolloutTranscript } from './codex-history.mjs';

const later = () => new Promise(resolve => setImmediate(resolve));
const fold = value => value.normalize('NFKC').toLowerCase();
const stamp = row => JSON.stringify([row.id, row.engine, row.updatedAt, row.size, row.count]);
const historyId = (message, index) => index + '-' + createHash('sha256').update(JSON.stringify([message.role, message.text])).digest('hex').slice(0, 20);

// The sidebar and index use the same visibility rules and the same history limits.
export async function sidebarRows(ctx) {
 const lists = await Promise.all(['listNativeSessions', 'listClaudeSessions', 'listAgySessions', 'listCodexSessions']
  .map(async name => { try { return await ctx[name]?.() || []; } catch { return []; } }));
 return lists.flat().filter(ctx.keepHistoryRow());
}

const readers = {
 omp: (ctx, row, stash) => importMessages(ctx.sessionFileParam(row.file), Infinity, stash),
 claude: (ctx, row, stash) => claudeTranscript(ctx.claudeFileParam(row.file), Infinity, Infinity, { stash }),
 codex: async (ctx, row, stash) => (await rolloutTranscript(row.file, Infinity, stash)).messages,
 agy: async (ctx, row) => (await ctx.agyTranscript(row.agySessionId || row.id, Infinity)).messages,
};

export function createMessageSearch(ctx) {
 const { db, store } = ctx;
 let started = false, closed = false, worker, queued = false, listed = false, listing;
 const native = new Map(), backlog = new Set(), failures = new Set();
 const progress = { done: 0, total: 0, damaged: 0, running: true };
 let add, remove, pending, ack, batch, complete, unindex, known, grams = false;
 function atomic(fn) {
  db.exec('SAVEPOINT search_batch');
  try { fn(); db.exec('RELEASE search_batch'); }
  catch (e) { db.exec('ROLLBACK TO search_batch; RELEASE search_batch'); throw e; }
 }
 function init() {
  db.exec(`
   CREATE TABLE IF NOT EXISTS search_sources(source TEXT PRIMARY KEY, stamp TEXT NOT NULL, marks TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS search_dirty(session TEXT NOT NULL, pos INTEGER NOT NULL, PRIMARY KEY(session,pos)) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS search_docs(source TEXT NOT NULL, pos INTEGER NOT NULL, mid TEXT NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL, folded TEXT NOT NULL, UNIQUE(source,pos));
   CREATE TRIGGER IF NOT EXISTS search_insert AFTER INSERT ON messages BEGIN
    INSERT INTO search_dirty SELECT new.session,new.pos WHERE NOT EXISTS (SELECT 1 FROM search_dirty WHERE session=new.session AND pos=new.pos);
   END;
   CREATE TRIGGER IF NOT EXISTS search_change AFTER UPDATE ON messages BEGIN
    DELETE FROM search_docs WHERE source='s:'||old.session AND pos=old.pos;
    INSERT INTO search_dirty SELECT new.session,new.pos WHERE NOT EXISTS (SELECT 1 FROM search_dirty WHERE session=new.session AND pos=new.pos);
   END;
   CREATE TRIGGER IF NOT EXISTS search_delete AFTER DELETE ON messages BEGIN
    DELETE FROM search_dirty WHERE session=old.session AND pos=old.pos;
    DELETE FROM search_docs WHERE source='s:'||old.session AND pos=old.pos;
   END;
   CREATE TRIGGER IF NOT EXISTS search_drop AFTER DELETE ON transcripts BEGIN
    DELETE FROM search_sources WHERE source='s:'||old.session;
   END;
  `);
  // FTS5's trigram tokenizer accelerates arbitrary substrings, including paths and
  // identifiers. Short queries and runtimes without the tokenizer use the text table.
  try {
   const had = db.prepare("SELECT 1 FROM sqlite_master WHERE name='search_grams'").get();
   db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS search_grams USING fts5(folded, content='search_docs', content_rowid='rowid', tokenize='trigram');
    CREATE TRIGGER IF NOT EXISTS search_add_gram AFTER INSERT ON search_docs BEGIN
     INSERT INTO search_grams(rowid,folded) VALUES(new.rowid,new.folded);
    END;
    CREATE TRIGGER IF NOT EXISTS search_drop_gram AFTER DELETE ON search_docs BEGIN
     INSERT INTO search_grams(search_grams,rowid,folded) VALUES('delete',old.rowid,old.folded);
    END;
   `);
   if (!had) db.exec("INSERT INTO search_grams(search_grams) VALUES('rebuild')");
   grams = true;
  } catch {
   db.exec('DROP TRIGGER IF EXISTS search_add_gram; DROP TRIGGER IF EXISTS search_drop_gram');
  }
  known = db.prepare('SELECT stamp FROM search_sources WHERE source=?');
  add = db.prepare('INSERT INTO search_docs(source,pos,mid,role,body,folded) VALUES(?,?,?,?,?,?)');
  remove = db.prepare('DELETE FROM search_docs WHERE source=?');
  unindex = db.prepare('DELETE FROM search_sources WHERE source=?');
  complete = db.prepare('INSERT OR REPLACE INTO search_sources VALUES(?,?,?)');
  pending = db.prepare('SELECT m.session,m.pos,m.json FROM search_dirty d CROSS JOIN messages m ON d.session=m.session AND d.pos=m.pos LIMIT 40');
  ack = db.prepare('DELETE FROM search_dirty WHERE session=? AND pos=?');
  batch = db.prepare('SELECT pos,json FROM messages WHERE session=? AND pos>=? ORDER BY pos LIMIT 40');
 }
 function put(source, i, m, mid) {
  if (m.control || typeof m.text !== 'string' || !m.text || !mid) return;
  add.run(source, i, String(mid), m.role || 'assistant', m.text, fold(m.text));
 }
 function forget(source) {
  backlog.delete(source); failures.delete(source);
  remove.run(source); unindex.run(source);
 }
 function purgeDeleted() {
  if (closed || !started) return;
  const keep = ctx.keepHistoryRow();
  for (const [file, row] of native) if (!keep(row)) { native.delete(file); forget('f:' + file); }
  for (const { source, marks } of db.prepare("SELECT source,marks FROM search_sources WHERE source LIKE 'f:%'").all()) {
   if (!keep(JSON.parse(marks))) forget(source);
  }
 }
 function historyRows(rows) {
  if (closed || !started) return;
  const current = new Set(rows.map(row => row.file));
  for (const file of native.keys()) if (!current.has(file)) native.delete(file);
  for (const { source } of db.prepare("SELECT source FROM search_sources WHERE source LIKE 'f:%'").all()) {
   if (!current.has(source.slice(2))) forget(source);
  }
  for (const row of rows) {
   const source = 'f:' + row.file;
   native.set(row.file, row);
   if (known.get(source)?.stamp !== stamp(row)) backlog.add(source);
  }
  listed = true;
  schedule();
 }
 function report() {
  progress.total = store.sessions.filter(s => !s.deleted).length + native.size;
  progress.done = Math.max(0, progress.total - backlog.size);
  progress.damaged = failures.size;
  progress.running = !!worker || !listed || !!backlog.size || ctx.migration.done < ctx.migration.total;
  return { ...progress };
 }
 async function index(source) {
  const target = source.slice(2), panel = source.startsWith('s:'), row = panel ? null : native.get(target);
  if (!panel && !row) return;
  const version = panel ? '1' : stamp(row);
  const marks = row ? { file: row.file, engine: row.engine, id: row.id, codexThreadId: row.codexThreadId, agySessionId: row.agySessionId } : {};
  const valid = () => !closed && (panel ? store.sessions.some(s => s.id === target && !s.deleted) : native.has(target) && stamp(native.get(target)) === version && ctx.keepHistoryRow()(row));
  if (!valid()) return;
  // An incomplete stamp makes interrupted indexing restartable.
  atomic(() => { remove.run(source); complete.run(source, '', JSON.stringify(marks)); });
  if (panel) {
   let pos = 0;
   while (valid()) {
    const items = batch.all(target, pos);
    if (!items.length) break;
    atomic(() => {
     for (const { pos, json } of items) {
      const m = JSON.parse(json);
      put(source, pos, m, m.id);
      ack.run(target, pos);
     }
    });
    pos = items.at(-1).pos + 1;
    await later();
   }
  } else {
   const messages = await readers[row.engine || 'omp'](ctx, row);
   for (let i = 0; valid() && i < messages.length; i += 40) {
    atomic(() => {
     for (let j = i; j < Math.min(i + 40, messages.length); j++) put(source, j, messages[j], historyId(messages[j], j));
    });
    await later();
   }
  }
  if (valid()) complete.run(source, version, JSON.stringify(marks));
 }
 const removeOne = () => db.prepare('DELETE FROM search_docs WHERE source=? AND pos=?');
 async function run() {
  const drop = removeOne();
  while (!closed) {
   queued = false;
   const next = backlog.values().next().value;
   if (next) {
    try { await index(next); failures.delete(next); }
    catch { failures.add(next); }
    backlog.delete(next);
   } else {
    const dirty = pending.all();
    if (!dirty.length) break;
    atomic(() => {
     for (const { session, pos, json } of dirty) {
      const m = JSON.parse(json);
      drop.run('s:' + session, pos);
      put('s:' + session, pos, m, m.id);
      ack.run(session, pos);
     }
    });
   }
   await later();
  }
 }
 function schedule() {
  if (closed || !started) return;
  if (worker) { queued = true; return; }
  worker = later().then(() => closed ? undefined : run()).catch(() => {
   console.error('Message indexing paused. Check available disk space.');
  }).finally(() => { worker = null; if (queued) schedule(); });
 }
 function start() {
  if (started || closed) return;
  init(); started = true;
  if (ctx.migration.done < ctx.migration.total) void ctx.migrate().catch(() => { failures.add('migration'); });
  purgeDeleted();
  for (const s of store.sessions) if (!s.deleted && !known.get('s:' + s.id)?.stamp) backlog.add('s:' + s.id);
  schedule();
  listing = sidebarRows(ctx).then(historyRows).catch(() => { listed = true; });
 }
 async function search(query, limit, offset) {
  start();
  if (!backlog.size && !worker && pending.get()) schedule();
  const text = fold(query), results = [];
  if (!text) return { results, hasMore: false, progress: report() };
  const sessions = new Map(store.sessions.filter(s => !s.deleted && !s._deleting && !s.hidden && !s.worktreeRemoved).map(s => [s.id, s]));
  const keep = ctx.keepHistoryRow(), take = grams && [...text].length >= 3;
  const statement = take
   ? db.prepare('SELECT d.rowid,d.* FROM search_grams g JOIN search_docs d ON d.rowid=g.rowid WHERE search_grams MATCH ? AND g.rowid<? ORDER BY g.rowid DESC LIMIT 80')
   : db.prepare('SELECT rowid,* FROM search_docs WHERE rowid<? ORDER BY rowid DESC LIMIT 80');
  let before = Number.MAX_SAFE_INTEGER;
  while (!closed) {
   const rows = take ? statement.all('"' + text.replaceAll('"', '""') + '"', before) : statement.all(before);
   for (const r of rows) {
    const at = r.folded.indexOf(text);
    if (at < 0) continue;
    const key = r.source.slice(2), panel = r.source.startsWith('s:');
    const s = panel ? sessions.get(key) : native.get(key);
    if (!s || s.deleted || !panel && (!keep(s) || sessions.has(s.managedId))) continue;
    if (offset > 0) { offset--; continue; }
    if (results.length >= limit) return { results, hasMore: true, progress: report() };
    const snippet = (at > 55 ? '…' : '') + r.body.slice(Math.max(0, at - 55), at + text.length + 100) + (at + text.length + 100 < r.body.length ? '…' : '');
    results.push({ ...(panel ? { sessionId: key } : { file: key }), title: s.title, engine: s.engine || 'omp', role: r.role, index: r.pos, messageId: r.mid, snippet });
   }
   if (rows.length < 80) break;
   before = rows.at(-1).rowid;
   await later();
  }
  return { results, hasMore: false, progress: report() };
 }
 async function history(file, cursor, limit) {
  start();
  if (!listed) await listing;
  const row = native.get(file);
  if (!row || !ctx.keepHistoryRow()(row)) throw error('Conversation no longer listed.', 404);
  const messages = await readers[row.engine || 'omp'](ctx, row, ctx.stashImages);
  if (!ctx.keepHistoryRow()(row)) throw error('Conversation deleted.', 410);
  const mid = cursor.before || cursor.after || cursor.around;
  const at = Number(mid?.split('-')[0]);
  if (!Number.isSafeInteger(at) || !messages[at] || historyId(messages[at], at) !== mid) throw error('Message changed. Search again.', 409);
  const startAt = cursor.before ? Math.max(0, at - limit) : cursor.after ? at + 1 : Math.max(0, at - Math.floor(limit / 2));
  const end = cursor.before ? at : Math.min(messages.length, startAt + limit);
  const page = messages.slice(startAt, end).map((m, i) => ({ ...m, id: historyId(m, i + startAt) }));
  return { ...row, id: row.id || row.agySessionId, engine: row.engine || 'omp', searchWindow: true, messages: page, hasMore: startAt > 0, hasNewer: end < messages.length, historyIncomplete: false };
 }
 return { start, historyRows, schedule, purgeDeleted, search, history, close() { closed = true; } };
}

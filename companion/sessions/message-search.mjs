// Search is a derived index. The source tables and engine histories stay authoritative.
// No directory supplied in a search request is ever opened.
import { createHash } from 'node:crypto';
import { error } from '../core/util.mjs';
import { importMessages } from './transcript.mjs';
import { claudeTranscript } from '../claude/claude-history.mjs';
import { rolloutTranscript, scanRollout } from '../codex/codex-history.mjs';

const later = () => new Promise(resolve => setImmediate(resolve));
// Indexing shares the thread and the database with sessions and HTTP. It writes for up to SLICE ms, then leaves the
// thread alone for three times as long.
const SLICE = 8;
const pause = ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); });
const fold = value => value.normalize('NFKC').toLowerCase();
// Rebuild indexes made with flat OMP branches or just the Codex tail.
function stamp(row) {
 const fields = [row.id, row.engine, row.updatedAt, row.size, null];
 if (!row.engine || row.engine === 'omp' || row.engine === 'codex') fields.push(2);
 return JSON.stringify(fields);
}
// Position 4 was the message count, which is unknown until each file is counted again after a start: comparing it
// indexed every Codex file twice per start.
function indexedAs(saved, row) {
 if (!saved) return false;
 const fields = JSON.parse(saved);
 fields[4] = null;
 return JSON.stringify(fields) === stamp(row);
}
const historyId = (message, index) => index + '-' + createHash('sha256').update(JSON.stringify([message.role, message.text])).digest('hex').slice(0, 20);

// The sidebar and index use the same visibility rules and the same history limits.
export async function sidebarRows(ctx) {
 const lists = await Promise.all(['listNativeSessions', 'listClaudeSessions', 'listAgySessions', 'listCodexSessions']
  .map(async name => { try { return await ctx[name]?.() || []; } catch { return []; } }));
 return lists.flat().filter(ctx.keepHistoryRow());
}

const readers = {
 omp: (ctx, row, stash, info) => importMessages(ctx.sessionFileParam(row.file), Infinity, stash, info),
 claude: (ctx, row, stash) => claudeTranscript(ctx.claudeFileParam(row.file), Infinity, Infinity, { stash }),
 agy: async (ctx, row) => (await ctx.agyTranscript(row.agySessionId || row.id, Infinity)).messages,
};

export function createMessageSearch(ctx) {
 const { db, store } = ctx;
 let started = false, closed = false, cooling = false, synced = 0, worker, queued = false, listed = false, listing;
 const native = new Map(), backlog = new Set(), failures = new Map(), due = new Map();
 const progress = { done: 0, total: 0, damaged: 0, running: true };
 let add, addOffset, setResult, offsets, offsetAt, docAt, dropAt, tail, remove, pending, ack, batch, complete, unindex, known, grams = false;
 function atomic(fn) {
  db.exec('SAVEPOINT search_batch');
  try { fn(); db.exec('RELEASE search_batch'); }
  catch (e) { db.exec('ROLLBACK TO search_batch; RELEASE search_batch'); throw e; }
 }
 // Waiting for each checkpoint lets the log start over instead of growing with every slice.
 async function rest(from) {
  await pause(Math.min(1000, Math.max(1, (performance.now() - from) * 3)));
  if (!closed && performance.now() - synced > 1000) { await ctx.checkpoint?.(); synced = performance.now(); }
 }
 // Writes items from i on for one slice and returns where it stopped.
 function slice(items, i, fn) {
  const from = performance.now();
  atomic(() => { do fn(items[i++]); while (i < items.length && performance.now() - from < SLICE); });
  return i;
 }
 async function each(items, valid, fn) {
  for (let i = 0; i < items.length && valid();) {
   const from = performance.now();
   i = slice(items, i, fn);
   await rest(from);
  }
 }
 function init() {
  db.exec(`
   CREATE TABLE IF NOT EXISTS search_sources(source TEXT PRIMARY KEY, stamp TEXT NOT NULL, marks TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS search_dirty(session TEXT NOT NULL, pos INTEGER NOT NULL, PRIMARY KEY(session,pos)) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS search_docs(source TEXT NOT NULL, pos INTEGER NOT NULL, mid TEXT NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL, folded TEXT NOT NULL, UNIQUE(source,pos));
   CREATE TABLE IF NOT EXISTS search_rollout(
    source TEXT NOT NULL, pos INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, resultStart INTEGER, resultEnd INTEGER,
    PRIMARY KEY(source,pos), FOREIGN KEY(source,pos) REFERENCES search_docs(source,pos) ON DELETE CASCADE
   ) WITHOUT ROWID;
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
  addOffset = db.prepare('INSERT INTO search_rollout VALUES(?,?,?,?,?,?)');
  offsets = db.prepare('SELECT r.*,d.mid FROM search_rollout r JOIN search_docs d USING(source,pos) WHERE r.source=? AND r.pos>=? AND r.pos<=? ORDER BY r.pos');
  offsetAt = db.prepare('SELECT r.*,d.mid FROM search_rollout r JOIN search_docs d USING(source,pos) WHERE r.source=? AND r.pos=?');
  setResult = db.prepare('UPDATE search_rollout SET resultStart=?,resultEnd=? WHERE source=? AND pos=?');
  docAt = db.prepare('SELECT mid,role,body FROM search_docs WHERE source=? AND pos=?');
  dropAt = db.prepare('DELETE FROM search_docs WHERE source=? AND pos=?');
  tail = db.prepare('SELECT pos FROM search_docs WHERE source=? AND pos>=? LIMIT 200');
  remove = db.prepare('DELETE FROM search_docs WHERE source=?');
  unindex = db.prepare('DELETE FROM search_sources WHERE source=?');
  complete = db.prepare('INSERT OR REPLACE INTO search_sources VALUES(?,?,?)');
  pending = db.prepare('SELECT m.session,m.pos,m.json FROM search_dirty d CROSS JOIN messages m ON d.session=m.session AND d.pos=m.pos LIMIT 40');
  ack = db.prepare('DELETE FROM search_dirty WHERE session=? AND pos=?');
  batch = db.prepare('SELECT pos,json FROM messages WHERE session=? AND pos>=? ORDER BY pos LIMIT 40');
 }
 // A grown file is read again from its start, but only rows that differ are written.
 function put(source, i, m, mid) {
  const skip = m.control || typeof m.text !== 'string' || !m.text || !mid, role = m.role || 'assistant', old = docAt.get(source, i);
  if (old && !skip && old.mid === String(mid) && old.role === role && old.body === m.text) return;
  if (old) dropAt.run(source, i);
  if (!skip) add.run(source, i, String(mid), role, m.text, fold(m.text));
 }
 function indexMessage(session, pos, json) {
  const m = JSON.parse(json);
  put('s:' + session, pos, m, m.id);
  ack.run(session, pos);
 }
 function putRollout(source, { pos, message, start, end, resultStart, resultEnd }) {
  const mid = historyId(message, pos), old = offsetAt.get(source, pos);
  if (old && old.start === start && old.end === end) {
   // The call of an earlier pass already has the result this pass reaches later.
   if (resultStart == null && old.resultStart != null) return;
   if (old.mid === mid) {
    if (resultStart != null && old.resultStart !== resultStart) setResult.run(resultStart, resultEnd, source, pos);
    return;
   }
  }
  dropAt.run(source, pos);
  put(source, pos, message, mid);
  addOffset.run(source, pos, start, end, resultStart ?? null, resultEnd ?? null);
 }
 async function drain(source, from, valid) {
  for (let rows; valid() && (rows = tail.all(source, from)).length;) await each(rows, valid, r => dropAt.run(source, r.pos));
 }
 function forget(source) {
  backlog.delete(source); failures.delete(source); due.delete(source);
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
 const panelSessions = () => new Map(store.sessions.filter(s => !s.deleted && !s._deleting && !s.hidden && !s.worktreeRemoved).map(s => [s.id, s]));
 function historyRows(rows) {
  if (closed || !started) return;
  const current = new Set(rows.map(row => row.file));
  for (const file of native.keys()) if (!current.has(file)) native.delete(file);
  // An engine whose list came back empty may only have failed to answer: its index is kept, and hidden meanwhile.
  const listedEngines = new Set(rows.map(row => row.engine));
  for (const { source, marks } of db.prepare("SELECT source,marks FROM search_sources WHERE source LIKE 'f:%'").all()) {
   if (!current.has(source.slice(2)) && listedEngines.has(JSON.parse(marks).engine)) backlog.add(source);
  }
  const own = panelSessions(), now = Date.now();
  for (const row of rows) {
   const source = 'f:' + row.file;
   native.set(row.file, row);
   // A panel session is found by its own messages; its file's copy never shows.
   if (own.has(row.managedId) || indexedAs(known.get(source)?.stamp, row)) continue;
   // A damaged file fails again until it changes. Try it again now and then, in case the read failed.
   const failed = failures.get(source);
   if (!(failed?.stamp === stamp(row) && failed.until > now)) backlog.add(source);
  }
  listed = true;
  schedule();
 }
 function report() {
  progress.total = store.sessions.filter(s => !s.deleted).length + native.size;
  progress.done = Math.max(0, progress.total - backlog.size);
  progress.damaged = failures.size;
  progress.running = !!worker && !cooling || !listed || !!backlog.size && !worker || ctx.migration.done < ctx.migration.total;
  return { ...progress };
 }
 async function index(source) {
  const target = source.slice(2), panel = source.startsWith('s:'), row = panel ? null : native.get(target);
  if (!panel && !row) {
   // No longer listed. Its rows go in slices too: one delete of a long conversation held the thread for seconds.
   const gone = () => !closed && !native.has(target);
   await drain(source, 0, gone);
   if (gone()) unindex.run(source);
   return;
  }
  const version = panel ? '1' : stamp(row);
  const marks = row ? { file: row.file, engine: row.engine, id: row.id, codexThreadId: row.codexThreadId, agySessionId: row.agySessionId } : {};
  let kept = true;
  const valid = () => kept &&= !closed && (panel ? store.sessions.some(s => s.id === target && !s.deleted) : native.has(target) && ctx.keepHistoryRow()(row));
  if (!valid()) return;
  // An incomplete stamp makes interrupted indexing restartable.
  // A file that grows meanwhile keeps the stamp it started with and is queued again.
  complete.run(source, '', JSON.stringify(marks));
  let end = 0;
  if (panel) {
   while (valid()) {
    // Rows left over are read again: a message can change during the rest.
    const from = performance.now(), items = batch.all(target, end);
    if (!items.length) break;
    end = items[slice(items, 0, ({ pos, json }) => indexMessage(target, pos, json)) - 1].pos + 1;
    await rest(from);
   }
  } else if (row.engine === 'codex') {
   const scan = await scanRollout(row.file, { valid, onBatch: items => each(items, valid, item => putRollout(source, item)) });
   if (valid() && scan.historyIncomplete) throw new Error('Incomplete Codex history.');
   end = scan.total;
  } else {
   const info = {};
   const messages = await readers[row.engine || 'omp'](ctx, row, undefined, info);
   await each([...messages.entries()], valid, ([pos, m]) => put(source, pos, m, historyId(m, pos)));
   if (valid() && info.historyIncomplete) throw new Error('Incomplete OMP history.');
   end = messages.length;
  }
  await drain(source, end, valid);
  if (valid()) complete.run(source, version, JSON.stringify(marks));
 }
 async function run() {
  while (!closed) {
   queued = cooling = false;
   const from = performance.now(), now = Date.now();
   let next;
   for (const source of backlog) if (!(due.get(source) > now)) { next = source; break; }
   if (next) {
    const file = next.startsWith('f:') && next.slice(2), before = file && native.get(file);
    try { await index(next); failures.delete(next); }
    catch { failures.set(next, { stamp: before && stamp(before), until: Date.now() + 300000 }); }
    backlog.delete(next);
    // A session at work in a terminal changes its file on every listing: a long one waits longer for its next pass.
    if (file) due.set(next, Date.now() + Math.min(600000, (performance.now() - from) * 5));
    // A sidebar refresh can queue a newer size while this file is still being
    // scanned. The Set held only one copy of the key, so preserve the new work.
    if (before && native.has(file) && stamp(native.get(file)) !== stamp(before)) backlog.add(next);
   } else {
    const dirty = pending.all();
    if (dirty.length) {
     slice(dirty, 0, ({ session, pos, json }) => indexMessage(session, pos, json));
     await rest(from);
    }
    else if (backlog.size) {
     const wait = Math.min(...[...backlog].map(source => due.get(source))) - now;
     cooling = wait > 5000;
     await pause(Math.min(1000, wait));
    }
    else break;
   }
  }
 }
 function schedule() {
  if (closed || !started) return;
  if (worker) { queued = true; return; }
  worker = later().then(() => closed ? undefined : run()).catch(() => {
   console.error('Message indexing paused. Check available disk space.');
  }).finally(() => { worker = null; cooling = false; if (queued) schedule(); });
 }
 function start() {
  if (started || closed) return;
  init(); started = true;
  if (ctx.migration.done < ctx.migration.total) void ctx.migrate().catch(() => { failures.set('migration', ''); });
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
  const sessions = panelSessions();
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
 // Read only the requested cards, the cursor (also for before/after) and any
 // matching tool results. Non-message records between them can span many MiB.
 async function rolloutPage(row, at, mid, from, to) {
  const source = 'f:' + row.file, first = Math.min(at, from), last = Math.max(at + 1, to);
  const rows = offsets.all(source, first, last);
  const changed = () => error('Message changed. Search again.', 409);
  if (rows[at - first]?.mid !== mid) throw changed();
  const hasNewer = rows.at(-1).pos >= to;
  if (rows.at(-1).pos === last) rows.pop();
  const spans = [];
  for (const r of rows) {
   spans.push({ start: r.start, end: r.end });
   if (r.resultStart != null) spans.push({ start: r.resultStart, end: r.resultEnd });
  }
  const ranges = [];
  for (const span of spans.sort((a,b) => a.start - b.start)) {
   if (ranges.at(-1)?.end === span.start) ranges.at(-1).end = span.end;
   else ranges.push(span);
  }
  const scan = await rolloutTranscript(row.file, Infinity, ctx.stashImages, ranges).catch(() => { throw changed(); });
  if (!ctx.keepHistoryRow()(row)) throw error('Conversation deleted.', 410);
  if (scan.historyIncomplete || scan.messages.length !== rows.length ||
      rows.some((r, i) => r.pos !== first + i || historyId(scan.messages[i], r.pos) !== r.mid)) throw changed();
  const messages = scan.messages.slice(from - first, to - first).map((m, i) => ({ ...m, id: rows[from - first + i].mid }));
  return { messages, hasMore: from > 0, hasNewer, historyIncomplete: !known.get(source)?.stamp };
 }
 async function history(file, cursor, limit) {
  start();
  if (!listed) await listing;
  const row = native.get(file);
  if (!row || !ctx.keepHistoryRow()(row)) throw error('Conversation no longer listed.', 404);
  const mid = cursor.before || cursor.after || cursor.around;
  const at = Number(mid?.split('-')[0]);
  if (!Number.isSafeInteger(at) || at < 0) throw error('Message changed. Search again.', 409);
  const startAt = cursor.before ? Math.max(0, at - limit) : cursor.after ? at + 1 : Math.max(0, at - Math.floor(limit / 2));
  const end = cursor.before ? at : startAt + limit;
  const view = { ...row, id: row.id || row.agySessionId, engine: row.engine || 'omp', searchWindow: true };
  if (row.engine === 'codex') return { ...view, ...await rolloutPage(row, at, mid, startAt, end) };
  const info = {};
  const messages = await readers[view.engine](ctx, row, ctx.stashImages, info);
  if (!ctx.keepHistoryRow()(row)) throw error('Conversation deleted.', 410);
  if (!messages[at] || historyId(messages[at], at) !== mid) throw error('Message changed. Search again.', 409);
  const page = messages.slice(startAt, end).map((m, i) => ({ ...m, id: historyId(m, i + startAt) }));
  return { ...view, messages: page, hasMore: startAt > 0, hasNewer: end < messages.length, historyIncomplete: !!info.historyIncomplete };
 }
 return { start, historyRows, schedule, purgeDeleted, search, history, close() { closed = true; } };
}

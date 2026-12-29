// Antigravity CLI sessions open outside the panel: an `agy` running in a terminal.
// Watches ~/.gemini/antigravity-cli/presence/*.lock and conversation_summaries.db (not_fully_idle) alongside running
// `agy` OS processes so the dashboard shows terminal agy sessions as working or idle, syncs terminal turns back into
// panel sessions, sends push notifications (`agy-done`) when a terminal turn finishes, and lets the user take over.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { agyAppDir } from './agy-cli.mjs';
import { agySummary, agyTranscript } from './agy-history.mjs';
import { now } from '../core/util.mjs';
import { DONE_MIN_MS, windowsProcesses, unixProcesses, closeProcess, liveLoop, changeFeed, takeoverBook } from '../cli/cli-live-common.mjs';

const WIN = process.platform === 'win32';
const base = p => String(p || '').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat)$/i, '');

export function createAgyLive(ctx) {
 const { options = {} } = ctx;
 const root = options.agyAppDir ? path.resolve(options.agyAppDir) : options.ompSessionsDir ? '' : agyAppDir();
 const presenceDir = () => (root ? path.join(root, 'presence') : '');
 const book = takeoverBook();
 const takeovers = book.pending;
 const taken = book.taken;
 const feed = changeFeed('Antigravity live');
 const busySince = new Map(); // id -> timestamp when working started
 let live = new Map();

 const ownPids = () => {
  const set = new Set();
  for (const r of ctx.runners?.values?.() || []) {
   const p = r?.pid;
   if (Number.isInteger(p)) set.add(p);
  }
  return set;
 };

 const panelOf = id =>
  ctx.store?.sessions.find(s => s.engine === 'agy' && s.agySessionId === id && !s.hidden) ||
  ctx.store?.sessions.find(s => s.engine === 'agy' && s.agySessionId === id);

 function view(id) {
  const r = live.get(id);
  if (!r) return null;
  const t = takeovers.get(id);
  return {
   agySessionId: id,
   file: r.file,
   cwd: r.cwd,
   title: r.title,
   status: r.status,
   pid: r.pid,
   updatedAt: r.updatedAt,
   ...(t ? { takeover: t.when, ...(t.error ? { takeoverError: t.error } : {}) } : {}),
  };
 }

 async function readActiveLocks() {
  const dir = presenceDir();
  if (!dir) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const e of entries) {
   if (!e.isFile() || !e.name.endsWith('.lock')) continue;
   const id = e.name.slice(0, -5);
   const st = await fs.stat(path.join(dir, e.name)).catch(() => null);
   if (!st) continue;
   // Recent lock file (touched within 10 minutes) indicates a potentially active session.
   if (Date.now() - st.mtimeMs > 10 * 60_000) continue;
   out.push({ id, mtimeMs: st.mtimeMs });
  }
  return out;
 }

async function agyProcesses() {
 const list = WIN ? await windowsProcesses() : await unixProcesses();
 if (!list) return [];
 const mine = ownPids();
 return list.filter(p => base(p.name || p.cmd) === 'agy' && !mine.has(p.pid) && !/\bacp\b/i.test(p.cmd || ''));
}

 async function notifyDone(id, rec) {
  if (!ctx.push) return;
  const s = panelOf(id);
  ctx.push.notify({
   sessionId: s?.id || id,
   title: rec?.title || s?.title || 'Antigravity CLI session',
   kind: 'agy-done',
   detail: '',
   extra: { agySessionId: id, file: rec?.file || '' },
  });
 }

 async function syncAgySession(s) {
  if (!s || s.engine !== 'agy' || !s.agySessionId) return false;
  const dir = root || agyAppDir();
  const sum = await agySummary(s.agySessionId, dir).catch(() => null);
  if (!sum) return false;
  const stamp = `${sum.last_modified_time}:${sum.step_count}`;
  if (s._agySeen === stamp) return false;
  const tr = await agyTranscript(s.agySessionId, 150, dir, ctx.stashImages).catch(() => null);
  if (!tr) return false;
  s._agySeen = stamp;
  // Compared by the conversation's full message count: the transcript returned is the newest part only.
  const total = tr.total ?? tr.messages?.length ?? 0;
  if (tr.messages?.length && (!s.messages?.length || total > (s._agyTotal ?? s.messages.length))) {
   s.messages = tr.messages;
   s._agyTotal = total;
  }
  if (tr.title && !s.renamed && tr.title !== 'Antigravity CLI session') {
   s.title = tr.title.slice(0, 120);
  }
  // The plan a terminal turn set: replaces the panel's list only when it is not the plan the panel already took from agy
  // (runner.mjs agyFrame), so reading the same conversation again keeps a panel edit. A newer plan supersedes that edit,
  // which agy is then no longer told of.
  const plan = tr.todos ? JSON.stringify(tr.todos) : '';
  if (plan && plan !== s.agyTodosSeen) {
   s.todos = tr.todos;
   s.agyTodosSeen = plan;
   delete s.agyTodoReminder;
  }
  if (tr.updatedAt && !(s.updatedAt >= tr.updatedAt)) s.updatedAt = tr.updatedAt;
  return true;
 }

async function scan() {
 if (!root) return false;
 const locks = await readActiveLocks();
 const procs = locks.length ? await agyProcesses() : [];
 const next = new Map();
 if (procs.length && locks.length) {
  for (const lk of locks) {
   const sum = await agySummary(lk.id, root).catch(() => null);
    if (!sum) continue;
    const status = sum.not_fully_idle ? 'working' : 'idle';
    const file = path.join(root, 'conversations', `${lk.id}.db`);
    const tr = await agyTranscript(lk.id, 1, root).catch(() => null);
    const rec = {
     id: lk.id,
     file,
     cwd: tr?.cwd || '',
     title: sum.title || tr?.title || 'Antigravity CLI session',
     status,
     pid: procs[0]?.pid || 0,
     updatedAt: tr?.updatedAt || new Date(lk.mtimeMs).toISOString(),
    };
    const prev = live.get(lk.id);
    if (status === 'working' && !busySince.has(lk.id)) busySince.set(lk.id, Date.now());
    if (prev?.status === 'working' && status === 'idle') {
     const started = busySince.get(lk.id) || 0;
     busySince.delete(lk.id);
     if (Date.now() - started >= DONE_MIN_MS) void notifyDone(lk.id, rec);
     const t = takeovers.get(lk.id);
     if (t?.when === 'idle') void takeNow(lk.id, file, true);
    }
    next.set(lk.id, rec);
    const panel = panelOf(lk.id);
    if (panel && !ctx.runners?.get(panel.id)?.alive) {
     void syncAgySession(panel).then(changed => { if (changed) ctx.scheduleSave?.(panel); }).catch(() => {});
    }
   }
  }
  const changed = next.size !== live.size || [...next.entries()].some(([k, v]) => {
   const p = live.get(k);
   return !p || p.status !== v.status || p.updatedAt !== v.updatedAt;
  });
  live = next;
  if (changed) bump();
  return changed;
 }

 function markPanel() {
  for (const s of ctx.store?.sessions || []) {
   if (s.engine !== 'agy' || !s.agySessionId) {
    if (s._agyLive) delete s._agyLive;
    continue;
   }
   const v = view(s.agySessionId);
   const runningHere = !!ctx.runners?.get(s.id)?.alive;
   if (!v) {
    if (s._agyLive) delete s._agyLive;
    continue;
   }
   const next = { ...v, ...(runningHere ? { conflict: true } : {}) };
   if (JSON.stringify(s._agyLive) !== JSON.stringify(next)) s._agyLive = next;
  }
 }

 function bump() {
  markPanel();
  feed.update([[...live.keys()].sort().map(id => [id, view(id)]), [...taken.entries()]]);
 }

 async function takeNow(id, file, auto = false) {
  const rec = live.get(id);
  if (rec?.pid) await closeProcess(rec.pid).catch(() => {});
  takeovers.delete(id);
  try {
   if (ctx.openAgyInPanel) {
    const { s } = await ctx.openAgyInPanel(id, { takeover: { pid: rec?.pid, cut: auto && rec?.status === 'working' } });
    taken.set(id, { sessionId: s.id, at: now() });
   }
  } catch (e) {
   if (auto) takeovers.set(id, { when: 'idle', error: e.message });
   else throw e;
  }
  bump();
 }

 async function takeover(id, when = 'now') {
  const rec = live.get(id);
  if (rec && rec.status === 'working' && when === 'idle') {
   takeovers.set(id, { when: 'idle' });
   bump();
   return { pending: true, agySessionId: id };
  }
  await takeNow(id, rec?.file || '', false);
  return { pending: false, agySessionId: id, session: panelOf(id) };
 }

 async function cancelTakeover(id) {
  takeovers.delete(id);
  bump();
  return { ok: true };
 }

 const loop = liveLoop({ name: 'Antigravity live', dir: presenceDir, scan });

 return {
  agyLive: {
   start: () => loop.start(),
   stop: () => { loop.stop(); feed.clear(); },
   tick: () => loop.tick(),
   all: () => ({ rev: feed.rev(), sessions: Object.fromEntries([...live.keys()].map(id => [id, view(id)])), taken: Object.fromEntries(taken.entries()) }),
   of: id => view(id),
   terminalHolds: id => live.has(id),
   takeover,
   cancelTakeover,
  },
  syncAgySession,
 };
}

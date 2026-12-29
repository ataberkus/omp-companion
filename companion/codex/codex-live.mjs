// Codex CLI sessions open outside the panel: a `codex` running in a terminal (the TUI, `codex resume`, `codex exec`).
// Codex keeps no presence file, so a thread counts as open in a terminal while a codex process that is not the
// companion's own runs, and the thread is the one that process resumed (`codex resume <id>`), else the newest thread
// updated since it started in its folder. Its rollout file says whether a turn is running (the last task_started has no
// task_complete or turn_aborted after it). The dashboard shows such threads as working or idle, panel sessions on them
// are read back when the terminal changed them, a push (`codex-done`) says when a long terminal turn finished, and
// Take over closes the terminal's codex and opens the thread in the panel.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { readlink } from 'node:fs/promises';
import { codexHome, CODEX_CLIENT, CODEX_ENHANCE_CLIENT } from './codex-cli.mjs';
import { codexStateDb } from './codex-history.mjs';
import { now, samePath } from '../core/util.mjs';
import { DONE_MIN_MS, windowsProcesses, unixProcesses, linuxArgv, closeProcess, liveLoop, changeFeed, takeoverBook, startMs } from '../cli/cli-live-common.mjs';

const WIN = process.platform === 'win32';
const RECENT_MS = 6 * 3600_000;
const IDLE_PS_MS = 10_000;
const str = v => typeof v === 'string' ? v : '';
const UUID = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;

// A command line that is a codex session in a terminal: the codex binary or npm's codex.js, not an app-server (the
// companion's own, an editor's), MCP server, login or other one-off subcommand.
export function codexTerminalArgs(cmd) {
 const parts = String(cmd || '').trim().split(/\s+/);
 const i = parts.findIndex(p => /(^|[\\/])codex(\.exe|\.cmd|\.js)?$/i.test(p) || /[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js$/i.test(p));
 if (i < 0) return null;
 const rest = parts.slice(i + 1);
 const sub = rest.find(a => !a.startsWith('-'));
 if (sub && /^(app-server|mcp|mcp-server|login|logout|update|doctor|completion|sandbox|debug|apply|cloud|features|help|proto|responses-api-proxy|stdio-to-uds|generate-ts|generate-json-schema)$/.test(sub)) return null;
 if (rest.some(a => /^--(version|help)$|^-V$|^-h$/.test(a))) return null;
 const r = rest.indexOf('resume');
 const id = r >= 0 ? (rest.slice(r + 1).find(a => UUID.test(a)) || '').match(UUID)?.[1] || '' : '';
 return { args: rest, resumeId: id, exec: sub === 'exec' };
}

// Whether the rollout's last turn is still running, read from its tail.
async function rolloutWorking(file) {
 let fh;
 try {
  fh = await fs.open(file, 'r');
  const { size } = await fh.stat();
  const n = Math.min(size, 256 * 1024);
  const buf = Buffer.alloc(n);
  await fh.read(buf, 0, n, size - n);
  const lines = buf.toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
   const l = lines[i];
   if (!l.includes('"event_msg"')) continue;
   if (/"type":"(task_complete|turn_aborted|turn_complete)"/.test(l)) return false;
   if (/"type":"(task_started|turn_started)"/.test(l)) return true;
  }
  return false;
 } catch { return false; } finally { await fh?.close().catch(() => {}); }
}

export function createCodexLive(ctx) {
 const { options = {} } = ctx;
 const root = options.codexHome ? path.resolve(options.codexHome) : options.ompSessionsDir ? '' : codexHome();
 const book = takeoverBook();
 const takeovers = book.pending;
 const taken = book.taken;
 const feed = changeFeed('Codex live');
 const busySince = new Map();
 let live = new Map();
 let lastPs = 0, procCache = [];

 const panelOf = id =>
  ctx.store?.sessions.find(s => s.engine === 'codex' && s.codexThreadId === id && !s.hidden) ||
  ctx.store?.sessions.find(s => s.engine === 'codex' && s.codexThreadId === id);

 function view(id) {
  const r = live.get(id);
  if (!r) return null;
  const t = takeovers.get(id);
  // The panel's live shape (claude-live.mjs): busy | idle since when, the process, its last write.
  const busy = r.status === 'working';
  return { engine: 'codex', codexThreadId: id, file: r.file, cwd: r.cwd, title: r.title, name: r.title, status: busy ? 'busy' : 'idle', since: busy && busySince.has(id) ? new Date(busySince.get(id)).toISOString() : r.updatedAt, lastWrite: r.updatedAt, pid: r.pid, updatedAt: r.updatedAt, ...(t ? { takeover: t.when, ...(t.error ? { takeoverError: t.error } : {}) } : {}) };
 }

 // The companion's own codex processes (session runners, lookups) and everything under them.
 function ownTree(list) {
  const mine = new Set([process.pid, ...ctx.hostPids?.() ?? []]);
  for (const r of ctx.runners?.values?.() || []) if (Number.isInteger(r?.pid)) mine.add(r.pid);
  let grew = true;
  while (grew) { grew = false; for (const p of list) if (!mine.has(p.pid) && mine.has(p.ppid)) { mine.add(p.pid); grew = true; } }
  return mine;
 }
 async function codexProcesses() {
  const list = WIN ? await windowsProcesses("Name='codex.exe' OR Name='node.exe' OR Name='bun.exe'") : await unixProcesses();
  if (!list) return [];
  const mine = ownTree(list);
  const found = [];
  for (const p of list) {
   if (mine.has(p.pid)) continue;
   let cmd = p.cmd || p.name;
   if (!WIN && process.platform === 'linux') { const argv = await linuxArgv(p.pid); if (argv?.length) cmd = argv.join(' '); }
   const t = codexTerminalArgs(cmd);
   if (!t) continue;
   let cwd = '';
   if (process.platform === 'linux') cwd = await readlink(`/proc/${p.pid}/cwd`).catch(() => '');
   const dashC = t.args.indexOf('-C') >= 0 ? t.args[t.args.indexOf('-C') + 1] : t.args.find(a => a.startsWith('--cd='))?.slice(5);
   if (dashC) cwd = path.resolve(cwd || '/', dashC);
   found.push({ pid: p.pid, ppid: p.ppid, startedMs: startMs(p.start) || 0, cwd, resumeId: t.resumeId });
  }
  // npm's codex.js and the binary it starts are one session: the outer process is the one to close.
  const pids = new Set(found.map(p => p.pid));
  return found.filter(p => !pids.has(p.ppid));
 }

 // Threads updated recently, newest first, from Codex's state database: {id, file, cwd, title, updatedMs, createdMs}.
 async function recentThreads() {
  if (!root) return [];
  const dbFile = codexStateDb(root);
  if (!dbFile) return [];
  let db;
  try {
   const mod = await import('node:sqlite').catch(() => null);
   if (!mod) return [];
   db = new mod.DatabaseSync(dbFile, { readOnly: true });
   const cols = new Set(db.prepare('PRAGMA table_info(threads)').all().map(c => c.name));
   const upd = cols.has('updated_at_ms') ? 'updated_at_ms' : 'updated_at * 1000';
   const crt = cols.has('created_at_ms') ? 'created_at_ms' : 'created_at * 1000';
   const extra = ['originator', 'agent_path', 'name', 'first_user_message'].filter(c => cols.has(c));
   const rows = db.prepare(`SELECT id, rollout_path, cwd, title, ${upd} AS upd, ${crt} AS crt${extra.length ? ', ' + extra.join(', ') : ''} FROM threads WHERE ${upd} > ? ORDER BY ${upd} DESC LIMIT 50`).all(Date.now() - RECENT_MS);
   return rows.filter(r => !r.agent_path && ![CODEX_CLIENT, CODEX_ENHANCE_CLIENT, `${CODEX_CLIENT}_lookup`].includes(str(r.originator)))
    .map(r => ({ id: str(r.id), file: str(r.rollout_path), cwd: str(r.cwd), title: (str(r.name) || str(r.title) || str(r.first_user_message) || 'Codex CLI session').split('\n')[0].slice(0, 120), updatedMs: Number(r.upd) || 0, createdMs: Number(r.crt) || 0 }));
  } catch { return []; } finally { try { db?.close(); } catch {} }
 }

 async function notifyDone(id, rec) {
  if (!ctx.push) return;
  const s = panelOf(id);
  ctx.push.notify({ sessionId: s?.id || id, title: rec?.title || s?.title || 'Codex CLI session', kind: 'codex-done', detail: '', extra: { codexThreadId: id, file: rec?.file || '' } });
 }

 // A panel session on a thread a terminal changed: its transcript and plan read again (not while the panel runs it).
 async function syncCodexSession(s) {
  if (!s || s.engine !== 'codex' || !s.codexThreadId || !ctx.codexTranscript) return false;
  const file = s.codexRollout || await ctx.codexFileFor?.(s.codexThreadId).catch(() => '');
  if (!file) return false;
  const st = await fs.stat(file).catch(() => null);
  if (!st) return false;
  const stamp = `${st.size}:${Math.floor(st.mtimeMs)}`;
  if (s._codexSeen === stamp) return false;
  // What the panel's own runner last wrote is already shown: only a later change is the terminal's.
  if (!s._codexSeen && s.codexSyncedAt && st.mtimeMs <= Date.parse(s.codexSyncedAt) + 3000) { s._codexSeen = stamp; return false; }
  const tr = await ctx.codexTranscript(file, 150).catch(() => null);
  if (!tr) return false;
  s._codexSeen = stamp;
  s.codexRollout = file;
  const total = tr.total ?? tr.messages?.length ?? 0;
  let changed = false;
  if (tr.messages?.length && (!s.messages?.length || total > (s._codexTotal ?? 0))) {
   s.messages = tr.messages;
   s._codexTotal = total;
   changed = true;
  }
  if (tr.title && !s.renamed && tr.title !== 'Codex CLI session' && tr.title !== s.title) { s.title = tr.title.slice(0, 120); changed = true; }
  const plan = tr.todos ? JSON.stringify(tr.todos) : '';
  if (plan && plan !== s.codexTodosSeen) { s.todos = tr.todos; s.codexTodosSeen = plan; delete s.codexTodoReminder; changed = true; }
  if (tr.updatedAt && !(s.updatedAt >= tr.updatedAt)) s.updatedAt = tr.updatedAt;
  s.codexSyncedAt = now();
  return changed;
 }

 async function scan() {
  if (!root) return false;
  const threads = await recentThreads();
  // The process list costs a fork: read every poll while something is live or a thread just changed, else every 10 s.
  const fresh = threads.some(t => Date.now() - t.updatedMs < 10 * 60_000);
  let procs = procCache;
  if (live.size || fresh || Date.now() - lastPs > IDLE_PS_MS) { procs = threads.length ? await codexProcesses() : []; procCache = procs; lastPs = Date.now(); }
  const next = new Map();
  const used = new Set();
  for (const p of procs) {
   let t = p.resumeId ? threads.find(x => x.id === p.resumeId) : null;
   if (!t) t = threads.find(x => !used.has(x.id) && x.updatedMs >= p.startedMs - 5000 && (!p.cwd || !x.cwd || samePath(p.cwd, x.cwd)));
   if (!t || used.has(t.id)) continue;
   used.add(t.id);
   const st = await fs.stat(t.file).catch(() => null);
   const status = await rolloutWorking(t.file) ? 'working' : 'idle';
   const rec = { id: t.id, file: t.file, cwd: t.cwd || p.cwd, title: t.title, status, pid: p.pid, updatedAt: new Date(Math.max(t.updatedMs, st?.mtimeMs || 0)).toISOString() };
   const prev = live.get(t.id);
   if (status === 'working' && !busySince.has(t.id)) busySince.set(t.id, Date.now());
   if (prev?.status === 'working' && status === 'idle') {
    const started = busySince.get(t.id) || 0;
    busySince.delete(t.id);
    if (Date.now() - started >= DONE_MIN_MS) void notifyDone(t.id, rec);
    if (takeovers.get(t.id)?.when === 'idle') void takeNow(t.id, true);
   }
   next.set(t.id, rec);
   const panel = panelOf(t.id);
   if (panel && !ctx.runners?.get(panel.id)?.alive) void syncCodexSession(panel).then(c => { if (c) ctx.scheduleSave?.(panel); }).catch(() => {});
  }
  // A terminal that closed mid-turn: its turn ended with it.
  for (const id of live.keys()) if (!next.has(id)) busySince.delete(id);
  book.prune();
  const changed = next.size !== live.size || [...next.entries()].some(([k, v]) => { const p = live.get(k); return !p || p.status !== v.status || p.updatedAt !== v.updatedAt; });
  live = next;
  if (changed) bump();
  return changed;
 }

 function markPanel() {
  for (const s of ctx.store?.sessions || []) {
   if (s.engine !== 'codex' || !s.codexThreadId) { if (s._codexLive) delete s._codexLive; continue; }
   const v = view(s.codexThreadId);
   if (!v) { if (s._codexLive) delete s._codexLive; continue; }
   const next = { ...v, ...(ctx.runners?.get(s.id)?.alive ? { conflict: true } : {}) };
   if (JSON.stringify(s._codexLive) !== JSON.stringify(next)) s._codexLive = next;
  }
 }
 function bump() { markPanel(); feed.update([[...live.keys()].sort().map(id => [id, view(id)]), [...taken.entries()]]); }

 async function takeNow(id, auto = false) {
  const rec = live.get(id);
  if (rec?.pid) {
   const gone = await closeProcess(rec.pid).catch(() => false);
   if (!gone) {
    const msg = 'Codex CLI is still running in the terminal. Quit it there (Ctrl+C twice), then take over again.';
    if (auto) { takeovers.set(id, { when: 'idle', error: msg }); bump(); return; }
    throw Object.assign(new Error(msg), { status: 409 });
   }
  }
  takeovers.delete(id);
  try {
   if (ctx.openCodexInPanel) {
    const { s } = await ctx.openCodexInPanel(id, { takeover: { pid: rec?.pid, cut: auto && rec?.status === 'working' } });
    taken.set(id, { sessionId: s.id, at: now() });
   }
  } catch (e) {
   if (auto) takeovers.set(id, { when: 'idle', error: e.message });
   else throw e;
  }
  live.delete(id);
  bump();
 }
 async function takeover(id, when = 'now') {
  const rec = live.get(id);
  if (rec && rec.status === 'working' && when === 'idle') { takeovers.set(id, { when: 'idle' }); bump(); return { pending: true, codexThreadId: id }; }
  await takeNow(id, false);
  return { pending: false, codexThreadId: id, session: panelOf(id) };
 }
 async function cancelTakeover(id) { takeovers.delete(id); bump(); return { ok: true }; }

 const loop = liveLoop({ name: 'Codex live', dir: () => root ? path.join(root, 'sessions') : '', recursive: !WIN && process.platform !== 'linux', scan });

 return {
  codexLive: {
   start: () => loop.start(),
   stop: () => { loop.stop(); feed.clear(); },
   tick: () => loop.tick(),
   all: () => ({ rev: feed.rev(), sessions: Object.fromEntries([...live.keys()].map(id => [id, view(id)])), taken: Object.fromEntries(taken.entries()) }),
   of: id => view(id),
   terminalHolds: id => !!id && live.has(id),
   onChange: cb => feed.onChange(cb),
   takeover,
   cancelTakeover,
  },
  syncCodexSession,
 };
}

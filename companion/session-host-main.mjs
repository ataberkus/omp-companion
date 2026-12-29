// The session host: a process of its own that runs the agents (OMP, Claude Code, Codex, Antigravity CLI), so the companion
// can restart while they work. The companion starts it, sends it commands and gets their events (host-client.mjs). While the
// companion is away (detach) events wait here, and the next companion takes them with attach.
import { createServer } from 'node:net';
import { sessionPorts } from './session-host/session-ports.mjs';
import { timingSafeEqual } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL, endpointFor, hostDir, readLines, wireError } from './session-host/host-protocol.mjs';

/** Without a companion: idle this long, or silent this long in the middle of a turn, and the host stops everything. */
const IDLE_MS = 10 * 60_000, SILENT_MS = 60 * 60_000;
/** Events kept while the companion is away. Past it the streaming ones go: a message's end carries its whole text. */
const KEEP_BYTES = 256 * 1024 * 1024;
const PROPS = ['pid', 'ompSessionId', 'account'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const methodsOf = runner => {
 const names = new Set();
 for (let o = runner; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
  for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(o))) if (typeof d.value === 'function' && name !== 'constructor' && !name.startsWith('_') && !/^on[A-Z]/.test(name)) names.add(name);
 return [...names];
};

/** What the companion draws from a streaming event: OMP's carry the whole message so far with every delta. */
function slim(f) {
 if (f?.type !== 'message_update' || !f.assistantMessageEvent) return f;
 return { type: f.type, assistantMessageEvent: { type: f.assistantMessageEvent.type, delta: f.assistantMessageEvent.delta } };
}

export function createSessionHost({ environment, token, build = '', engines, endpoint, idleMs = IDLE_MS, silentMs = SILENT_MS, onClose = () => {} }) {
 const sessions = new Map(), asks = new Map();
 let owner = null, detached = null, awaySince = Date.now(), lastEvent = Date.now(), nextAsk = 1, closing;
 const write = (socket, m) => { if (socket && !socket.destroyed) socket.write(JSON.stringify(m) + '\n'); };

 // ---------- events ----------
 // With a companion they go out at once. Without one they are kept per session, in order, results of its calls included.
 function send(h, m) {
  lastEvent = Date.now();
  const out = { ...m, run: h.run };
  if (owner) return write(owner, out);
  const last = h.kept.at(-1), f = m.frame, p = last?.frame;
  if (f?.type === 'live_levels') return;
  if (m.t === 'event' && last?.t === 'event') {
   const delta = f.assistantMessageEvent, before = p.assistantMessageEvent;
   if (f.type === 'message_update' && p.type === 'message_update' && delta?.type === before?.type && typeof delta?.delta === 'string') { before.delta += delta.delta; h.bytes += delta.delta.length; return; }
   if (f.type === 'tool_execution_update' && p.type === f.type && p.toolCallId === f.toolCallId) { last.frame = structuredClone(f); return; }
   if (f.type === 'extension_ui_request' && f.method === 'custom' && p.method === 'custom' && p.id === f.id) { last.frame = structuredClone(f); return; }
  }
  // A copy: the engine may go on changing the object it reported.
  const text = JSON.stringify(out);
  h.kept.push(JSON.parse(text));
  h.bytes += text.length;
  if (h.bytes > KEEP_BYTES) {
   h.kept = h.kept.filter(k => !['message_update', 'subagent_event', 'tool_execution_update'].includes(k.frame?.type));
   h.bytes = h.kept.reduce((n, k) => n + JSON.stringify(k).length, 0);
  }
 }
 function props(h) {
  const now = Object.fromEntries(PROPS.map(k => [k, h.runner?.[k]]));
  if (same(now, h.props)) return;
  h.props = now;
  send(h, { t: 'props', props: now });
 }

 // ---------- sessions ----------
 // A runner reads and changes the fields it was given of the companion's session (h.view); its changes go back as patches.
 function start({ run, sid, engine, cwd, args, first, view, prefs, root }) {
  const h = { run, sid, engine, view, prefs, kept: [], bytes: 0, alive: true };
  sessions.set(run, h);
  const s = new Proxy(view, {
   set(o, k, v) { if (!same(o[k], v)) { o[k] = v; send(h, { t: 'patch', set: { [k]: v } }); } return true; },
   deleteProperty(o, k) { if (k in o) { delete o[k]; send(h, { t: 'patch', unset: [k] }); } return true; },
  });
  const onEvent = f => { send(h, { t: 'event', frame: slim(f) }); if (h.runner) props(h); };
  const onExit = (e, stopping) => {
   h.alive = false;
   send(h, { t: 'exit', error: wireError(e), stopping: !!stopping });
   // Kept for the next companion while none is here; attach drops it.
   if (owner) sessions.delete(run);
  };
  try {
   // A production host owns one session. Its CLI children and OMP shell tools
   // inherit the allocated ports without changing the companion's environment.
   if (environment) Object.assign(environment, sessionPorts(s.setup));
   h.runner = engines(engine, { prefs: () => h.prefs, claudeFileFor: id => ask('claudeFileFor', id), claudeProjectsDir: () => root, lastTodos: id => ask('lastTodos', engine, id) }).start({ cwd, args, s, first, onEvent, onExit });
  } catch (e) { onExit(e, false); return; }
  send(h, { t: 'started', methods: methodsOf(h.runner), startedAt: h.runner.startedAt });
  props(h);
  Promise.resolve(h.runner.ready).then(() => { h.ready = true; props(h); send(h, { t: 'ready' }); }, e => send(h, { t: 'ready', error: wireError(e) }));
 }
 // Something only the companion can look up. Null while it is away: every use copes with not knowing.
 function ask(name, ...args) {
  if (!owner) return Promise.resolve(null);
  const id = nextAsk++;
  return new Promise(resolve => { asks.set(id, resolve); write(owner, { t: 'ask', id, name, args }); });
 }
 async function call({ id, run, method, args }) {
  const h = sessions.get(run);
  if (!h) return write(owner, { t: 'result', id, run, method, error: wireError(new Error('The session is not running.')) });
  let m;
  try { m = { value: await h.runner[method](...args) }; } catch (e) { m = { error: wireError(e) }; }
  props(h);
  send(h, { t: 'result', id, method, ...m });
 }
 async function hostCall({ id, method, args }) {
  const omp = engines('omp');
  let m;
  try { m = { value: method === 'loaded' ? !!omp.loaded : await omp[method]?.(...args) }; } catch (e) { m = { error: wireError(e) }; }
  write(owner, { t: 'result', id, method, ...m });
 }

 // ---------- the companion ----------
 function receive(socket, m) {
  if (m.t === 'start') return start(m);
  if (m.t === 'call') return void call(m);
  if (m.t === 'host_call') return void hostCall(m);
  if (m.t === 'answer') { asks.get(m.id)?.(m.value ?? null); asks.delete(m.id); return; }
  if (m.t === 'view') {
   const h = sessions.get(m.run);
   if (!h) return;
   Object.assign(h.view, m.set);
   for (const k of m.unset || []) delete h.view[k];
   if (m.prefs) h.prefs = m.prefs;
   return;
  }
  // The last message this companion gets: all before it is in the state it hands over, all after it is kept.
  if (m.t === 'detach') { detached = m.handoff; write(socket, { t: 'detached' }); leave(socket); socket.end(); return; }
  if (m.t === 'shutdown') void close().then(() => { write(socket, { t: 'closed' }); socket.end(); });
 }
 function leave(socket) {
  if (owner !== socket) return;
  owner = null;
  awaySince = lastEvent = Date.now();
  for (const resolve of asks.values()) resolve(null);
  asks.clear();
  // Helper processes (command lists, accounts) belong to the request that asked.
  for (const h of sessions.values()) if (!h.sid) void h.runner?.kill();
 }
 function hello(socket, m) {
  const given = Buffer.from(String(m.token || '')), want = Buffer.from(token);
  const refuse = reason => { write(socket, { t: 'refused', reason }); socket.end(); };
  if (m.t !== 'hello' || given.length !== want.length || !timingSafeEqual(given, want)) return refuse('token');
  if (m.protocol !== PROTOCOL && !m.stop) return refuse('protocol');
  if (m.stop && owner) return refuse('busy');
  if (m.stop) { void close().then(() => { write(socket, { t: 'closed' }); socket.end(); }); return false; }
  if (owner) return refuse('busy');
  // Its companion ended without handing over: nobody knows which of the events were seen.
  if (sessions.size && (!detached || m.handoff !== detached)) return refuse('handoff');
  detached = null;
  owner = socket;
  const list = [...sessions.values()].filter(h => h.sid);
  write(socket, { t: 'welcome', protocol: PROTOCOL, build, pid: process.pid, sessions: list.map(h => ({ run: h.run, sid: h.sid, engine: h.engine, ready: !!h.ready, methods: h.runner ? methodsOf(h.runner) : [], startedAt: h.runner?.startedAt, props: h.props || {}, view: h.view })) });
  for (const h of list) {
   for (const k of h.kept) write(socket, k);
   h.kept = []; h.bytes = 0;
   if (!h.alive) sessions.delete(h.run);
  }
  return true;
 }

 const server = createServer(socket => {
  let known = null;
  socket.on('error', () => {});
  socket.on('close', () => { if (known) leave(socket); });
  const slow = setTimeout(() => { if (known === null) socket.destroy(); }, 10_000);
  readLines(socket, m => {
   if (known === null) { clearTimeout(slow); known = hello(socket, m) === true; return; }
   if (known) receive(socket, m);
  });
 });
 async function working() {
  for (const h of sessions.values()) if (h.alive && h.runner) {
   const state = await Promise.race([Promise.resolve().then(() => h.runner.state()), new Promise(r => setTimeout(r, 5000, { isSettled: false }).unref?.())]).catch(() => null);
   if (state && state.isSettled !== true) return true;
  }
  return false;
 }
 const watch = setInterval(async () => {
  if (owner || closing || Date.now() - awaySince < idleMs) return;
  if (Date.now() - lastEvent > silentMs || (Date.now() - lastEvent > idleMs && !await working())) if (!owner) void close();
 }, Math.min(30_000, idleMs));
 watch.unref();
 function fail(reason) {
  for (const h of sessions.values()) if (h.alive) send(h, {
   t: 'exit', stopping:false, error:{message:'Session host stopped ('+reason+'). Resume to continue.'}
  });
  return close();
 }
 function close() {
  return closing ??= (async () => {
   clearInterval(watch);
   await Promise.race([Promise.allSettled([...sessions.values()].map(h => h.runner?.kill())), new Promise(r => setTimeout(r, 15_000))]);
   server.close();
   setTimeout(onClose, 200);
  })();
 }
 return { listen: () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(endpoint, resolve); }), close, fail, sessions };
}

/** The four engines as the companion starts them itself (runner.mjs). OMP is one per process, so every session shares it. */
export async function realEngines({ ompEntry, dataDir }) {
 const [{ ompHost }, { createClaudeRunner }, { createCodexRunner }, { createAgyRunner }] = await Promise.all([import('./omp/omp.mjs'), import('./claude/claude-runner.mjs'), import('./codex/codex-runner.mjs'), import('./antigravity/agy-runner.mjs')]);
 // As the companion does (server.mjs): the CLIs may be installed where this process's PATH does not look.
 (await import('./core/system.mjs')).addInstallDirs();
 const omp = ompHost(ompEntry, { dataDir });
 return (engine, { prefs, claudeFileFor, claudeProjectsDir, lastTodos } = {}) =>
  engine === 'claude' ? createClaudeRunner({ prefs, history: { claudeFileFor, claudeProjectsDir } })
   : engine === 'codex' ? createCodexRunner({ lastTodos })
   : engine === 'agy' ? createAgyRunner({ lastTodos }) : omp;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
 // The secret comes in the environment, not on the command line, and no agent inherits it.
 const { id, token, build, dataDir, ompEntry } = JSON.parse(process.env.OMP_SESSION_HOST || '{}');
 delete process.env.OMP_SESSION_HOST;
 const record = path.join(hostDir(dataDir), `${id}.json`), endpoint = endpointFor(dataDir, id);
 const quit = () => { rmSync(record, { force: true }); process.exit(0); };
 // Past the memory limit only this worker ends. Let the companion preserve its transcript and offer a resume.
 let stopping=false;
 const fail=reason=>{
  if(stopping)return;
  stopping=true;
  console.error('Session host stopped:',reason);
  setTimeout(quit,18000).unref();
  void host.fail(reason);
 };
 const budget=Number(process.env.OMP_WEB_HOST_MEMORY_MB)||4096;
 setInterval(()=>{if(process.memoryUsage.rss()>budget*1048576)fail('memory limit');},2000).unref();
 // A stray error of an extension, an MCP server or a tool is not the session's end: noted, and the turn goes on.
 process.on('uncaughtException', e => console.error('Session host error:', e));
 process.on('unhandledRejection', e => console.error('Session host rejection:', e));
 // Ctrl+C in the companion's window is the companion's: it stops this host itself when it quits.
 for (const signal of ['SIGINT', 'SIGHUP', 'SIGBREAK']) try { process.on(signal, () => {}); } catch {}
 const host = createSessionHost({ environment: process.env, token, build, endpoint, engines: await realEngines({ ompEntry, dataDir }), onClose: quit });
 process.on('SIGTERM', () => void host.close());
 mkdirSync(hostDir(dataDir), { recursive: true, mode: 0o700 });
 await host.listen();
 writeFileSync(record, JSON.stringify({ id, token, build, protocol: PROTOCOL, endpoint, pid: process.pid, runtime: process.execPath, at: Date.now() }), { mode: 0o600 });
}

// The companion's side of the session host (session-host-main.mjs): stand-ins for ompHost and the Claude Code, Codex and
// Antigravity CLI runners that run in the host process, and the handover from one companion to the next.
import { connect } from 'node:net';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processAlive } from '../cli/cli-live-common.mjs';
import { PROTOCOL, fromWire, handoffFile, hostDir, readLines } from './host-protocol.mjs';

/** Every method a runner may have. Known before the host answers; 'started' drops the ones this engine does not have. */
const METHODS = ['prompt', 'steer', 'followUp', 'interrupt', 'abort', 'stopCommands', 'removeQueued', 'queueItems', 'answer', 'state', 'entries', 'tree', 'commands',
 'subagents', 'subagentTranscript', 'lastAssistantText', 'copyText', 'sessionStats', 'branchMessages', 'exportHtml', 'navigate', 'setLabel', 'setTodos', 'setSessionName',
 'compact', 'handoff', 'newSession', 'switchSession', 'branch', 'restore', 'setModel', 'cycleModel', 'availableModels', 'setThinking', 'setThinkingLevel', 'cycleThinking',
 'setBudgetBlocked', 'setPref', 'setPermissionMode', 'prefsChanged', 'bash', 'abortBash', 'liveAudio', 'loginProviders', 'login', 'cancelLogin', 'btw', 'btwCancel', 'btwHistory',
 'cancelSubagent', 'steerSubagent', 'messageSubagent', 'predictWord', 'predictFeedback', 'setPlanMode', 'reviewPlan', 'approvePlan'];
/** Session fields no runner reads: large, or changing with every event. */
const HIDDEN = new Set(['messages', 'uiRequests', 'queuedMessages', 'subagentList', 'updatedAt', 'activeAt', 'lastActivityAt', 'status', 'error']);
const START_MS = 60_000;
const later = ms => new Promise(r => setTimeout(r, ms));
/** Waits (5 s at most) for a host that said it stops to have exited. */
const gone = async pid => { for (let i = 0; i < 100 && pid && pid !== process.pid && processAlive(pid); i++) await later(50); };

/** The fields of a session a runner gets, each as JSON (compared to send only what changed). */
function fieldsOf(s, engine) {
 const out = new Map();
 for (const k of Object.keys(s)) if (!HIDDEN.has(k) && (k[0] !== '_' || k === '_promptId')) { const text = JSON.stringify(s[k]); if (text !== undefined) out.set(k, text); }
 // Codex asks only whether the session has an answer yet.
 if (engine === 'codex') out.set('messages', JSON.stringify(s.messages?.some(m => m.role === 'assistant') ? [{ role: 'assistant' }] : []));
 return out;
}

class RemoteRunner {
 remote = true; alive = true; stopping = false; startedAt = Date.now();
 #conn; #s; #engine; #onEvent; #onExit; #base = new Map(); #prefs; #exited = false; #replaying = false; #readyDone; #readyFailed; #closeDone; #client;
 constructor(client, conn, run, engine, { s, onEvent, onExit }) {
  this.#client = client; this.#conn = conn; this.run = run; this.#engine = engine; this.#s = s; this.#onEvent = onEvent; this.#onExit = onExit;
  this.closed = new Promise(r => { this.#closeDone = r; });
  this.ready = new Promise((resolve, reject) => { this.#readyDone = resolve; this.#readyFailed = reject; });
  this.ready.catch(() => {});
  for (const m of METHODS) this[m] = (...args) => this.#call(m, args);
  // Sent without waiting for it in places where a dialog may be gone by then.
  for (const m of ['answer', 'prefsChanged']) this[m] = (...args) => { const p = this.#call(m, args); p.catch(() => {}); return p; };
  conn.runners.set(run, this);
 }
 /** The conn's build is not this companion's: it finishes its turn there, then runs in the current host. */
 get outdated() { return this.retiring || this.#conn.outdated; }
 view() {
  if (!this.#s) return {};
  this.#base = fieldsOf(this.#s, this.#engine);
  return Object.fromEntries([...this.#base].map(([k, v]) => [k, JSON.parse(v)]));
 }
 /** Sends the session's fields that changed here since the host last had them. */
 sync() {
  if (!this.#s || !this.alive || this.#replaying) return;
  const now = fieldsOf(this.#s, this.#engine), set = {}, unset = [];
  for (const [k, v] of now) if (this.#base.get(k) !== v) set[k] = JSON.parse(v);
  for (const k of this.#base.keys()) if (!now.has(k)) unset.push(k);
  const prefs = JSON.stringify(this.#client.prefs() ?? {}), prefsNew = prefs !== this.#prefs;
  this.#base = now; this.#prefs = prefs;
  if (prefsNew || unset.length || Object.keys(set).length) this.#conn.send({ t: 'view', run: this.run, set, unset, ...(prefsNew ? { prefs: JSON.parse(prefs) } : {}) });
 }
 #call(method, args) {
  if (!this.alive) return Promise.reject(new Error('The session is not running.'));
  this.sync();
  return this.#conn.request({ t: 'call', run: this.run, method, args });
 }
 kill() {
  if (!this.alive) return this.closed;
  this.stopping = true;
  const done = this.#conn.request({ t: 'call', run: this.run, method: 'kill', args: [] }).catch(() => {});
  // Resolves once the engine is gone and its exit was reported, like the runners in this process.
  return done.then(() => this.exit(new Error('The session was stopped.'), true));
 }
 exit(e, stopping) {
  if (this.#exited) return;
  this.#exited = true; this.alive = false; this.stopping ||= stopping;
  this.#conn.runners.delete(this.run);
  this.#readyFailed(e);
  try { this.#onExit?.(e, this.stopping); } catch (x) { console.error(x); }
  this.#closeDone();
 }
 take(m) {
  if (m.t === 'event') { if (this.#exited) return; try { this.#onEvent(m.frame); } catch (e) { console.error('Companion event handler failed:', e); } }
  else if (m.t === 'patch') {
   for (const [k, v] of Object.entries(m.set || {})) { this.#base.set(k, JSON.stringify(v)); if (this.#s && k !== 'messages') this.#s[k] = v; }
   for (const k of m.unset || []) { this.#base.delete(k); if (this.#s) delete this.#s[k]; }
  }
  else if (m.t === 'props') { for (const k of ['pid', 'ompSessionId', 'account']) this[k] = m.props[k]; }
  else if (m.t === 'started') { this.startedAt = m.startedAt ?? this.startedAt; const has = new Set(m.methods); for (const k of METHODS) if (!has.has(k)) delete this[k]; }
  else if (m.t === 'ready') { if (m.error) this.#readyFailed(fromWire(m.error)); else this.#readyDone(); }
  else if (m.t === 'exit') this.exit(fromWire(m.error), m.stopping);
  else if (m.t === 'result') this.#client.onOrphan?.(this.#s, m);
 }
 /** Takes over a session the last companion left in the host: what happened meanwhile first, then what changed here. */
 adopt(info, kept) {
  this.#base = new Map(Object.entries(info.view).map(([k, v]) => [k, JSON.stringify(v)]));
  this.take({ t: 'started', methods: info.methods, startedAt: info.startedAt });
  this.take({ t: 'props', props: info.props });
  if (info.ready) this.#readyDone();
  this.#replaying = true;
  const base = this.#base;
  for (const m of kept) this.take(m);
  // The view that came with the welcome is newer than any patch kept before it.
  this.#base = base; for (const [k, v] of Object.entries(info.view)) base.set(k, JSON.stringify(v));
  this.#replaying = false;
  this.sync();
 }
}

/** One host process: its socket, the calls waiting for an answer, and the runners living in it. */
class Conn {
 runners = new Map(); lastUsed = Date.now(); outdated = false; dead = false; record = null; welcome = null;
 /** spawned: settles once its process is connected; claimed: a session ran in it; omp: an OMP one. */
 spawned = null; claimed = false; omp = false;
 #client; #socket = null; #queue = []; #pending = new Map(); #detached = null; #leaving = false; #closed = null;
 /** gather: events of sessions not adopted yet are kept (attach); unsent: what this companion wanted to send after it handed over. */
 gather = false; #kept = new Map(); unsent = [];
 constructor(client) { this.#client = client; }
 /** Resolves with the host's welcome. handoff: the one it was left with, unsent: what the last companion could not send any more; stop: only to end it. */
 open(record, { handoff, stop, unsent = [] } = {}) {
  this.record = record;
  return new Promise((resolve, reject) => {
   const socket = connect(record.endpoint);
   const timer = setTimeout(() => socket.destroy(new Error('The session host does not answer.')), 20_000);
   socket.on('connect', () => socket.write(JSON.stringify({ t: 'hello', protocol: PROTOCOL, token: record.token, handoff, stop }) + '\n'));
   socket.on('error', e => { clearTimeout(timer); reject(e); });
   socket.on('close', () => { clearTimeout(timer); reject(new Error('The session host closed the connection.')); this.lost(); });
   readLines(socket, m => {
    if (m.t === 'welcome') { clearTimeout(timer); this.welcome = m; this.#socket = socket; for (const x of unsent) socket.write(JSON.stringify(x) + '\n'); for (const text of this.#queue.splice(0)) socket.write(text); return resolve(m); }
    if (m.t === 'refused') { reject(Object.assign(new Error(`The session host refused the connection (${m.reason}).`), { reason: m.reason })); return; }
    if (m.t === 'closed') { this.#closed?.(); return resolve(m); }
    this.#take(m);
   });
  });
 }
 send(m) {
  if (this.#leaving) { if (m.t !== 'answer') this.unsent.push(m); return; }
  if (this.dead) return;
  const text = JSON.stringify(m) + '\n';
  if (this.#socket) this.#socket.write(text); else this.#queue.push(text);
 }
 get idle() { return !this.runners.size && !this.#pending.size && !this.#leaving; }
 request(m) {
  this.lastUsed = Date.now();
  if (this.dead && !this.#leaving) return Promise.reject(new Error('The session host stopped.'));
  const id = this.#client.nextId();
  return new Promise((resolve, reject) => { this.#pending.set(id, { resolve, reject }); this.send({ ...m, id }); });
 }
 #take(m) {
  if (m.t === 'detached') { this.#detached?.(); return; }
  if (m.t === 'ask') { void this.#client.answerAsk(m).then(value => this.send({ t: 'answer', id: m.id, value })); return; }
  if (m.t === 'result') {
   const p = this.#pending.get(m.id);
   if (p) { this.#pending.delete(m.id); if (m.error) p.reject(fromWire(m.error)); else p.resolve(m.value); return; }
  }
  if (m.run === undefined) return;
  const r = this.runners.get(m.run);
  if (r) r.take(m);
  else if (this.gather) { const l = this.#kept.get(m.run); if (l) l.push(m); else this.#kept.set(m.run, [m]); }
 }
 takeKept(run) { const l = this.#kept.get(run) || []; this.#kept.delete(run); return l; }
 /** The host is to keep everything from here on. Resolves once all it had sent before was handled. */
 detach(handoff) {
  return new Promise((resolve, reject) => {
   const fail = () => { this.#detached = null; this.#leaving = false; this.#socket?.destroy(); this.lost(); reject(new Error('The session host did not answer.')); };
   const timer = setTimeout(fail, 15_000);
   this.#detached = ok => { clearTimeout(timer); this.#detached = null; if (ok === false) fail(); else resolve(); };
   this.send({ t: 'detach', handoff });
   this.#leaving = true;
  });
 }
 async shutdown() {
  if (this.dead) return;
  await Promise.race([new Promise(r => { this.#closed = r; this.send({ t: 'shutdown' }); this.#leaving = true; }), new Promise(r => setTimeout(r, 20_000).unref())]);
  this.#socket?.destroy();
  // Gone for good before this process goes: an update replaces the files it runs from.
  await gone(this.record?.pid);
 }
 /** Ends a worker no session ran in. Loading OMP it may not answer for a while; it has nothing to save. */
 async discard() {
  await this.spawned?.catch(() => {});
  if (this.dead) return;
  await Promise.race([this.shutdown(), later(2000)]);
  const { pid } = this.record;
  if (!pid || pid === process.pid || !processAlive(pid)) return;
  try { process.kill(pid); } catch {}
  await gone(pid);
 }
 // After detach the calls still open never settle here: the next companion gets their results.
 lost(e = new Error('The session host stopped.')) {
  if (this.dead) return;
  if (this.#detached) return this.#detached(false);
  this.dead = true;
  if (this.#leaving) return this.#closed?.();
  for (const p of this.#pending.values()) p.reject(e);
  this.#pending.clear();
  for (const r of [...this.runners.values()]) r.exit(e, false);
 }
}

const HOST_MAIN = fileURLToPath(new URL('../session-host-main.mjs', import.meta.url));

/**
 * Starts the host's process so that it outlives this one. On Windows it also needs a console, a hidden one: a detached
 * process has none, and every command an agent runs would open a window. Bun ends its own children with it but lets theirs
 * go, so cmd starts it (`start /b`: in cmd's hidden console) and exits.
 */
export function launchHost({ config, dataDir, logFile, bun = process.versions.bun ? process.execPath : 'bun', script = HOST_MAIN }) {
 const log = openSync(logFile, 'a', 0o600);
 try {
  const common = { windowsHide: true, cwd: dataDir, stdio: ['ignore', log, log], env: { ...process.env, OMP_SESSION_HOST: config } };
  const child = process.platform === 'win32' ? spawn('cmd.exe', ['/d', '/s', '/c', `"start "" /b "${bun}" "${script}""`], { ...common, windowsVerbatimArguments: true }) : spawn(bun, [script], { ...common, detached: true });
  child.unref();
  return new Promise((resolve, reject) => {
   child.once('error', reject);
   child.once('spawn', resolve);
  });
 } finally { closeSync(log); }
}

/** Resolves with a new host's record once it listens. launch: how its process is started (the Windows app starts it itself). */
export function spawnSessionHost({ dataDir, ompEntry, launch = launchHost }) {
 return async build => {
  const dir = hostDir(dataDir), id = randomUUID(), token = randomBytes(32).toString('hex');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logFile = path.join(dir, 'host.log');
  await launch({ config: JSON.stringify({ id, token, build, dataDir, ompEntry }), dataDir, logFile });
  const record = path.join(dir, `${id}.json`);
  for (const end = Date.now() + START_MS; Date.now() < end; await later(50)) {
   try { return JSON.parse(await fs.readFile(record, 'utf8')); } catch {}
  }
  throw new Error(`The session host did not start in time. See ${logFile}.`);
 };
}

/**
 * lookups: what runners in the host ask this process for ({ claudeFileFor, claudeProjectsDir, lastTodos }), read when used.
 * onOrphan(s, result): a call the last companion made ended after it left.
 */
export function createHostClient({ dataDir, build, spawnHost, prefs = () => ({}), lookups = {}, onOrphan }) {
 // Ids go on rising from one companion to the next, so a late result never meets another call's id.
 let id = Date.now() * 1000, current = null, spare = false, left = false, opening = 0;
 const old = new Set(), retiring = new Set();
 const client = {
  prefs, onOrphan, nextId: () => ++id,
  async answerAsk({ name, args }) { try { return await lookups[name]?.(...args) ?? null; } catch { return null; } },
 };
 function open() {
  const c = new Conn(client);
  c.spawned = spawnHost(build).then(record => c.open(record)).catch(e => { c.lost(e); throw e; });
  c.spawned.catch(() => {});
  return c;
 }
 // The worker no session has yet: it answers questions about OMP and runs short helpers. An OMP session takes it over,
 // and it belongs to that session until shutdown or handoff: never two sessions on the same heap.
 function conn() { return current && !current.dead ? current : current = open(); }
 const all = () => [current, ...old].filter(c => c && !c.dead);
 function start(engine, { cwd, args, s, first, onEvent, onExit }) {
  // The other engines run their own CLI: the worker with OMP loaded stays for an OMP session.
  const c = !s || engine === 'omp' ? conn() : open();
  if (s) { if (c === current) current = null; c.claimed = true; old.add(c); }
  const run = randomUUID(), r = new RemoteRunner(client, c, run, engine, { s, onEvent, onExit });
  c.send({ t: 'start', run, sid: s?.id, engine, cwd, args, first, view: r.view(), prefs: prefs() ?? {}, root: lookups.claudeProjectsDir?.() });
  if (s && engine === 'omp') {
   c.omp = true; opening++;
   const next = () => { opening--; if (spare) omp.warm(); };
   r.ready.then(next, next);
  }
  return r;
 }
 function retire(c) {
  if (c.dead) return;
  const stopping = (c.claimed ? c.shutdown() : c.discard().then(() => c.record && fs.rm(path.join(hostDir(dataDir), `${c.record.id}.json`), { force: true })))
   .catch(e => console.error('A session host did not stop:', e.message)).finally(() => retiring.delete(stopping));
  retiring.add(stopping);
 }
 function releaseSpare() { const c = current; current = null; if (c) retire(c); }
 const ask = (c, method, args) => c.request({ t: 'host_call', method, args });
 const omp = { start: o => start('omp', o), get loaded() { return all().length > 0; } };
 // Any worker with OMP answers questions about it: one is not started for that while a session's is there.
 const answering = () => current && !current.dead ? current : all().find(c => c.omp && !c.outdated) ?? conn();
 for (const m of ['sdkVersion', 'sdkSkippedVersion', 'sdkModels', 'liveChoices', 'mcpServers', 'setMcpEnabled']) omp[m] = (...args) => ask(answering(), m, args);
 // A worker that has OMP loaded, kept ready for the next session: loading it takes seconds to minutes on a cold disk.
 // While a session is opening it waits for that, so the two do not compete for the disk.
 omp.warm = () => { if (left) return; spare = true; if (!opening) void ask(conn(), 'warm', []).catch(() => {}); };
 // OMP's shells and language servers may be in a host that is finishing older sessions too.
 const claimed = () => all().filter(c => c.claimed);
 omp.heldPids = async ids => (await Promise.all(claimed().map(c => ask(c, 'heldPids', [ids]).catch(() => [])))).flat().filter(Number.isInteger);
 omp.stopLsp = async (...args) => { await Promise.all(claimed().map(c => ask(c, 'stopLsp', args).catch(() => {}))); };
 const records = async () => (await fs.readdir(hostDir(dataDir)).catch(() => [])).filter(n => n.endsWith('.json') && n !== 'handoff.json');
 return {
  omp, claude: { start: o => start('claude', o) }, codex: { start: o => start('codex', o) }, agy: { start: o => start('agy', o) },
  /** The host processes: what they run counts as the companion's own. */
  pids: () => all().map(c => c.record?.pid).filter(Number.isInteger),
  /** Waits for a running host, starting one if needed; rejects when it cannot be started. */
  async ready() { await conn().spawned; },
  /** Connects to the hosts the last companion left, and stops any other. Resolves with the sessions they run. */
  async attach(hosts = []) {
   const found = [], known = new Set();
   for (const { handoff, unsent, ...record } of hosts) {
    const c = new Conn(client);
    known.add(`${record.id}.json`);
    try {
     c.gather = true;
     const w = await c.open(record, { handoff, unsent });
     c.outdated = w.build !== build;
     c.claimed = w.sessions.length > 0; c.omp = w.sessions.some(x => x.engine === 'omp');
     if (c.claimed || c.outdated || current) old.add(c); else current = c;
     for (const info of w.sessions) found.push({ ...info, conn: c });
    } catch (e) { console.error('A session host from the last run could not be used:', e.message); known.delete(`${record.id}.json`); }
   }
   for (const name of await records()) if (!known.has(name)) await stopRecord(path.join(hostDir(dataDir), name));
   return found;
  },
  adopt(info, { s, onEvent, onExit }, register) {
   const r = new RemoteRunner(client, info.conn, info.run, info.engine, { s, onEvent, onExit });
   register?.(r);
   r.adopt(info, info.conn.takeKept(info.run));
   return r;
  },
  /** Ends a session found in a host that this companion no longer has. */
  drop(info) { const r = new RemoteRunner(client, info.conn, info.run, info.engine, { onEvent() {}, onExit() {} }); info.conn.takeKept(info.run); return r.kill(); },
  /** Once every found session was adopted or dropped: later events for unknown runs are nobody's. */
  settled() { for (const c of all()) c.gather = false; },
  /** Release empty workers. The spare one stays (warm); without one, a worker used for a question only stays a minute. */
  prune() {
   for (const c of old) if (c.dead || c.idle) { old.delete(c); retire(c); }
   if (current?.dead) current = null;
   else if (current && !spare && current.idle && Date.now() - current.lastUsed >= 60_000) releaseSpare();
  },
  /** Stops the worker no session has, for good. */
  async releaseSpare() { spare = false; releaseSpare(); await Promise.all(retiring); },
  async detach() {
   // The next companion starts its own spare worker.
   releaseSpare();
   await Promise.all(retiring);
   const hosts = [];
   for (const c of all()) { const handoff = randomUUID(); await c.detach(handoff); hosts.push({ ...c.record, handoff, unsent: () => c.unsent }); }
   left = true;
   return hosts;
  },
  async shutdown() { if (left) return; spare = false; releaseSpare(); for (const c of all()) retire(c); await Promise.all(retiring); },
 };
}

/** Ends a host nobody handed over (its companion crashed): sessions then open again from their files, by one owner only. */
async function stopRecord(file) {
 let record;
 try { record = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return void await fs.rm(file, { force: true }); }
 // Another companion on this data folder is using it.
 try { await new Conn({}).open(record, { stop: true }); await gone(record.pid); } catch (e) { if (e.reason === 'busy') return; }
 await fs.rm(file, { force: true });
}

/** What the last companion left. Left by another protocol, or long ago, its sessions cannot be taken over or resumed unasked. */
export async function readHandoff(dataDir) {
 const file = handoffFile(dataDir);
 try { const h = JSON.parse(await fs.readFile(file, 'utf8')); return { ...h, hosts: h.v === PROTOCOL ? h.hosts : [], working: Date.now() - h.at < 10 * 60_000 ? h.working : [] }; } catch { return null; } finally { await fs.rm(file, { force: true }).catch(() => {}); }
}
export async function writeHandoff(dataDir, state) {
 const file = handoffFile(dataDir), tmp = `${file}.${process.pid}.tmp`;
 await fs.mkdir(hostDir(dataDir), { recursive: true, mode: 0o700 });
 await fs.writeFile(tmp, JSON.stringify({ v: PROTOCOL, at: Date.now(), ...state }), { mode: 0o600, flush: true });
 await fs.rename(tmp, file);
}

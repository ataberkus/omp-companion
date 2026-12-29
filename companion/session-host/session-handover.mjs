// Sessions that outlive the companion ("Keep sessions running while the companion restarts"): their agents run in the
// session host (host-client.mjs), and a restart leaves them there for the next companion with what the panel knew of them.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { buildId, hostDir } from './host-protocol.mjs';
import { createHostClient, readHandoff, spawnSessionHost, writeHandoff } from './host-client.mjs';
import { shellRecord, toolSummary } from '../sessions/transcript.mjs';
import { finishWork } from '../sessions/session-views.mjs';
import { ompSources } from '../omp/omp-sdk.mjs';

/** How long a restart waits for commands being handled (a message being sent) before it hands over anyway. */
const SETTLE_MS = 15_000;
const companionDir = path.resolve(import.meta.dirname, '..');
/** How long a session with nothing to do keeps its process. Its next message then waits for a new one to open the session. */
const IDLE_MS = 30 * 60_000;

/**
 * Before the modules that start agents exist: replaces ctx.omp and the CLI runners with the host's when the setting is on.
 * options.sessionHost: false (this shell cannot keep a process alive) { launch } (the Windows app starts the
 * process outside the job that ends with it), or, in tests, { spawnHost, build }.
 */
export async function openSessionHost(ctx) {
 const { options, dataDir, store, ompEntry } = ctx, given = options.sessionHost;
 const possible = given !== false && (!options.omp || !!given?.spawnHost) && (!!process.versions.bun || !!given?.spawnHost);
 const wanted = () => possible && (!!given?.spawnHost || process.env.OMP_WEB_SESSION_HOST === '1' || (store.sessionHost !== false && process.env.OMP_WEB_SESSION_HOST !== '0'));
 Object.assign(ctx, { hosts: null, hostPids: () => ctx.hosts?.pids() ?? [], keepsSessions: () => !!ctx.hosts && wanted(), sessionHostView: () => possible ? { on: wanted(), active: !!ctx.hosts, fixed: ['0','1'].includes(process.env.OMP_WEB_SESSION_HOST) } : undefined });
 const left = await readHandoff(dataDir);
 if (!left && !wanted() && !(await fs.readdir(hostDir(dataDir)).catch(() => [])).some(n => n.endsWith('.json'))) return;
 const client = createHostClient({ dataDir, build: given?.build ?? buildId(companionDir, ompEntry + (ompSources(ompEntry, dataDir)[0] ?? '')), spawnHost: given?.spawnHost ?? spawnSessionHost({ dataDir, ompEntry, launch: given?.launch }),
  prefs: () => store.claude, onOrphan: (s, m) => { if (s) ctx.orphanResult(s, m); },
  lookups: { claudeFileFor: id => ctx.claudeFileFor?.(id), claudeProjectsDir: () => ctx.claudeProjectsDir?.(), lastTodos: (engine, id) => engine === 'codex' ? ctx.codexLastTodos?.(id) : ctx.agyLastTodos?.(id) } });
 const found = await client.attach(possible ? left?.hosts : []);
 if (wanted() || found.length) {
  // Start on demand. A failed launch is a resumable error on its own session.
  Object.assign(ctx, { hosts: client, omp: client.omp, claudeHost: client.claude, codexHost: client.codex, agyHost: client.agy, handover: { found, state: left } });
  return;
 }
 leaveBehind();
 // Nothing could be taken over: what was working resumes as after any restart.
 function leaveBehind() { if (left) ctx.handover = { found: [], state: left }; }
}

export function createHandover(ctx) {
 const { store, runners, commands, locks, launches, persist, scheduleSave, append, notice, reload, refresh, hooks, working } = ctx;

 /** Everything the panel shows of a session apart from its transcript, private fields (open dialogs, drafts of a turn) included. */
 const fieldsOf = s => Object.fromEntries(Object.entries(s).filter(([k, v]) => k !== 'messages' && v !== undefined && typeof v?.then !== 'function'));

 /** Hands every session over to the next companion. Throws when the host cannot take them; nothing was given up then. */
 async function detachSessions() {
  ctx.pausing++; ctx.handingOver = true;
  try {
   for (const end = Date.now() + SETTLE_MS; (locks.size || launches.size) && Date.now() < end;) await new Promise(r => setTimeout(r, 25));
   // Helper processes answer requests of this companion only.
   await Promise.all([...ctx.commandProbes].map(r => r.kill()));
   const hosts = await ctx.hosts.detach();
   // Let what the last events set going (their promise chains) reach the sessions before they are written down.
   await new Promise(r => setTimeout(r, 50));
   const kept = store.sessions.filter(s => runners.get(s.id)?.alive);
   await writeHandoff(ctx.dataDir, { hosts: hosts.map(({ unsent, ...h }) => ({ ...h, unsent: unsent() })), working: store.sessions.filter(s => !s.hidden && working(s) && s.status !== 'error').map(s => s.id),
    sessions: Object.fromEntries(kept.map(s => [s.id, fieldsOf(s)])), commands: Object.fromEntries(kept.map(s => [s.id, commands.get(s.id)])) });
   runners.clear();
   await persist();
  } catch (e) { ctx.pausing--; ctx.handingOver = false; throw e; }
 }

 /** Takes over the sessions found in the host. Resolves with those that were working but are gone: they resume. */
 async function attachSessions() {
  const { found, state } = ctx.handover || {};
  if (!state) return [];
  const alive = new Set();
  for (const info of found) {
   const s = store.sessions.find(x => x.id === info.sid), was = state.sessions?.[info.sid];
   if (!s || !was || s.deleted || s.worktreeRemoved) { void ctx.hosts.drop(info); continue; }
   for (const k of Object.keys(s)) if (k !== 'messages' && !(k in was)) delete s[k];
   Object.assign(s, was);
   if (state.commands?.[s.id]) commands.set(s.id, state.commands[s.id]);
   // The queued message that was being sent is in the transcript already.
   if (s._queuedSend) { if (s.messages.some(m => m.id === s._queuedSend[0])) s.queuedMessages = (s.queuedMessages || []).filter(q => !s._queuedSend.includes(q.id)); delete s._queuedSend; }
   alive.add(s.id);
   let runner;
   ctx.hosts.adopt(info, { s, ...hooks(s, () => runner) }, r => { runner = r; runners.set(s.id, r); });
   scheduleSave(s);
  }
  ctx.hosts?.settled();
  ctx.handover = null;
  return (state.working || []).filter(id => !alive.has(id));
 }

 /** A command of the last companion ended: its own follow-up is gone with it, so the panel catches up here. */
 function orphanResult(s, { method, value, error }) {
  const task = s._task, runner = runners.get(s.id);
  const failed = what => append(s, 'system', `${what} failed: ${error.message}`);
  if (method === 'bash' && s._bash) {
   const msg = s.messages.find(m => m.id === s._bash);
   delete s._bash;
   if (msg?.tool) { if (error) Object.assign(msg.tool, { status: 'error', result: error.message }); else Object.assign(msg.tool, shellRecord(s._bashCmd, value)); msg.tool.ms = Date.now() - new Date(msg.startedAt).getTime(); msg.text = toolSummary(msg.tool); }
   delete s._bashCmd;
  } else if (method === 'prompt') {
   if (error) { notice(s, 'error', error.message); if (s.status === 'running') { s.status = 'error'; s.error = error.message; finishWork(s); } }
  } else if (['compact', 'handoff', 'navigate', 'newSession', 'switchSession', 'branch'].includes(method)) {
   delete s._task; delete s._moving; if (method === 'compact') s._compacting = false;
   if (error) failed(method === 'compact' ? 'Compaction' : method === 'handoff' ? 'Handoff' : (task || 'The session change').replace(/…$/, ''));
   else if (method === 'compact') append(s, 'system', 'Context compacted.');
   // The conversation is another one now: read again from OMP's file.
   else if (runner) void ctx.lock(s.id, () => reload(s, runner)).catch(e => notice(s, 'error', e.message)).finally(() => persist(s));
  } else if (error && ['steer', 'followUp', 'setModel', 'login', 'btw'].includes(method)) notice(s, 'error', error.message);
  else return;
  if (runner) void refresh(s, runner).catch(() => {});
  scheduleSave(s);
 }

 /** Sessions in a host of an older build move to the current one once they have nothing to do: their next message starts
  *  there. Others give their process up after a long idle time, unless it holds something a new one would not have. */
 const idleSince = new WeakMap(), checking = new WeakSet();
 const idle = (id, r) => {
  const s = r.remote && r.alive && !r.stopping && !locks.has(id) && !launches.has(id) && store.sessions.find(x => x.id === id);
  return s && !working(s) && !s._live && !s._task && !s._bash && !s._compacting && !s._loop && !s._planReview && !s._status?.collab && !s._status?.vibe && !s.uiRequests?.length && !s.queuedMessages?.length;
 };
 function retire(r) { r.retiring = true; void r.kill(); }
 function drainHosts() {
  if (!ctx.hosts || ctx.handingOver) return;
  for (const [id, r] of runners) {
   r.sync?.();
   if (!idle(id, r)) { idleSince.delete(r); continue; }
   if (r.outdated) { retire(r); continue; }
   if (!idleSince.has(r)) idleSince.set(r, Date.now());
   if (Date.now() - idleSince.get(r) < (ctx.options.hostIdleMs ?? IDLE_MS) || checking.has(r)) continue;
   // Background jobs of its shells (a dev server) end with the process: it stays while one runs.
   checking.add(r);
   void (async () => {
    const held = r.ompSessionId ? await ctx.omp.heldPids([r.ompSessionId]) : [];
    if (held.length) idleSince.delete(r);
    else if (runners.get(id) === r && idle(id, r) && idleSince.has(r) && !ctx.handingOver) retire(r);
   })().catch(() => {}).finally(() => checking.delete(r));
  }
  ctx.hosts.prune();
 }
 return { detachSessions, attachSessions, orphanResult, drainHosts };
}

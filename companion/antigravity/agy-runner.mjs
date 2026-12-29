// Antigravity CLI sessions: one `agy acp` process per session, spoken to in ACP JSON-RPC (one NDJSON message per line
// on stdin and stdout). Mirrors claude-runner.mjs in shape (alive, ready, pid, prompt, steer, followUp, removeQueued, abort,
// kill, setModel, setThinkingLevel, setPermissionMode, setTodos, answer, state) and translates ACP session/update events into
// the frames runner.mjs event() already renders: agent_start, message_update deltas, message_end, tool_execution_start/end,
// prompt_result, extension_ui_request. Engine-specific frames start with "agy_".
//
// Steering: `agy acp` takes a session/prompt sent while a turn runs into that turn (the model reads it after its current
// step), answering the earlier prompt `end_turn` as it takes the new one over; the latest prompt's answer ends the turn.
// agy sends no event when the model reads a steer and has no way to take one back, so a steer is the panel's to edit or
// cancel only while it waits here: behind a permission or question card (agy refuses a prompt then), behind the steer
// before it (one at a time, so they arrive in order), or while agy refuses it. Once agy answers the prompt before it, the
// steer is agy's: the chat shows it there (message_start). A stopped, failed or timed-out turn drops the steers agy did
// not take (agy_undelivered).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { findAgy, agyEnv } from './agy-cli.mjs';
import { maxTimeMs } from '../sessions/launch.mjs';
import { error } from '../core/util.mjs';
import { agyTodoList, agyTodoPhases } from './agy-tools.mjs';
import { agyError, agyExitMessage } from './agy-errors.mjs';
import { AgyToolCards } from './agy-tool-cards.mjs';
import { AgyRequests } from './agy-requests.mjs';
import { AgyMessages, agyItem } from './agy-messages.mjs';

export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const AGY_EFFORT_MAP = { off: 'low', minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
const MAX_LINE = 16 * 1024 * 1024;
const STARTUP_TIMEOUT_MS = 60_000;
const ABORT_GRACE_MS = 2500;
const ABORT_KILL_MS = 4000;

function killProcessTree(proc) {
 if (!proc) return;
 try { proc.stdin?.end(); } catch {}
 if (process.platform === 'win32' && proc.pid) {
  try {
   const tk = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
   tk.on('error', () => { try { proc.kill('SIGKILL'); } catch {} });
   tk.unref?.();
   return;
  } catch {}
 }
 try { proc.kill('SIGKILL'); } catch {}
}

export const AGY_COMMANDS = [
 { name: 'compact', description: 'Summarize the conversation so far to free context' },
 { name: 'clear', description: 'Start a fresh Antigravity CLI session in this panel entry' },
 { name: 'usage', description: 'Show Antigravity quota usage' },
 { name: 'plan', description: 'Switch to plan mode' },
 { name: 'review', description: 'Review the pending changes' },
];

export const AGY_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
const AGY_APPROVAL_TO_MODE = { 'always-ask': 'default', write: 'acceptEdits', yolo: 'bypassPermissions' };

export function agyPermissionMode(launch, first, mode) {
 if (AGY_PERMISSION_MODES.includes(mode)) return mode;
 if (launch?.planYolo && first) return 'plan';
 return AGY_APPROVAL_TO_MODE[launch?.approvalMode] || 'default';
}

// A todo list the companion saved for this session (s.todos), as the panel's phases: lists an older companion saved
// from agy's plan ({id, title} tasks) read as {content}; null when it holds no task.
export function agySavedTodos(v) {
 if (!Array.isArray(v)) return null;
 const phases = v.filter(p => p && Array.isArray(p.tasks)).map(p => ({
  name: typeof p.name === 'string' && p.name.trim() ? p.name : 'Todos',
  tasks: p.tasks.map(t => typeof t?.content === 'string' && t.content.trim() ? t : agyTodoList([t])?.[0]).filter(Boolean),
 })).filter(p => p.tasks.length);
 return phases.length ? phases : null;
}

// A todo list edited in the panel, told to agy with the next message (_startTurn) as Claude Code hears of one.
export function agyTodoReminder(phases) {
 const mark = { completed: '[x]', in_progress: '[/]' };
 const note = { blocked: ' (blocked)', abandoned: ' (dropped)' };
 const items = [];
 for (const ph of Array.isArray(phases) ? phases : []) {
  for (const t of Array.isArray(ph?.tasks) ? ph.tasks : []) {
   const text = String(t?.content || t?.title || '').trim();
   if (text) items.push(`- ${mark[t.status] || '[ ]'} ${text}${note[t.status] || ''}`);
  }
 }
 return items.length
  ? `<system-reminder>\nThe user updated the todo list in the panel. Keep it as your plan from now on (update_steps):\n${items.join('\n')}\n</system-reminder>\n\n`
  : '<system-reminder>\nThe user cleared the todo list in the panel.\n</system-reminder>\n\n';
}

class AgySession {
 _messages = new AgyMessages(this);
 _requests = new AgyRequests(this);
 _tools = new AgyToolCards(this);
 constructor({ cwd, s, first, onEvent, onExit, bin, abortGraceMs, abortKillMs, lastTodos }) {
  this.cwd = cwd;
  this.s = s;
  this.first = first;
  this.onEvent = onEvent;
  this.onExit = onExit;
  this._bin = bin || null;
  this._abortGraceMs = abortGraceMs ?? ABORT_GRACE_MS;
  this._abortKillMs = abortKillMs ?? ABORT_KILL_MS;
  this.proc = null;
  this.stopping = false;
  this._killing = false;
  this._alive = true;
  this._readyFlag = false;
  this._nextId = 1;
  this._pendingRpc = new Map();
  this._abortWaiters = [];
  this._exitWaiters = [];
  this._buf = '';
  this._sessionId = s.agySessionId || '';
  this._model = s.agyModel || s.model || 'gemini-4-carbon';
  this._effort = AGY_EFFORT_MAP[s.thinkingChoice || s.thinking] || 'medium';
  this._permMode = agyPermissionMode(s.launch, first, s.agyPermission || s.claudePermission);
  this._commands = AGY_COMMANDS;
  this._contextTokens = s.contextTokens || 0;
  this._contextWindow = s.contextWindow || 1048576;
  // The session's running cost agy reports (ACP usage_update `cost`, cumulative for its session, when it reports one), and
  // the total the last turn was charged up to: kept on the session (s.agyCost) so a reopened session that carries on from
  // its total is charged only what is new.
  this._costReported = null;
  this._costCharged = s.agyCost && typeof s.agyCost.sessionId === 'string' && Number.isFinite(s.agyCost.amount) ? s.agyCost : null;
  this._activeTurn = null;
  this._queue = [];
  // The steers being handled, one after another (steer).
  this._steering = Promise.resolve();
  // The todo list the panel shows (state().todoPhases), from agy's plan updates and the panel's edits; kept from the
  // saved session, so a companion restart or respawn does not lose it. A panel edit agy has not heard of yet waits in
  // _todoReminder (saved on the session) for the next message.
  this._todos = agySavedTodos(s.todos);
  this._replayTodos = null;
  this._lastTodos = typeof lastTodos === 'function' ? lastTodos : null;
  this._todoReminder = typeof s.agyTodoReminder === 'string' ? s.agyTodoReminder : '';
  this._closed = false;
  this.ready = this._start();
  this.ready.catch(() => {});
 }

 get alive() { return this._alive && !this._closed; }
 get pid() { return this.proc?.pid ?? null; }

 async _start() {
  const bin = this._bin || findAgy();
  if (!bin) {
   this._alive = false;
   throw error('Antigravity CLI (`agy`) not found. Install it, then press Re-check in Settings.');
  }
  const args = ['acp'];
  if (this._permMode === 'bypassPermissions') args.push('--dangerously-skip-permissions');
  for (const d of this.s.launch?.addDirs || []) args.push('--add-dir', d);

  const proc = spawn(bin.command, [...(bin.prefix || []), ...args], {
   cwd: this.cwd,
   stdio: ['pipe', 'pipe', 'pipe'],
   windowsHide: true,
   env: agyEnv(),
  });
  this.proc = proc;
  this._procYolo = this._permMode === 'bypassPermissions';
  this._buf = '';
  this._alive = true;

  let stderrTail = '';
  proc.stderr?.setEncoding('utf8');
  proc.stderr?.on('data', chunk => {
   if (this.proc === proc) stderrTail = (stderrTail + chunk).slice(-4000);
  });

  proc.stdout?.setEncoding('utf8');
  proc.stdout?.on('data', chunk => {
   if (this.proc !== proc) return;
   this._buf += chunk;
   if (this._buf.length > MAX_LINE) {
    this._buf = '';
    return;
   }
   let nl;
   while ((nl = this._buf.indexOf('\n')) !== -1) {
    const line = this._buf.slice(0, nl).trim();
    this._buf = this._buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    this._onRpc(msg);
   }
  });

  proc.stdin?.on('error', () => {});

  const handleExit = (code, signal, err) => {
   if (proc.__done) return;
   proc.__done = true;
   proc.stdout?.removeAllListeners('data');
   proc.stderr?.removeAllListeners('data');
   if (this.proc === proc) this.proc = null;
   // Replaced between turns (_respawn): the session goes on in the next process; only this one's requests end. A kill()
   // that landed meanwhile still closes the session below.
   if (proc.__replaced && !this.stopping) {
    for (const { reject, timer } of this._pendingRpc.values()) {
     clearTimeout(timer);
     reject(new Error('Antigravity CLI is restarting.'));
    }
    this._pendingRpc.clear();
    return;
   }
   this._alive = false;
   this._readyFlag = false;
   const turn = this._activeTurn;
   const midTurn = !!turn && !turn.settled && !turn.aborting;
   const undelivered = midTurn ? this._queue.length : 0;
   const errMsg = this._startError || err?.message
    || (stderrTail.trim() ? agyError(stderrTail) + (midTurn ? ' The conversation so far is saved; press Retry last message to continue it.' : '') : agyExitMessage(code, signal, { midTurn, undelivered }));
   for (const { reject, timer } of this._pendingRpc.values()) {
    clearTimeout(timer);
    reject(new Error(errMsg));
   }
   this._pendingRpc.clear();
   const hadUi = this._requests.open.size > 0;
   this._requests.closeAll(false, true);
   this._queue.length = 0;
   const stopping = this.stopping || this._killing || !!turn?.aborting || (!turn && !hadUi && code === 0 && !err);
   if (turn && !turn.settled) {
    if (turn.aborting) {
     if (turn.timedOut) this._finishTurn('error', `Stopped: this turn ran past the ${this.s.launch?.maxTime || ''} time limit in the launch options.`);
     else this._finishTurn('aborted');
    } else {
     this._finishTurn('error', errMsg);
    }
   }
   for (const w of this._abortWaiters.splice(0)) w();
   for (const w of this._exitWaiters.splice(0)) w();
   if (!this._closed) {
    this._closed = true;
    try { this.onExit?.(new Error(errMsg), stopping); } catch {}
   }
  };

  proc.once('exit', (code, signal) => handleExit(code, signal));
  proc.once('error', err => handleExit(1, null, err));

  await this._rpc('initialize', {
   protocolVersion: 1,
   // Form elicitation: agy puts its ask_question tool to the client as elicitation/create (else it asks in its reply).
   clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
   clientInfo: { name: 'omp-control-room', version: '1.2.0' },
  }, STARTUP_TIMEOUT_MS);

  const sysPrompt = [this.s.launch?.systemPrompt, this.s.launch?.appendSystemPrompt].filter(Boolean).join('\n\n');
  const meta = sysPrompt ? { antigravity: { systemPrompt: { append: sysPrompt } } } : undefined;
  let sessionRes, resumed = false;
  if (this._sessionId) {
   try {
    sessionRes = await this._rpc('session/load', {
     sessionId: this._sessionId,
     cwd: this.cwd,
     mcpServers: [],
     ...(meta ? { _meta: meta } : {}),
    }, STARTUP_TIMEOUT_MS);
    resumed = true;
   } catch {
    this._sessionId = '';
   }
  }
  if (!this._sessionId) {
   sessionRes = await this._rpc('session/new', {
    cwd: this.cwd,
    mcpServers: [],
    ...(meta ? { _meta: meta } : {}),
   }, STARTUP_TIMEOUT_MS);
   this._sessionId = sessionRes?.sessionId || randomUUID();
  }

  await this._applyConfig();
  // A resumed conversation that never had its plan here (opened before its plan was kept, or by a companion that dropped
  // it): the plan agy replayed while loading it, else the last one its saved conversation holds. A list the panel took
  // from agy and the user then cleared (agyTodosSeen) stays cleared.
  if (!this._todos && !this.s.agyTodosSeen) {
   const phases = this._replayTodos || (resumed && this._lastTodos ? await Promise.resolve().then(() => this._lastTodos(this._sessionId)).catch(() => null) : null);
   if (phases && !this._todos) this._setPlan(phases);
  }
  this._replayTodos = null;
  this._readyFlag = true;
  this.onEvent({
   type: 'agy_session',
   sessionId: this._sessionId,
   model: this._model,
   thinking: this._effort,
   permissionMode: this._permMode,
   commands: this._commands,
  });
 }

 async _applyConfig() {
  if (!this._sessionId) return;
  if (this._model) {
   await this._rpc('session/set_config_option', {
    sessionId: this._sessionId,
    configId: 'model',
    value: this._model,
   }).catch(() => {});
  }
  if (this._effort) {
   await this._rpc('session/set_config_option', {
    sessionId: this._sessionId,
    configId: 'thought_level',
    value: this._effort,
   }).catch(() => {});
  }
  if (this._permMode === 'plan') {
   await this._rpc('session/set_mode', {
    sessionId: this._sessionId,
    modeId: 'plan',
   }).catch(() => {});
  }
 }

 _write(obj) {
  if (!this.proc?.stdin?.writable) return;
  try { this.proc.stdin.write(JSON.stringify(obj) + '\n'); } catch {}
 }

 _rpc(method, params, timeoutMs = 0) {
  if (!this.alive) return Promise.reject(new Error('Antigravity CLI is not running.'));
  const id = this._nextId++;
  return new Promise((resolve, reject) => {
   const timer = timeoutMs > 0 ? setTimeout(() => {
    this._pendingRpc.delete(id);
    reject(new Error(`Antigravity CLI timed out waiting for ${method}.`));
   }, timeoutMs) : null;
   this._pendingRpc.set(id, { resolve, reject, timer });
   this._write({ jsonrpc: '2.0', id, method, params });
  });
 }

 _notify(method, params) {
  this._write({ jsonrpc: '2.0', method, params });
 }

 _onRpc(msg) {
  if (msg.id !== undefined && !msg.method) {
   const p = this._pendingRpc.get(msg.id);
   if (!p) return;
   this._pendingRpc.delete(msg.id);
   clearTimeout(p.timer);
   // An answer of agy's own (it is still running): the code tells it from a transport failure or the process ending.
   if (msg.error) p.reject(Object.assign(new Error(msg.error.message || JSON.stringify(msg.error)), { rpcCode: msg.error.code ?? 0 }));
   else p.resolve(msg.result);
   return;
  }

  if (msg.method === 'session/update') {
   this._onUpdate(msg.params);
   return;
  }

  if (msg.method === 'session/request_permission' && msg.id !== undefined) {
   this._requests.permission(msg.id, msg.params);
   return;
  }

  if (msg.method === 'elicitation/create' && msg.id !== undefined) {
   this._requests.elicitation(msg.id, msg.params);
   return;
  }

  // agy withdrawing a request it sent (its turn was cancelled): the card for it goes, unanswered.
  if (msg.method === '$/cancel_request') {
   const rid = msg.params?.requestId ?? msg.params?.id;
   for (const [uiId, p] of [...this._requests.open.entries()]) {
    if (p.rpcId !== undefined && p.rpcId === rid) {
     this._requests.open.delete(uiId);
     this.onEvent({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
    }
   }
   this._messages.flushSteers();
   return;
  }

  if (msg.id !== undefined && msg.method) {
   this._write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unsupported method: ${msg.method}` } });
  }
 }

 _onUpdate(params) {
  const u = params?.update;
  if (!u || typeof u !== 'object') return;
  const turn = this._activeTurn;

  switch (u.sessionUpdate) {
   case 'agent_message_chunk': {
    const delta = u.content?.type === 'text' ? String(u.content.text || '') : '';
    if (!delta || !turn) return;
    turn.text += delta;
    this.onEvent({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } });
    return;
   }
   case 'agent_thought_chunk': {
    const delta = u.content?.type === 'text' ? String(u.content.text || '') : '';
    if (!delta || !turn) return;
    turn.thinking += delta;
    this.onEvent({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } });
    return;
   }
   case 'tool_call': {
    this._tools.start(String(u.toolCallId || randomUUID()), u, turn);
    return;
   }
   case 'tool_call_update': {
    const id = String(u.toolCallId || '');
    const tc = this._tools.calls.get(id);
    if (!tc && id) this._tools.start(id, u, turn);
    else if (tc) this._tools.refresh(tc, u, turn);
    if (u.status === 'completed' || u.status === 'failed') this._tools.end(id, u);
    return;
   }
   case 'plan': {
    this._plan(agyTodoPhases(u.entries));
    return;
   }
   case 'available_commands_update': {
    if (Array.isArray(u.availableCommands)) {
     this._commands = u.availableCommands.map(c => ({ name: String(c.name || ''), description: String(c.description || '') })).filter(c => c.name);
     this.onEvent({ type: 'agy_commands', commands: this._commands });
    }
    return;
   }
   case 'usage_update': {
    if (Number.isFinite(u.used)) this._contextTokens = u.used;
    if (Number.isFinite(u.size) && u.size > 0) this._contextWindow = u.size;
    // Only a dollar cost: no rate converts another currency here.
    if (u.cost && Number.isFinite(u.cost.amount) && u.cost.amount >= 0 && (!u.cost.currency || String(u.cost.currency).toUpperCase() === 'USD')) this._costReported = { sessionId: this._sessionId, amount: u.cost.amount };
    return;
   }
   case 'session_info_update': {
    if (typeof u.title === 'string' && u.title.trim()) {
     this.onEvent({ type: 'agy_title', title: u.title.trim() });
    }
    return;
   }
  }
 }

 // A plan agy sent (ACP plan update or todo tool call): the panel's list, unless it names no task. While a resumed
 // conversation loads, agy replays its old plans: the last one counts only when this session kept none (_start).
 _plan(phases) {
  if (!phases) return;
  if (!this._readyFlag) { this._replayTodos = phases; return; }
  if (JSON.stringify(phases) === JSON.stringify(this._todos)) return;
  this._setPlan(phases);
 }

 _setPlan(phases) {
  this._todos = phases;
  this.onEvent({ type: 'agy_todos', phases });
 }
 answer(uiId, response) { return this._requests.answer(uiId, response); }
 removeQueued(text, queue) { return this._messages.removeQueued(text, queue); }

 // Waits out a restart in progress, and applies one a permission switch left for the next turn (setPermissionMode).
 async _whenReady() {
  for (;;) {
   const ready = this.ready;
   await ready;
   if (ready !== this.ready) continue;
   if (this._flagStale && !this._activeTurn && this.alive) { this._respawn(); continue; }
   break;
  }
  if (!this.alive) throw error('Antigravity CLI is not running.');
 }

 async prompt(input) {
  await this._whenReady();
  // A new message answers in place of a question card agy's reply asked: that card goes.
  if (!this._activeTurn) this._requests.closeChat();
  const item = agyItem(input);
  if (this._activeTurn) {
   this._queue.push(item);
   return { id: item.id, agentInvoked: true };
  }
  this._startTurn(item);
  return { id: item.id, agentInvoked: true };
 }

 // A steer goes into the running turn (see the top of this file); steers are handled one after another, in the order sent.
 steer(input) {
  const run = this._steering.then(() => this._messages.steer(input));
  this._steering = run.catch(() => {});
  return run;
 }

 followUp(input) {
  return this.prompt(input);
 }

 // Stop & send: abort the running turn and start this prompt once it settles.
 async interrupt(input) {
  if (!this._activeTurn) return this.prompt(input);
  this._activeTurn.replaceWith = agyItem(input);
  await this.abort({ wait: false });
  return { id: input?.id, agentInvoked: true };
 }

 _startTurn(item) {
  const maxMs = maxTimeMs(this.s.launch?.maxTime);
  const turn = {
   id: item.id || randomUUID(),
   text: '',
   thinking: '',
   toolCalls: [],
   settled: false,
   aborting: false,
   timedOut: false,
   replaceWith: null,
   stopTimers: [],
   timer: null,
   // The turn's session/prompt requests in the order sent: its first prompt, then the steers agy took or may take.
   prompts: [],
   // Steers not sent yet (the panel can still edit or cancel them), and the one sent that agy may still refuse.
   held: [],
   joining: null,
   joinTimer: null,
   retryTimer: null,
   refusals: 0,
   // The model the turn runs on: its cost is charged to it, whatever is picked meanwhile.
   model: this._model,
  };
  if (maxMs > 0) {
   turn.timer = setTimeout(() => {
    if (this._activeTurn === turn) {
     turn.timedOut = true;
     void this.abort({ wait: false });
    }
   }, maxMs);
  }
  this._activeTurn = turn;
  this.onEvent({ type: 'agent_start' });
  this._messages.sendPrompt(turn, item, false);
 }

 _finishTurn(status, errorMessage, usage) {
  const turn = this._activeTurn;
  if (!turn || turn.settled) return;
  turn.settled = true;
  clearTimeout(turn.timer);
  for (const t of turn.stopTimers) clearTimeout(t);
  turn.stopTimers.length = 0;
  clearTimeout(turn.joinTimer);
  clearTimeout(turn.retryTimer);
  this._activeTurn = null;
  // Steers agy never took (stopped, failed, timed out or exited before it answered the prompt before them), and those
  // still waiting here: not delivered.
  for (const e of turn.prompts) if (!e.taken) this._messages.undelivered(e.item);
  for (const item of turn.held.splice(0)) this._messages.undelivered(item);
  // Calls agy never reported finished: their cards end as errors instead of spinning on.
  for (const [id, tc] of [...this._tools.calls]) {
   if (tc.name === 'think' || (tc.name === 'ask' && status === 'completed')) continue;
   const text = this._tools.denied.get(id) || (status === 'aborted' ? 'Cancelled.' : status === 'error' ? 'Did not finish: the turn failed.' : 'Did not finish.');
   this._tools.denied.delete(id);
   this._tools.end(id, { status: 'failed', content: [{ type: 'content', content: { type: 'text', text } }] });
  }
  this._tools.denied.clear();
  this._tools.calls.clear();
  this._tools.askResults.clear();
  this._requests.closeAll(false);

  const content = [];
  if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking });
  if (turn.text) content.push({ type: 'text', text: turn.text });
  for (const tc of turn.toolCalls) content.push(tc);

  const stopReason = status === 'completed' ? 'stop' : status === 'aborted' ? 'aborted' : 'error';
  if (content.length || status !== 'completed') {
   this.onEvent({
    type: 'message_end',
    message: {
     role: 'assistant',
     content,
     provider: 'antigravity-cli',
     model: turn.model || this._model,
     stopReason,
     ...(status === 'error' && errorMessage ? { errorMessage } : {}),
     ...(usage ? { usage } : {}),
    },
   });
  }
  // What the turn cost: how far agy's reported session total grew since the last charge (all of it for a total that started
  // over, or one this session was never charged from). A turn agy reported no cost for costs nothing here: none is made up.
  let cost = 0;
  const rep = this._costReported;
  if (rep && rep.sessionId && rep.sessionId === this._sessionId && rep !== this._costCharged) {
   const was = this._costCharged?.sessionId === rep.sessionId ? this._costCharged.amount : 0;
   cost = rep.amount >= was ? rep.amount - was : rep.amount;
   this._costCharged = rep;
  }
  this.onEvent({
   type: 'agy_result',
   contextTokens: this._contextTokens,
   contextWindow: this._contextWindow,
   usage,
   model: turn.model || this._model,
   cost,
   ...(this._costCharged ? { costState: this._costCharged } : {}),
  });
  if (status === 'completed') {
   // agy asked in its reply (no form, or one it could not send): the card waits for the answer, and the turn's
   // prompt_result with it (_requests.offerChat). A queued or Stop & send message answers instead.
   if (!turn.replaceWith && !this._queue.length && this._requests.offerChat(turn)) {
    for (const w of this._abortWaiters.splice(0)) w();
    return;
   }
   this.onEvent({ type: 'prompt_result', id: turn.id, status: 'completed', sessionSettled: true });
  } else if (status === 'aborted') {
   this.onEvent({ type: 'prompt_result', id: turn.id, status: 'aborted', sessionSettled: true });
  } else {
   this.onEvent({ type: 'prompt_result', id: turn.id, status: 'error', error: { message: errorMessage || 'Antigravity CLI turn failed.' } });
  }

  for (const w of this._abortWaiters.splice(0)) w();

  const next = !this.alive ? null : turn.replaceWith || (status === 'completed' && this._queue.length ? this._queue.shift() : null);
  if (this.alive && this._flagStale) {
   this._respawn(next);
   return;
  }
  if (next) this._startTurn(next);
 }

 // The process's --dangerously-skip-permissions no longer matches the permission mode (switched during a turn).
 get _flagStale() {
  return this._procYolo !== undefined && this._procYolo !== (this._permMode === 'bypassPermissions');
 }

 // Restarts `agy acp` in place for a change only its command line takes (--dangerously-skip-permissions), never under a
 // running turn: the old process ends with its turn settled, the new one loads the same ACP session (session/load), and
 // `next` (the queued message or Stop & send prompt waiting behind that turn) starts there. The runner stays alive
 // throughout, so the panel sees no exit; a kill() meanwhile closes it as a stop.
 _respawn(next) {
  const old = this.proc;
  this._readyFlag = false;
  this._startError = '';
  this.ready = (async () => {
   if (old && !old.__done) {
    old.__replaced = true;
    await new Promise(resolve => {
     if (old.__done) return resolve();
     old.once('exit', resolve);
     old.once('error', resolve);
     try { old.stdin?.end(); } catch {}
     try { old.kill(); } catch {}
     const t = setTimeout(() => { if (!old.__done) killProcessTree(old); }, process.platform === 'win32' ? 300 : 1500);
     t.unref?.();
     const cap = setTimeout(resolve, 4000);
     cap.unref?.();
    });
   }
   if (this.stopping || this._closed) throw error('Antigravity CLI stopped.');
   try {
    await this._start();
   } catch (e) {
    if (this._closed) throw e;
    // Reported as the session's error: by the new process's exit, or here when none started (agy not found).
    this._startError = `Antigravity CLI could not restart with the new permission mode: ${agyError(e?.message || e)}`;
    const proc = this.proc;
    if (proc && !proc.__done) killProcessTree(proc);
    else {
     this._closed = true;
     this._alive = false;
     this._readyFlag = false;
     try { this.onExit?.(new Error(this._startError), false); } catch {}
    }
    throw e;
   }
  })();
  this.ready.then(() => {
   if (!next || !this.alive) return;
   if (this._activeTurn) this._queue.unshift(next);
   else this._startTurn(next);
  }, () => {});
 }

 // Stop: cancel queued work and pending permission prompts, send ACP `session/cancel`, then escalate to signal /
 // process-tree termination if `agy acp` does not settle within the grace period.
 abort({ wait = true } = {}) {
  this._queue.length = 0;
  this._requests.closeAll(true);
  const turn = this._activeTurn;
  if (!turn) {
   // Stop clicked before the process finished initializing (e.g. during startup / session/new).
   if (!this._readyFlag && this.alive) return this.kill();
   return Promise.resolve();
  }
  if (!turn.aborting) {
   turn.aborting = true;
   if (this._sessionId && this.alive) {
    this._notify('session/cancel', { sessionId: this._sessionId });
   }
   const proc = this.proc;
   if (process.platform !== 'win32' && this._abortGraceMs > 0) {
    const tSig = setTimeout(() => {
     if (this._activeTurn === turn && this.proc === proc) {
      try { proc.kill('SIGINT'); } catch {}
     }
    }, this._abortGraceMs);
    tSig.unref?.();
    turn.stopTimers.push(tSig);
   }
   const killDelay = process.platform === 'win32' ? this._abortGraceMs : this._abortKillMs;
   const tKill = setTimeout(() => {
    if (this._activeTurn === turn && !turn.settled) {
     if (this.proc === proc && proc) {
      this._killing = true;
      killProcessTree(proc);
     }
     const tForce = setTimeout(() => {
      if (this._activeTurn === turn && !turn.settled) {
       if (turn.timedOut) this._finishTurn('error', `Stopped: this turn ran past the ${this.s.launch?.maxTime || ''} time limit in the launch options.`);
       else this._finishTurn('aborted');
      }
     }, 1000);
     tForce.unref?.();
     turn.stopTimers.push(tForce);
    }
   }, killDelay);
   tKill.unref?.();
   turn.stopTimers.push(tKill);
  }
  if (!wait) return Promise.resolve();
  return new Promise(resolve => {
   if (turn.settled || this._activeTurn !== turn) return resolve();
   this._abortWaiters.push(resolve);
   const cap = setTimeout(resolve, Math.max(killDelayMs(this._abortGraceMs, this._abortKillMs) + 1500, 1500));
   cap.unref?.();
  });
 }

 // The companion's own stop (pause, archive, hide, workspace removal, engine or launch change): a running turn ends as
 // aborted, never as a failure of the CLI.
 kill() {
  this.stopping = true;
  const turn = this._activeTurn;
  if (turn && !turn.settled) turn.aborting = true;
  this._queue.length = 0;
  // Questions it still waits on hear they were cancelled before its input closes.
  this._requests.closeAll(true, true);
  const proc = this.proc;
  if (!proc) {
   if (this._activeTurn && !this._activeTurn.settled) this._finishTurn('aborted');
   if (!this._closed) {
    this._closed = true;
    this._alive = false;
    this._readyFlag = false;
    try { this.onExit?.(new Error('Antigravity CLI stopped.'), true); } catch {}
   }
   return Promise.resolve();
  }
  return new Promise(resolve => {
   this._exitWaiters.push(resolve);
   try { proc.stdin?.end(); } catch {}
   try { proc.kill(); } catch {}
   const tKill = setTimeout(() => {
    if (this.proc === proc) killProcessTree(proc);
   }, process.platform === 'win32' ? 300 : 1500);
   tKill.unref?.();
   const cap = setTimeout(() => {
    if (this.proc === proc) killProcessTree(proc);
    resolve();
   }, 4000);
   cap.unref?.();
  });
 }

 async setModel(model, effort) {
  this._model = model || this._model;
  if (effort) this._effort = AGY_EFFORT_MAP[effort] || effort;
  if (this._readyFlag) await this._applyConfig();
 }

 async setThinkingLevel(effort) {
  this._effort = AGY_EFFORT_MAP[effort] || effort;
  if (this._readyFlag) await this._applyConfig();
 }

 // `--dangerously-skip-permissions` is a command-line flag: switching into or out of bypass restarts `agy acp` with the
 // session loaded back. Never under a running turn (it ended that turn as "exited (SIGTERM)"): the restart waits for the
 // turn to end (_finishTurn), while permission prompts follow the new mode at once (_requests.permission).
 async setPermissionMode(mode) {
  if (!AGY_PERMISSION_MODES.includes(mode)) throw error('Invalid permission mode.');
  this._permMode = mode;
  if (this._readyFlag && mode === 'plan') {
   await this._rpc('session/set_mode', { sessionId: this._sessionId, modeId: 'plan' }).catch(() => {});
  }
  if (!this._flagStale) return { mode };
  if (this._activeTurn || !this._readyFlag) return { mode, deferred: true };
  this._respawn();
  await this.ready;
  return { mode };
 }

 // A companion restart resumes a paused session (runner.mjs resumeAfterRestart): Antigravity CLI has no subagent turns to
 // restore, so the resume prompt goes on with the conversation.
 async restore() { return {}; }

 setTodos(phases) {
  this._todos = phases;
  this._todoReminder = this.s.agyTodoReminder = agyTodoReminder(phases);
  return { todoPhases: phases };
 }

 async state() {
  const busy = !!this._activeTurn;
  const win = this._contextWindow, tokens = this._contextTokens;
  return {
   isSettled: !busy && !this._requests.open.size,
   isStreaming: busy,
   isCompacting: false,
   model: { id: this._model, provider: 'antigravity-cli' },
   thinkingLevel: this._effort,
   contextUsage: { tokens, contextWindow: win, percent: win && tokens ? Math.min(100, tokens / win * 100) : undefined },
   contextTokens: tokens,
   contextWindow: win,
   commands: this._commands,
   agySessionId: this._sessionId,
   permissionMode: this._permMode,
   ...(this._todos ? { todoPhases: this._todos } : {}),
  };
 }
}

function killDelayMs(grace, kill) {
 return process.platform === 'win32' ? grace : kill;
}

export function createAgyRunner(opts = {}) {
 return {
  start({ cwd, s, first, onEvent, onExit }) {
   return new AgySession({ cwd, s, first, onEvent, onExit, ...opts });
  },
 };
}

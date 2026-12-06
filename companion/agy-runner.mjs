// Antigravity CLI sessions: one `agy acp` process per session, spoken to in ACP JSON-RPC (one NDJSON message per line
// on stdin and stdout). Mirrors claude-runner.mjs in shape (alive, ready, pid, prompt, steer, followUp, abort, kill,
// setModel, setThinkingLevel, setPermissionMode, setTodos, answer, state) and translates ACP session/update events into
// the frames runner.mjs event() already renders: agent_start, message_update deltas, message_end, tool_execution_start/end,
// prompt_result, extension_ui_request. Engine-specific frames start with "agy_".
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { findAgy, agyEnv } from './agy-cli.mjs';
import { maxTimeMs } from './launch.mjs';
import { error } from './util.mjs';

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

// Map ACP tool kinds / names to the dashboard's tool cards (toolLine/keyArg in local-dist/app.js).
const KIND_TO_TOOL = {
 read: 'read',
 edit: 'edit',
 delete: 'bash',
 move: 'bash',
 search: 'grep',
 execute: 'bash',
 think: 'think',
 fetch: 'web_fetch',
 switch_mode: 'plan',
 other: 'bash',
};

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

export function agyToolName(tc) {
 const raw = String(tc?.title || '').trim();
 const low = raw.toLowerCase();
 if (/^(read_file|view_file|read)\b/.test(low)) return 'read';
 if (/^(write_to_file|write_file|write)\b/.test(low)) return 'write';
 if (/^(replace_file_content|multi_replace_file_content|edit_file|edit)\b/.test(low)) return 'edit';
 if (/^(run_command|execute|bash|shell|command_status)\b/.test(low)) return 'bash';
 if (/^(grep_search|grep|ripgrep|search_files)\b/.test(low)) return 'grep';
 if (/^(find_by_name|glob|list_dir|find)\b/.test(low)) return 'glob';
 if (/^(read_url_content|web_fetch|fetch)\b/.test(low)) return 'web_fetch';
 if (/^(search_web|web_search)\b/.test(low)) return 'web_search';
 if (/^(task|subagent|agent)\b/.test(low)) return 'task';
 if (/^(todo|plan)\b/.test(low)) return 'todo';
 return KIND_TO_TOOL[tc?.kind] || (raw ? raw.split(/\s+/)[0].toLowerCase() : 'bash');
}

export function agyPlanPhases(entries) {
 if (!Array.isArray(entries) || !entries.length) return [];
 const statusMap = { completed: 'completed', in_progress: 'in_progress', pending: 'pending' };
 return [{
  id: 'agy-plan',
  name: 'Plan',
  tasks: entries.map((e, i) => ({
   id: `agy-task-${i}`,
   title: String(e?.content || '').slice(0, 500),
   status: statusMap[e?.status] || 'pending',
  })),
 }];
}

export function agyTodoReminder(phases) {
 const items = [];
 for (const ph of phases || []) {
  for (const t of ph.tasks || []) {
   if (t?.title) items.push(`- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '/' : ' '}] ${t.title}`);
  }
 }
 if (!items.length) return '';
 return `<system-reminder>\nThe user updated the todo list in the panel:\n${items.join('\n')}\n</system-reminder>\n\n`;
}

export function agyError(text) {
 const msg = String(text || '').trim();
 if (!msg) return 'Antigravity CLI failed.';
 if (/RESOURCE_EXHAUSTED|429/i.test(msg)) return 'Antigravity CLI quota or rate limit reached (429 RESOURCE_EXHAUSTED).';
 if (/UNAUTHENTICATED|401|login|sign.?in/i.test(msg)) return 'Antigravity CLI is not signed in. Run `agy` in a terminal to sign in.';
 return msg.length > 500 ? msg.slice(0, 500) + '…' : msg;
}

// `agy acp` ended without an error of its own on stderr. The companion's own stops (Stop, pause, archive, a restart for
// a launch flag) never reach this: they end the turn as aborted or restart between turns. So the process crashed, or
// something outside the companion ended it (Task Manager, an antivirus, another tool's process-tree kill, the OS).
export function agyExitMessage(code, signal, { midTurn = false, undelivered = 0 } = {}) {
 const how = signal ? `was ended by ${signal}` : `exited with code ${code ?? 0}`;
 let msg = `Antigravity CLI stopped unexpectedly: its process ${how} without reporting an error, so it crashed or something outside the companion closed it.`;
 msg += midTurn
  ? ' The conversation so far is saved; press Retry last message to continue it.'
  : ' The conversation is saved; your next message starts it again.';
 if (undelivered > 0) msg += ` ${undelivered === 1 ? 'The message you sent during the turn was' : `The ${undelivered} messages you sent during the turn were`} not delivered; resend ${undelivered === 1 ? 'it' : 'them'}.`;
 return msg;
}

class AgySession {
 constructor({ cwd, s, first, onEvent, onExit, bin, abortGraceMs, abortKillMs }) {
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
  this._pendingUi = new Map();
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
  this._activeTurn = null;
  this._queue = [];
  this._todoReminder = '';
  this._toolCalls = new Map();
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
   const hadUi = this._pendingUi.size > 0;
   this._closePendingUi(false);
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
   clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
   clientInfo: { name: 'omp-control-room', version: '1.1.0' },
  }, STARTUP_TIMEOUT_MS);

  const sysPrompt = [this.s.launch?.systemPrompt, this.s.launch?.appendSystemPrompt].filter(Boolean).join('\n\n');
  const meta = sysPrompt ? { antigravity: { systemPrompt: { append: sysPrompt } } } : undefined;
  let sessionRes;
  if (this._sessionId) {
   try {
    sessionRes = await this._rpc('session/load', {
     sessionId: this._sessionId,
     cwd: this.cwd,
     mcpServers: [],
     ...(meta ? { _meta: meta } : {}),
    }, STARTUP_TIMEOUT_MS);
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
   if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
   else p.resolve(msg.result);
   return;
  }

  if (msg.method === 'session/update') {
   this._onUpdate(msg.params);
   return;
  }

  if (msg.method === 'session/request_permission' && msg.id !== undefined) {
   this._onPermissionRequest(msg.id, msg.params);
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
    const id = String(u.toolCallId || randomUUID());
    const name = agyToolName(u);
    const args = (u.rawInput && typeof u.rawInput === 'object') ? u.rawInput : {};
    this._toolCalls.set(id, { id, name, args, started: true });
    if (turn) turn.toolCalls.push({ type: 'toolCall', id, name, arguments: args });
    this.onEvent({ type: 'tool_execution_start', toolCallId: id, toolName: name, args });
    return;
   }
   case 'tool_call_update': {
    const id = String(u.toolCallId || '');
    const tc = this._toolCalls.get(id);
    const name = tc?.name || agyToolName(u);
    if (!tc && id) {
     const args = (u.rawInput && typeof u.rawInput === 'object') ? u.rawInput : {};
     this._toolCalls.set(id, { id, name, args, started: true });
     if (turn) turn.toolCalls.push({ type: 'toolCall', id, name, arguments: args });
     this.onEvent({ type: 'tool_execution_start', toolCallId: id, toolName: name, args });
    }
    if (u.status === 'completed' || u.status === 'failed') {
     this._toolCalls.delete(id);
     const content = [];
     if (Array.isArray(u.content)) {
      for (const item of u.content) {
       if (item?.type === 'content' && item.content?.type === 'text') content.push({ type: 'text', text: String(item.content.text || '') });
       else if (item?.type === 'diff') content.push({ type: 'text', text: `Edited ${item.path || 'file'}` });
       else if (item?.type === 'text') content.push({ type: 'text', text: String(item.text || '') });
      }
     }
     if (!content.length && u.rawOutput !== undefined) {
      content.push({ type: 'text', text: typeof u.rawOutput === 'string' ? u.rawOutput : JSON.stringify(u.rawOutput) });
     }
     this.onEvent({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName: name,
      result: { content },
      isError: u.status === 'failed',
     });
    }
    return;
   }
   case 'plan': {
    const phases = agyPlanPhases(u.entries);
    this.onEvent({ type: 'agy_todos', phases });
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

 _onPermissionRequest(rpcId, params) {
  const tc = params?.toolCall || {};
  const options = Array.isArray(params?.options) ? params.options : [];
  const kind = String(tc.kind || 'other');
  const pickOption = (preferredKinds) => {
   for (const k of preferredKinds) {
    const found = options.find(o => o.kind === k);
    if (found) return found.optionId;
   }
   return options[0]?.optionId;
  };

  if (this._permMode === 'bypassPermissions' || this.s.autoApprove) {
   const optionId = pickOption(['allow_always', 'allow_once']);
   this._write({ jsonrpc: '2.0', id: rpcId, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
   return;
  }

  if (this._permMode === 'acceptEdits' && ['read', 'edit', 'search', 'think', 'fetch'].includes(kind)) {
   const optionId = pickOption(['allow_once', 'allow_always']);
   this._write({ jsonrpc: '2.0', id: rpcId, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
   return;
  }

  const uiId = `agy-perm-${rpcId}-${randomUUID().slice(0, 8)}`;
  const toolLabel = agyToolName(tc);
  const title = `Allow ${toolLabel}${tc.title ? `: ${String(tc.title).slice(0, 160)}` : ''}?`;
  const labels = options.map(o => o.name || o.kind || o.optionId);
  const resolve = outcome => {
   this._pendingUi.delete(uiId);
   this._write({ jsonrpc: '2.0', id: rpcId, result: outcome });
  };
  this._pendingUi.set(uiId, { resolve, options });
  this.onEvent({
   type: 'extension_ui_request',
   id: uiId,
   method: 'select',
   title,
   options: labels.length ? labels : ['Allow once', 'Always allow', 'Deny'],
  });
 }

 _closePendingUi(reply = true) {
  for (const [uiId, pending] of [...this._pendingUi.entries()]) {
   this._pendingUi.delete(uiId);
   this.onEvent({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
   if (reply) pending.resolve({ outcome: { outcome: 'cancelled' } });
  }
 }

 answer(uiId, response) {
  const pending = this._pendingUi.get(uiId);
  if (!pending) return false;
  if (response?.cancelled) {
   pending.resolve({ outcome: { outcome: 'cancelled' } });
   return true;
  }
  const idx = typeof response?.selectedIndex === 'number'
   ? response.selectedIndex
   : pending.options.findIndex(o => (o.name || o.kind || o.optionId) === response?.value);
  const opt = pending.options[idx >= 0 ? idx : 0];
  pending.resolve(opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } });
  return true;
 }

 async prompt(input) {
  // Waits out a restart in progress, and applies one a permission switch left for the next turn (setPermissionMode).
  for (;;) {
   const ready = this.ready;
   await ready;
   if (ready !== this.ready) continue;
   if (this._flagStale && !this._activeTurn && this.alive) { this._respawn(); continue; }
   break;
  }
  if (!this.alive) throw error('Antigravity CLI is not running.');
  const item = {
   id: input?.id || randomUUID(),
   message: input?.message ?? '',
   images: Array.isArray(input?.images) ? input.images : [],
  };
  if (this._activeTurn) {
   this._queue.push(item);
   return { id: item.id, agentInvoked: true };
  }
  this._startTurn(item);
  return { id: item.id, agentInvoked: true };
 }

 async steer(input) {
  return this.prompt(input);
 }

 followUp(input) {
  return this.prompt(input);
 }

 // Stop & send: abort the running turn and start this prompt once it settles.
 async interrupt(input) {
  if (!this._activeTurn) return this.prompt(input);
  this._activeTurn.replaceWith = {
   id: input?.id || randomUUID(),
   message: input?.message ?? '',
   images: Array.isArray(input?.images) ? input.images : [],
  };
  await this.abort({ wait: false });
  return { id: input?.id, agentInvoked: true };
 }

 _startTurn(item) {
  const prefix = this._todoReminder;
  this._todoReminder = '';
  let body = String(item.message || '');
  const handoff = this.s.agyHandoff;
  if (typeof handoff === 'string' && handoff) {
   body = handoff + '\n\n---\n\n' + body;
   delete this.s.agyHandoff;
  }
  const text = prefix + body;
  const blocks = [];
  if (text) blocks.push({ type: 'text', text });
  for (const img of item.images || []) {
   if (img?.data && img?.mimeType) blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType });
  }
  if (!blocks.length) blocks.push({ type: 'text', text: '' });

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

  void this._rpc('session/prompt', { sessionId: this._sessionId, prompt: blocks }).then(
   res => {
    if (this._activeTurn !== turn) return;
    if (turn.aborting || res?.stopReason === 'cancelled') {
     if (turn.timedOut) this._finishTurn('error', `Stopped: this turn ran past the ${this.s.launch?.maxTime || ''} time limit in the launch options.`, res?.usage);
     else this._finishTurn('aborted', undefined, res?.usage);
    } else {
     this._finishTurn('completed', undefined, res?.usage);
    }
   },
   err => {
    if (this._activeTurn !== turn) return;
    if (turn.aborting) {
     if (turn.timedOut) this._finishTurn('error', `Stopped: this turn ran past the ${this.s.launch?.maxTime || ''} time limit in the launch options.`);
     else this._finishTurn('aborted');
    } else {
     this._finishTurn('error', agyError(err?.message || err));
    }
   },
  );
 }

 _finishTurn(status, errorMessage, usage) {
  const turn = this._activeTurn;
  if (!turn || turn.settled) return;
  turn.settled = true;
  clearTimeout(turn.timer);
  for (const t of turn.stopTimers) clearTimeout(t);
  turn.stopTimers.length = 0;
  this._activeTurn = null;
  this._toolCalls.clear();
  this._closePendingUi(false);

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
     model: this._model,
     stopReason,
     ...(status === 'error' && errorMessage ? { errorMessage } : {}),
     ...(usage ? { usage } : {}),
    },
   });
  }
  this.onEvent({
   type: 'agy_result',
   contextTokens: this._contextTokens,
   contextWindow: this._contextWindow,
   usage,
  });
  if (status === 'completed') {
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
  this._closePendingUi(true);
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
  this._closePendingUi(false);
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
 // turn to end (_finishTurn), while permission prompts follow the new mode at once (_onPermissionRequest).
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
  this._todoReminder = agyTodoReminder(phases);
 }

 async state() {
  const busy = !!this._activeTurn;
  const win = this._contextWindow, tokens = this._contextTokens;
  return {
   isSettled: !busy && !this._pendingUi.size,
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

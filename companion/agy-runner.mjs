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

class AgySession {
 constructor({ cwd, s, first, onEvent, onExit }) {
  this.cwd = cwd;
  this.s = s;
  this.first = first;
  this.onEvent = onEvent;
  this.onExit = onExit;
  this.proc = null;
  this._alive = false;
  this._ready = false;
  this._nextId = 1;
  this._pendingRpc = new Map();
  this._pendingUi = new Map();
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
  this._starting = this._start();
 }

 get alive() { return this._alive && !this._closed; }
 get ready() { return this._ready && this.alive; }
 get pid() { return this.proc?.pid ?? null; }

 async _start() {
  const bin = findAgy();
  if (!bin) throw error('Antigravity CLI (`agy`) not found. Install it, then press Re-check in Settings.');
  const args = ['acp'];
  if (this._permMode === 'bypassPermissions') args.push('--dangerously-skip-permissions');
  for (const d of this.s.launch?.addDirs || []) args.push('--add-dir', d);

  const proc = spawn(bin.command, [...bin.prefix, ...args], {
   cwd: this.cwd,
   stdio: ['pipe', 'pipe', 'pipe'],
   windowsHide: true,
   env: agyEnv(),
  });
  this.proc = proc;
  this._alive = true;

  let stderrTail = '';
  proc.stderr?.setEncoding('utf8');
  proc.stderr?.on('data', chunk => {
   stderrTail = (stderrTail + chunk).slice(-4000);
  });

  proc.stdout?.setEncoding('utf8');
  proc.stdout?.on('data', chunk => {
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

  proc.on('exit', (code, signal) => {
   this._alive = false;
   this._ready = false;
   const errMsg = stderrTail.trim() ? agyError(stderrTail) : `Antigravity CLI exited (${signal || code || 0})`;
   for (const { reject, timer } of this._pendingRpc.values()) {
    clearTimeout(timer);
    reject(new Error(errMsg));
   }
   this._pendingRpc.clear();
   for (const { resolve } of this._pendingUi.values()) resolve({ outcome: { outcome: 'cancelled' } });
   this._pendingUi.clear();
   if (this._activeTurn && !this._activeTurn.settled) {
    this._finishTurn(false, errMsg);
   }
   if (!this._closed) {
    this._closed = true;
    this.onExit?.(code ?? 0, signal);
   }
  });

  proc.on('error', err => {
   this._alive = false;
   if (!this._closed) {
    this._closed = true;
    this.onExit?.(1, err.message);
   }
  });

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
  this._ready = true;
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

 async prompt({ message, images = [] }) {
  await this._starting;
  if (this._activeTurn) {
   return new Promise((resolve, reject) => this._queue.push({ message, images, resolve, reject }));
  }
  return this._runTurn(message, images);
 }

 async steer({ message, images = [] }) {
  if (this._activeTurn) {
   await this.abort();
  }
  return this.prompt({ message, images });
 }

 followUp(opts) {
  return this.prompt(opts);
 }

 async _runTurn(rawMessage, images = []) {
  const prefix = this._todoReminder;
  this._todoReminder = '';
  const text = prefix + String(rawMessage || '');
  const blocks = [];
  if (text) blocks.push({ type: 'text', text });
  for (const img of images || []) {
   if (img?.data && img?.mimeType) blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType });
  }
  if (!blocks.length) blocks.push({ type: 'text', text: '' });

  let resolveTurn, rejectTurn;
  const done = new Promise((res, rej) => { resolveTurn = res; rejectTurn = rej; });
  const maxMs = maxTimeMs(this.s.launch?.maxTime);
  const turn = {
   text: '',
   thinking: '',
   toolCalls: [],
   settled: false,
   resolve: resolveTurn,
   reject: rejectTurn,
   timer: maxMs > 0 ? setTimeout(() => { void this.abort(); }, maxMs) : null,
  };
  this._activeTurn = turn;
  this.onEvent({ type: 'agent_start' });

  try {
   const res = await this._rpc('session/prompt', { sessionId: this._sessionId, prompt: blocks });
   this._finishTurn(res?.stopReason !== 'cancelled', res?.stopReason === 'cancelled' ? 'Aborted' : undefined, res?.usage);
  } catch (err) {
   this._finishTurn(false, agyError(err?.message || err));
  }
  return done;
 }

 _finishTurn(ok, errorMessage, usage) {
  const turn = this._activeTurn;
  if (!turn || turn.settled) return;
  turn.settled = true;
  clearTimeout(turn.timer);
  this._activeTurn = null;

  const content = [];
  if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking });
  if (turn.text) content.push({ type: 'text', text: turn.text });
  for (const tc of turn.toolCalls) content.push(tc);

  this.onEvent({
   type: 'message_end',
   message: {
    role: 'assistant',
    content,
    stopReason: ok ? 'stop' : 'error',
    ...(errorMessage ? { errorMessage } : {}),
    ...(usage ? { usage } : {}),
   },
  });
  this.onEvent({
   type: 'agy_result',
   contextTokens: this._contextTokens,
   contextWindow: this._contextWindow,
   usage,
  });
  this.onEvent({ type: 'prompt_result', ok, ...(errorMessage ? { error: errorMessage } : {}) });
  if (ok) turn.resolve({ ok: true });
  else turn.reject(error(errorMessage || 'Antigravity CLI turn failed.'));

  const next = this._queue.shift();
  if (next && this.alive) {
   void this._runTurn(next.message, next.images).then(next.resolve, next.reject);
  }
 }

 async abort() {
  if (!this._sessionId || !this.alive) return;
  this._notify('session/cancel', { sessionId: this._sessionId });
  await new Promise(r => setTimeout(r, 1500));
  if (this._activeTurn && !this._activeTurn.settled) {
   this._finishTurn(false, 'Stopped');
  }
 }

 async kill() {
  this._closed = true;
  this._alive = false;
  this._ready = false;
  for (const next of this._queue.splice(0)) next.reject(new Error('Session stopped.'));
  if (this._activeTurn && !this._activeTurn.settled) this._finishTurn(false, 'Stopped');
  if (this.proc) {
   try { this.proc.kill('SIGKILL'); } catch {}
   this.proc = null;
  }
 }

 async setModel(model, effort) {
  this._model = model || this._model;
  if (effort) this._effort = AGY_EFFORT_MAP[effort] || effort;
  if (this._ready) await this._applyConfig();
 }

 async setThinkingLevel(effort) {
  this._effort = AGY_EFFORT_MAP[effort] || effort;
  if (this._ready) await this._applyConfig();
 }

 async setPermissionMode(mode) {
  if (!AGY_PERMISSION_MODES.includes(mode)) throw error('Invalid permission mode.');
  const wasYolo = this._permMode === 'bypassPermissions';
  this._permMode = mode;
  if (this._ready && mode === 'plan') {
   await this._rpc('session/set_mode', { sessionId: this._sessionId, modeId: 'plan' }).catch(() => {});
  }
  if (wasYolo !== (mode === 'bypassPermissions')) {
   // `--dangerously-skip-permissions` is a CLI flag, so toggling yolo restarts before the next turn.
   await this.kill();
  }
 }

 setTodos(phases) {
  this._todoReminder = agyTodoReminder(phases);
 }

 async state() {
  return {
   model: this._model,
   thinkingLevel: this._effort,
   contextTokens: this._contextTokens,
   contextWindow: this._contextWindow,
   commands: this._commands,
   agySessionId: this._sessionId,
   permissionMode: this._permMode,
  };
 }
}

export function createAgyRunner() {
 return {
  start({ cwd, s, first, onEvent, onExit }) {
   return new AgySession({ cwd, s, first, onEvent, onExit });
  },
 };
}

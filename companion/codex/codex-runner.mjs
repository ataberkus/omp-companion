// Codex CLI sessions (engine 'codex'): one `codex app-server` per panel session, driven over its JSON-RPC protocol
// (codex-cli.mjs CodexServer), with the OMP runner's shape (prompt, steer, followUp, interrupt, abort, kill, setModel,
// setThinkingLevel, setPermissionMode, setTodos, answer, state, restore, subagents, …) so the rest of the companion runs
// it like any other session. Codex's own thread (its id is s.codexThreadId, its rollout file in $CODEX_HOME/sessions)
// holds the conversation: a restarted companion, a resumed history row and `codex resume <id>` in a terminal all go on
// with the same thread.
//
// What maps onto what:
// - a message is a turn (turn/start); a message sent while one runs is a steer (turn/steer) that Codex reads before its
//   next step, shown in the chat where Codex took it (its userMessage item); Stop is turn/interrupt.
// - replies, reasoning summaries and every tool item (commands, patches, MCP calls, web searches, subagents) stream in as
//   item notifications: codex-tools.mjs makes them the panel's tool cards and diffs.
// - approvals (commands, file changes, extra permissions) and questions (request_user_input, MCP form elicitations and
//   their no-field confirmations) come as server requests: cards on the session (extension_ui_request), answered by
//   answer(). Auto-approve and Full access answer approvals here, never questions or confirmations; the git guard
//   (claude-git-guard.mjs) refuses branch and worktree commands whatever the mode.
// - the plan (turn/plan/updated) is the session's todo list; a panel edit reaches Codex before the next message.
// - token use, context and the account's rate limits come as notifications; a turn's cost is read from Codex's own usage
//   estimate (account/usage/read) and goes to Spend as codex/<model>.
import { randomUUID } from 'node:crypto';
import { CodexServer, CODEX_CLIENT, CODEX_EFFORTS, CODEX_MIN_VERSION, codexUsageReport, codexConfigError, codexDiagnostic, findCodex, versionBelow, takeCodexConfigNote, codexComputerUsePipes } from './codex-cli.mjs';
import { codexTodoPhases } from './codex-tools.mjs';
import { CLAUDE_BASE_PROMPT } from '../claude/claude-launch.mjs';
import { codexPermissionMode, CODEX_PERMISSION_MODES, maxTimeMs } from '../sessions/launch.mjs';
import { splitPdfRefs } from '../media/pdfs.mjs';
import { isCopy, copyPrompt } from '../workspaces/folder-copy.mjs';
import { error, str } from '../core/util.mjs';
import { CodexSubagents } from './codex-subagents.mjs';
import { CodexRequests } from './codex-requests.mjs';
import { CodexDiagnostics, DIAG_SHOWN } from './codex-diagnostics.mjs';
import { CodexComputerUse } from './codex-computer-use.mjs';
import { CodexItems } from './codex-items.mjs';
const STOP_GRACE_MS = 6000;
export const CODEX_COMMANDS = [
 { name: 'compact', description: 'Summarize the conversation so far to free context' },
 { name: 'clear', description: 'Start a fresh Codex CLI thread in this panel entry' },
 { name: 'review', description: 'Review the uncommitted changes (or: /review <what to look at>)' },
 { name: 'plan', description: 'Switch to plan mode (Codex plans before it changes anything)' },
 { name: 'usage', description: 'Show Codex CLI rate limits and credits' },
];
const MODE_LABEL = { default: 'Ask', acceptEdits: 'Auto', plan: 'Plan', bypassPermissions: 'Full access' };
export const codexModeLabel = m => MODE_LABEL[m] || m;

// The approval policy and sandbox a permission mode runs with (see launch.mjs).
export function codexModePolicy(mode, { networkAccess = false, writableRoots = [] } = {}) {
 const ws = { type: 'workspaceWrite', writableRoots, networkAccess, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
 switch (mode) {
  case 'default': return { approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: ws };
  case 'plan': return { approvalPolicy: 'on-request', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess } };
  case 'bypassPermissions': return { approvalPolicy: 'untrusted', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } };
  default: return { approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: ws };
 }
}

// The panel's reasoning level as one the model takes: Codex's own names pass through; the panel's off / minimal / max
// become the nearest level the model lists; auto (or none chosen) leaves Codex's default.
export function codexEffort(choice, efforts) {
 const c = str(choice);
 if (!c || c === 'auto' || c === 'default') return null;
 const list = Array.isArray(efforts) && efforts.length ? efforts : ['low', 'medium', 'high', 'xhigh'];
 const want = c === 'off' ? 'none' : c;
 if (list.includes(want)) return want;
 const order = CODEX_EFFORTS.filter(e => e !== 'persistent');
 const i = order.indexOf(want);
 if (i < 0) return null;
 let best = null, dist = Infinity;
 for (const e of list) { const j = order.indexOf(e); if (j >= 0 && Math.abs(j - i) < dist) { best = e; dist = Math.abs(j - i); } }
 return best;
}

// A todo list edited in the panel, told to Codex with the next message.
export function codexTodoReminder(phases) {
 const mark = { completed: '[x]', in_progress: '[/]' };
 const note = { blocked: ' (blocked)', abandoned: ' (dropped)' };
 const items = [];
 for (const ph of Array.isArray(phases) ? phases : []) for (const t of Array.isArray(ph?.tasks) ? ph.tasks : []) {
  const text = str(t?.content || t?.title).trim();
  if (text) items.push(`- ${mark[t.status] || '[ ]'} ${text}${note[t.status] || ''}`);
 }
 return items.length
  ? `<system-reminder>\nThe user updated the plan in the panel. Keep it as your plan from now on (update it with update_plan):\n${items.join('\n')}\n</system-reminder>\n\n`
  : '<system-reminder>\nThe user cleared the plan in the panel.\n</system-reminder>\n\n';
}

// A failure as the user should read it: a config file this codex cannot load, sign-in, quota and an outdated CLI named
// plainly. A config failure comes first: its "unknown variant" is the user's file, not the companion's protocol. "Too
// old" needs evidence: a method or subcommand this codex lacks, or a version below CODEX_MIN_VERSION (an unknown variant
// from a codex known to be new enough is shown as it is).
export function codexError(text, info, version) {
 const msg = str(text).trim();
 const ver = version || findCodex()?.version || '';
 const config = codexConfigError(msg, ver);
 if (config) return config;
 const code = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : '';
 if (/unauthorized|not logged in|authentication required|401|login/i.test(msg) || /unauthorized/i.test(code)) return 'Codex CLI is not signed in (or its login expired). Run `codex login` in a terminal, then send again.';
 if (/usageLimitExceeded/i.test(code) || /usage limit|rate limit|429|quota/i.test(msg)) return `Codex usage limit reached${msg ? `: ${msg.slice(0, 300)}` : '.'}`;
 if (/contextWindowExceeded/i.test(code) || /context window/i.test(msg)) return 'The conversation no longer fits the model’s context window. Run /compact, or /clear to start fresh.';
 const missingApi = /method not found|unrecognized subcommand|unexpected argument 'app-server'/i.test(msg);
 const below = !ver || versionBelow(ver, CODEX_MIN_VERSION);
 if (missingApi && !below) return `This Codex CLI (${ver}) lacks something the companion uses (${msg.slice(0, 200)}). Update it (codex update), then send again.`;
 if (below && (missingApi || /unknown variant|unrecognized/i.test(msg)))
  return `This Codex CLI${ver ? ` (${ver})` : ''} is too old for the companion (needs ${CODEX_MIN_VERSION} or newer). Update it (codex update), then send again.`;
 if (!msg) return 'Codex CLI failed.';
 return msg.length > 600 ? msg.slice(0, 600) + '…' : msg;
}

class CodexSession {
 _threadItems = new CodexItems(this);
 _computerUse = new CodexComputerUse(this);
 _diagnostics = new CodexDiagnostics(this);
 _requests = new CodexRequests(this);
 _subagents = new CodexSubagents(this);
 constructor({ cwd, s, first, onEvent, onExit, prefs, lastTodos }) {
  this.cwd = cwd;
  this.s = s;
  this.first = !!first;
  this.onEvent = onEvent;
  this.onExit = onExit;
  this._prefs = prefs;
  this._lastTodos = typeof lastTodos === 'function' ? lastTodos : null;
  this.server = null;
  this.stopping = false;
  this._closed = false;
  this._readyFlag = false;
  this.threadId = s.codexThreadId || '';
  this.rollout = s.codexRollout || '';
  this._model = s.codexModel || '';
  this._effortChoice = s.thinkingChoice || '';
  this._effort = null;
  this._models = [];
  this._mode = codexPermissionMode(s.launch, first, s.codexPermission) || 'acceptEdits';
  this._networkAccess = false;
  this._contextTokens = s.contextTokens || 0;
  this._contextWindow = s.contextWindow || 0;
  this._totalTokens = 0;
  this._costMicros = typeof s.codexCostMicros === 'number' ? s.codexCostMicros : null;
  this._turn = null;
  this._queue = [];
  this._todos = Array.isArray(s.todos) && s.todos.length ? s.todos : null;
  this._todoReminder = str(s.codexTodoReminder);
  this._rate = null;
  this._abortWaiters = [];
  this.ready = this._start();
  this.ready.catch(() => {});
 }

 get alive() { return !this._closed && !!this.server?.alive; }
 get pid() { return this.server?.pid ?? null; }
 _emit(f) { try { this.onEvent(f); } catch (e) { console.error('[codex] frame failed', e); } }

 async _start() {
  const server = new CodexServer({
   cwd: this.cwd,
   client: CODEX_CLIENT,
   onNotify: (m, p) => { if (this.server === server) this._notify(m, p); },
   onRequest: (m, p, id) => this.server === server ? this._request(m, p, id) : { decision: 'cancel' },
   onExit: (code, signal, stderr) => { if (this.server === server) this._exit(code, signal, stderr); },
  });
  this.server = server;
  // The Computer Use pipe this process hands its MCP servers (read from the config as it starts).
  this._computerUse.pipes = codexComputerUsePipes().join('|');
  try { await server.start(); }
  catch (e) {
   this._closed = true;
   throw error(e.code === 'codex-missing' ? e.message : codexError(e.message));
  }
  const ua = str(server.init?.userAgent);
  this._version = (ua.match(/(\d+\.\d+\.\d+)/) || [])[1] || '';
  // The catalog workaround (codex-cli.mjs) in use: said once, here, where the user is.
  const note = takeCodexConfigNote();
  if (note) this._emit({ type: 'notice', level: 'warning', message: note });
  // The user's own sandbox network setting (config.toml), kept by the workspace sandbox the panel's modes set.
  try {
   const cfg = await server.request('config/read', { includeLayers: false, cwd: this.cwd }, { timeout: 15000 });
   this._networkAccess = cfg?.config?.sandbox_workspace_write?.network_access === true;
   if (!this._model && typeof cfg?.config?.model === 'string') this._configModel = cfg.config.model;
  } catch {}
  try {
   const r = await server.request('model/list', { limit: 100 }, { timeout: 15000 });
   this._models = (r?.data || []).map(m => ({ id: str(m.model || m.id), efforts: (m.supportedReasoningEfforts || []).map(e => str(e?.reasoningEffort ?? e)), defaultEffort: str(m.defaultReasoningEffort), isDefault: !!m.isDefault }));
  } catch {}
  await this._openThread();
  this._readyFlag = true;
  // Startup diagnostics as of now (none clears a list an earlier process of this session left).
  this._diagnostics.flushSoon();
  // A resumed thread whose plan this session never kept: the last one its rollout holds (unless the user cleared it).
  if (!this._todos && !this.s.codexTodosSeen && this.threadId && this._lastTodos) {
   const phases = await Promise.resolve().then(() => this._lastTodos(this.threadId)).catch(() => null);
   if (phases && !this._todos) this._setPlan(phases, true);
  }
  // A cost baseline for a thread opened here for the first time (resumed from history or a terminal).
  if (this._costMicros === null) this._costMicros = await this._usageMicros().catch(() => null) ?? 0;
  this._sessionFrame();
  void this._readRate();
 }

 _sessionFrame() {
  this._emit({ type: 'codex_session', threadId: this.threadId, rollout: this.rollout, model: this._model, effort: this._effort, permissionMode: this._mode, version: this._version, commands: CODEX_COMMANDS });
 }

 _policy() { return codexModePolicy(this._mode, { networkAccess: this._networkAccess, writableRoots: this.s.launch?.addDirs || [] }); }
 _instructions() {
  const l = this.s.launch || {};
  const dev = [CLAUDE_BASE_PROMPT, isCopy(this.s) ? copyPrompt(this.s) : '', l.appendSystemPrompt].filter(Boolean).join('\n\n');
  return { ...(l.systemPrompt ? { baseInstructions: l.systemPrompt } : {}), developerInstructions: dev };
 }
 _modelInfo(id = this._model) { return this._models.find(m => m.id === id) || null; }

 async _openThread() {
  const pol = this._policy();
  const common = {
   cwd: this.cwd,
   ...(this._model ? { model: this._model } : {}),
   approvalPolicy: pol.approvalPolicy,
   sandbox: pol.sandbox,
   ...this._instructions(),
   ...(this.s.launch?.addDirs?.length ? { runtimeWorkspaceRoots: [this.cwd, ...this.s.launch.addDirs] } : {}),
  };
  let r = null;
  if (this.threadId) {
   try { r = await this.server.request('thread/resume', { threadId: this.threadId, ...common, excludeTurns: true }, { timeout: 60000 }); }
   catch (e) {
    // A thread Codex no longer has (never written: no message was sent before a restart; or deleted): a new one.
    if (!/not found|no rollout|unknown thread|does not exist|no such/i.test(e.message)) throw error(codexError(e.message, null, this._version));
    if (this.s.messages?.some(m => m.role === 'assistant')) this._emit({ type: 'notice', level: 'warning', message: `Codex no longer has thread ${this.threadId}; this session continues in a new one. Its earlier turns stay in this panel.` });
    this.threadId = '';
    this.rollout = '';
   }
  }
  if (!this.threadId) r = await this.server.request('thread/start', { ...common, serviceName: 'OMP Control Room' }, { timeout: 60000 }).catch(e => { throw error(codexError(e.message, null, this._version)); });
  const t = r?.thread || {};
  if (t.id) this.threadId = t.id;
  if (t.path) this.rollout = t.path;
  if (r?.model) this._model = r.model;
  // The session's level when one was chosen, else Codex's (config.toml or the model's default).
  this._effort = codexEffort(this._effortChoice, this._modelInfo()?.efforts) || r?.reasoningEffort || this._modelInfo()?.defaultEffort || null;
 }

 // ── turns ──────────────────────────────────────────────────────────────────────────────────────────────────────────
 async _whenReady() {
  await this.ready;
  if (!this.alive) throw error('Codex CLI is not running.');
 }
 _item(input) { return { id: input?.id || randomUUID(), message: str(input?.message), images: Array.isArray(input?.images) ? input.images : [] }; }

 async prompt(input) {
  await this._whenReady();
  const item = this._item(input);
  if (this._turn) { this._queue.push(item); return { id: item.id, agentInvoked: true }; }
  await this._run(item);
  return { id: item.id, agentInvoked: true };
 }
 followUp(input) { return this.prompt(input); }

 // A message during a turn goes into it (Codex reads it before its next step). Before Codex has named the turn, or once it
 // has ended, it waits for / starts the next one.
 async steer(input) {
  await this._whenReady();
  const item = this._item(input);
  const turn = this._turn;
  if (!turn || turn.settled || turn.aborting) {
   if (turn) { this._queue.push(item); return { id: item.id }; }
   await this._run(item);
   this._userShown(item);
   return { id: item.id, agentInvoked: true };
  }
  turn.steers.push(item);
  if (turn.codexId) await this._sendSteer(turn, item);
  return { id: item.id };
 }
 async _sendSteer(turn, item) {
  item.sent = true;
  try {
   await this.server.request('turn/steer', { threadId: this.threadId, input: this._input(item, false), expectedTurnId: turn.codexId }, { timeout: 30000 });
  } catch (e) {
   // The turn ended meanwhile: the steer is the next message.
   item.sent = false;
   const i = turn.steers.indexOf(item);
   if (i >= 0) turn.steers.splice(i, 1);
   if (this._turn === turn && !turn.settled) { this._emit({ type: 'codex_undelivered', text: splitPdfRefs(item.message).text, reason: `Codex did not take the message: ${codexError(e.message)}` }); return; }
   this._queue.unshift(item);
  }
 }
 // A steer the panel still holds (not sent to Codex yet) can be withdrawn; one Codex has cannot.
 async removeQueued(text, queue) {
  const turn = this._turn;
  if (queue !== 'steering' || !turn) return { removed: false };
  const i = turn.steers.findIndex(x => !x.sent && x.message === String(text ?? ''));
  if (i < 0) return { removed: false };
  turn.steers.splice(i, 1);
  return { removed: true };
 }

 // Stop & send: the running turn stops and this message starts the next.
 async interrupt(input) {
  if (!this._turn) return this.prompt(input);
  this._turn.replaceWith = this._item(input);
  await this.abort({ wait: false });
  return { id: input?.id, agentInvoked: true };
 }

 // A message as Codex input: the todo reminder and a handoff note go before the first message that follows them.
 _input(item, lead = true) {
  let text = item.message;
  if (lead) {
   const handoff = str(this.s.codexHandoff);
   if (handoff) { text = `${handoff}\n\n---\n\n${text}`; delete this.s.codexHandoff; }
   if (this._todoReminder) { text = this._todoReminder + text; this._todoReminder = ''; delete this.s.codexTodoReminder; }
  }
  const input = [];
  if (text) input.push({ type: 'text', text, text_elements: [] });
  for (const img of item.images || []) if (img?.data && img?.mimeType) input.push({ type: 'image', url: `data:${img.mimeType};base64,${img.data}` });
  if (!input.length) input.push({ type: 'text', text: '', text_elements: [] });
  return input;
 }

 _newTurn(item, kind = 'turn') {
  const turn = { id: item.id, kind, codexId: '', text: '', thinking: '', segments: 0, settled: false, aborting: false, timedOut: false, replaceWith: null, steers: [], error: '', usageStart: this._totalTokens, startedAt: Date.now(), timer: null, stopTimer: null, lastUsage: null };
  const maxMs = maxTimeMs(this.s.launch?.maxTime);
  if (maxMs > 0) turn.timer = setTimeout(() => { if (this._turn === turn) { turn.timedOut = true; void this.abort({ wait: false }); } }, maxMs);
  this._turn = turn;
  this._emit({ type: 'agent_start' });
  return turn;
 }

 // A message, a slash command Codex runs itself (/compact, /review, /plan), or a plain turn.
 async _run(item) {
  // Codex CLI restarting for Computer Use: a message that came in meanwhile waits for the turn the first one started.
  const restart = this._computerUse.follow();
  if (restart) { await restart; if (this._turn) { this._queue.push(item); return; } }
  const slash = /^\/(compact|review|plan)\b\s*([\s\S]*)$/.exec(item.message.trim());
  if (slash && !(item.images || []).length) {
   const [, cmd, rest] = slash;
   if (cmd === 'plan') {
    if (this._mode !== 'plan') { await this.setPermissionMode('plan'); this._emit({ type: 'codex_mode', permissionMode: 'plan' }); }
    if (!rest.trim()) { this._emit({ type: 'notice', level: 'info', message: 'Plan mode: Codex plans before it changes anything. Shift+Tab (or the mode chip) switches back.' }); this._emit({ type: 'prompt_result', id: item.id, status: 'completed', sessionSettled: true }); return; }
    return this._run({ ...item, message: rest.trim() });
   }
   const turn = this._newTurn(item, cmd);
   try {
    if (cmd === 'compact') await this.server.request('thread/compact/start', { threadId: this.threadId }, { timeout: 60000 });
    else {
     const r = await this.server.request('review/start', { threadId: this.threadId, target: rest.trim() ? { type: 'custom', instructions: rest.trim() } : { type: 'uncommittedChanges' }, delivery: 'inline' }, { timeout: 60000 });
     if (r?.turn?.id) turn.codexId = r.turn.id;
    }
   } catch (e) { this._finish('error', codexError(e.message)); }
   return;
  }
  const turn = this._newTurn(item);
  const pol = this._policy();
  const info = this._modelInfo();
  this._effort = codexEffort(this._effortChoice, info?.efforts) || this._effort;
  // The turn's model (Codex's default when the session names none): its cost is charged to it, whatever is picked meanwhile.
  const model = turn.model = this._model || this._configModel || this._models.find(m => m.isDefault)?.id || '';
  try {
   const r = await this.server.request('turn/start', {
    threadId: this.threadId,
    input: this._input(item),
    cwd: this.cwd,
    approvalPolicy: pol.approvalPolicy,
    sandboxPolicy: pol.sandboxPolicy,
    ...(this._model ? { model: this._model } : {}),
    ...(this._effort ? { effort: this._effort } : {}),
    summary: 'auto',
    ...(model ? { collaborationMode: { mode: this._mode === 'plan' ? 'plan' : 'default', settings: { model, reasoning_effort: this._effort || null, developer_instructions: null } } } : {}),
   }, { timeout: 60000 });
   if (r?.turn?.id && this._turn === turn) {
    turn.codexId = r.turn.id;
    for (const st of turn.steers.filter(x => !x.sent)) await this._sendSteer(turn, st);
   }
  } catch (e) {
   if (this._turn === turn) this._finish('error', codexError(e.message, e.rpc?.data));
  }
 }

 // The user's message where Codex read it (runner.mjs moves a steer there and ends its Steering state).
 _userShown(item) { this._emit({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: splitPdfRefs(item.message).text }] } }); }

 // What Codex said so far in this turn, ended as one assistant message (before a tool card, a steer, or the turn's end).
 _flushText(turn) {
  if (!turn.text && !turn.thinking) return;
  const content = [];
  if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking });
  if (turn.text) content.push({ type: 'text', text: turn.text });
  this._emit({ type: 'message_end', message: { role: 'assistant', content, provider: 'codex-cli', model: this._model, stopReason: 'stop' } });
  turn.text = '';
  turn.thinking = '';
 }

 _finish(status, errorMessage) {
  const turn = this._turn;
  if (!turn || turn.settled) return;
  turn.settled = true;
  clearTimeout(turn.timer);
  clearTimeout(turn.stopTimer);
  this._turn = null;
  // Cards still open for this turn's requests go; tool calls Codex never finished end as errors.
  this._requests.closeAll(false);
  for (const [id, it] of [...this._threadItems.open]) {
   if (!it.card) continue;
   this._threadItems.open.delete(id);
   this._emit({ type: 'tool_execution_end', toolCallId: id, toolName: it.card.name, result: { content: [{ type: 'text', text: status === 'aborted' ? 'Cancelled.' : 'Did not finish.' }] }, isError: true });
  }
  this._threadItems.open.clear();
  // Steers Codex never read: a stopped or failed turn drops them (not delivered); a completed one read them all.
  for (const st of turn.steers) {
   if (status === 'completed' && st.sent) this._userShown(st);
   else this._emit({ type: 'codex_undelivered', text: splitPdfRefs(st.message).text });
  }
  const stopReason = status === 'completed' ? 'stop' : status === 'aborted' ? 'aborted' : 'error';
  const content = [];
  if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking });
  if (turn.text) content.push({ type: 'text', text: turn.text });
  if (content.length || status !== 'completed') {
   this._emit({ type: 'message_end', message: { role: 'assistant', content, provider: 'codex-cli', model: this._model, stopReason, ...(status === 'error' && errorMessage ? { errorMessage } : {}) } });
  }
  const tokens = turn.tokens || 0;
  const usage = turn.lastUsage;
  const durationMs = Date.now() - turn.startedAt;
  const model = turn.model || this._model;
  // The turn's cost (Codex's own estimate), then the result frame: runner.mjs adds it to the session and to Spend.
  void this._usageMicros().catch(() => null).then(micros => {
   let cost = 0;
   if (typeof micros === 'number') { if (typeof this._costMicros === 'number' && micros >= this._costMicros) cost = (micros - this._costMicros) / 1e6; this._costMicros = micros; }
   this._emit({ type: 'codex_result', cost, costMicros: this._costMicros, tokens, usage, model, durationMs, contextTokens: this._contextTokens, contextWindow: this._contextWindow, threadId: this.threadId });
  });
  if (status === 'completed') this._emit({ type: 'prompt_result', id: turn.id, status: 'completed', sessionSettled: true });
  else if (status === 'aborted' && turn.timedOut) this._emit({ type: 'prompt_result', id: turn.id, status: 'error', error: { message: `Stopped: this turn ran past the ${this.s.launch?.maxTime || ''} time limit in the launch options.` } });
  else if (status === 'aborted') this._emit({ type: 'prompt_result', id: turn.id, status: 'aborted', sessionSettled: true });
  else this._emit({ type: 'prompt_result', id: turn.id, status: 'error', error: { message: errorMessage || 'Codex CLI turn failed.' } });
  for (const w of this._abortWaiters.splice(0)) w();
  const next = !this.alive ? null : turn.replaceWith || (status === 'completed' && this._queue.length ? this._queue.shift() : null);
  if (status !== 'completed' && !turn.replaceWith) {
   for (const q of this._queue.splice(0)) this._emit({ type: 'codex_undelivered', text: splitPdfRefs(q.message).text });
  }
  if (next) void this._run(next).catch(e => this._emit({ type: 'prompt_result', id: next.id, status: 'error', error: { message: e.message } }));
 }

 async _usageMicros() {
  if (!this.threadId || !this.alive) return null;
  const r = await this.server.request('account/usage/read', { threadId: this.threadId }, { timeout: 15000 });
  const u = r?.threadUsage ?? r;
  const v = u?.estimatedUsageUsdMicros ?? u?.nativeUsageUsdMicros;
  return v === null || v === undefined ? null : Number(v);
 }
 async _readRate() {
  try {
   const r = await this.server.request('account/rateLimits/read', undefined, { timeout: 15000 });
   this._rateUpdate(r);
  } catch {}
 }
 _rateUpdate(snapshot) {
  const report = codexUsageReport(snapshot);
  if (!report) return;
  this._rate = report;
  this._emit({ type: 'codex_rate', report, reached: (snapshot?.rateLimits || snapshot)?.rateLimitReachedType || null });
 }

 abort({ wait = true } = {}) {
  this._queue.length = 0;
  this._requests.closeAll(true);
  const turn = this._turn;
  if (!turn) return Promise.resolve();
  if (!turn.aborting) {
   turn.aborting = true;
   const stop = () => this.server.request('turn/interrupt', { threadId: this.threadId, turnId: turn.codexId }, { timeout: 10000 }).catch(() => {});
   if (turn.codexId) void stop();
   else turn.interruptOnStart = true;
   // Codex answers an interrupt with turn/completed (interrupted); one that never comes still ends the turn here.
   turn.stopTimer = setTimeout(() => { if (this._turn === turn && !turn.settled) this._finish('aborted'); }, STOP_GRACE_MS);
   turn.stopTimer.unref?.();
  }
  if (!wait) return Promise.resolve();
  return new Promise(resolve => { if (turn.settled) return resolve(); this._abortWaiters.push(resolve); setTimeout(resolve, STOP_GRACE_MS + 1000).unref?.(); });
 }

 // The companion's own stop (pause, archive, engine change, restart): a running turn ends as aborted.
 async kill() {
  this.stopping = true;
  this._queue.length = 0;
  this._requests.closeAll(true);
  const turn = this._turn;
  if (turn && !turn.settled) {
   turn.aborting = true;
   if (turn.codexId && this.alive) await this.server.request('turn/interrupt', { threadId: this.threadId, turnId: turn.codexId }, { timeout: 3000 }).catch(() => {});
   this._finish('aborted');
  }
  this._subagents.stopAll();
  if (this.server) await this.server.close(2000);
  if (!this._closed) { this._closed = true; try { this.onExit?.(new Error('Codex CLI stopped.'), true); } catch {} }
 }

 _exit(code, signal, stderr) {
  const turn = this._turn;
  const midTurn = !!turn && !turn.settled && !turn.aborting;
  const msg = this.server?.exitMessage(code, signal) || 'Codex CLI stopped.';
  const full = midTurn ? `${codexError(msg)} The conversation so far is saved; press Retry last message to continue it.` : codexError(msg);
  this._requests.closeAll(false);
  if (turn && !turn.settled) this._finish(turn.aborting ? 'aborted' : 'error', full);
  this._subagents.stopAll();
  for (const w of this._abortWaiters.splice(0)) w();
  if (!this._closed) {
   this._closed = true;
   const stopping = this.stopping || !!turn?.aborting || (!turn && code === 0);
   try { this.onExit?.(new Error(full), stopping); } catch {}
  }
 }

 // ── notifications ──────────────────────────────────────────────────────────────────────────────────────────────────
 _notify(method, p) {
  const tid = str(p?.threadId);
  if (tid && this.threadId && tid !== this.threadId) { this._subagents.notify(method, p); return; }
  const turn = this._turn;
  switch (method) {
   case 'thread/started': if (p?.thread?.path && (!this.threadId || p.thread.id === this.threadId)) this.rollout = p.thread.path; return;
   case 'turn/started': {
    const id = str(p?.turn?.id);
    if (!turn) {
     // A turn Codex started by itself (after a subagent finished, an automatic compaction): followed like a panel one, under
     // the session's current prompt id so the panel settles it as usual.
     const t = this._newTurn({ id: this.s._promptId || randomUUID() }, 'codex');
     t.codexId = id;
     return;
    }
    if (!turn.codexId) {
     turn.codexId = id;
     if (turn.interruptOnStart) { void this.server.request('turn/interrupt', { threadId: this.threadId, turnId: id }).catch(() => {}); return; }
     for (const st of turn.steers.filter(x => !x.sent)) void this._sendSteer(turn, st);
    }
    return;
   }
   case 'turn/completed': {
    if (!turn) return;
    if (turn.codexId && p?.turn?.id && p.turn.id !== turn.codexId) return;
    const st = str(p?.turn?.status);
    const e = p?.turn?.error;
    if (st === 'interrupted') this._finish('aborted');
    else if (st === 'failed') this._finish('error', codexError(e?.message || turn.error, e?.codexErrorInfo) + (e?.additionalDetails ? ` ${str(e.additionalDetails).slice(0, 300)}` : ''));
    else this._finish('completed');
    return;
   }
   case 'item/agentMessage/delta': {
    if (!turn || !p?.delta) return;
    turn.text += p.delta;
    this._emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: p.delta } });
    return;
   }
   case 'item/reasoning/summaryTextDelta':
   case 'item/reasoning/textDelta': {
    if (!turn || !p?.delta) return;
    const it = this._threadItems.open.get(p.itemId) || { reasoning: true, raw: false, summary: false };
    if (method === 'item/reasoning/textDelta') { if (it.summary) return; it.raw = true; } else it.summary = true;
    this._threadItems.open.set(p.itemId, it);
    turn.thinking += p.delta;
    this._emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: p.delta } });
    return;
   }
   case 'item/reasoning/summaryPartAdded': {
    if (!turn || !turn.thinking) return;
    turn.thinking += '\n\n';
    this._emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '\n\n' } });
    return;
   }
   case 'item/plan/delta': {
    if (!turn || !p?.delta) return;
    turn.text += p.delta;
    this._emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: p.delta } });
    return;
   }
   case 'item/started': this._threadItems.started(p?.item, turn); return;
   case 'item/completed': this._threadItems.completed(p?.item, turn); return;
   case 'item/commandExecution/outputDelta':
   case 'item/fileChange/outputDelta': {
    const it = this._threadItems.open.get(p?.itemId);
    if (!it?.card) return;
    it.output = ((it.output || '') + str(p.delta)).slice(-8000);
    this._emit({ type: 'tool_execution_update', toolCallId: p.itemId, partialResult: { content: [{ type: 'text', text: it.output }] } });
    return;
   }
   case 'item/mcpToolCall/progress': {
    const it = this._threadItems.open.get(p?.itemId);
    if (!it?.card || !p?.message) return;
    this._emit({ type: 'tool_execution_update', toolCallId: p.itemId, partialResult: { content: [{ type: 'text', text: str(p.message) }] } });
    return;
   }
   case 'turn/plan/updated': { const phases = codexTodoPhases(p?.plan); if (phases) this._setPlan(phases); return; }
   case 'thread/tokenUsage/updated': {
    const u = p?.tokenUsage;
    if (!u) return;
    if (u.total?.totalTokens) this._totalTokens = Number(u.total.totalTokens) || this._totalTokens;
    const last = u.last || {};
    const ctx = (Number(last.inputTokens) || 0) + (Number(last.outputTokens) || 0);
    if (ctx) this._contextTokens = ctx;
    if (Number(u.modelContextWindow) > 0) this._contextWindow = Number(u.modelContextWindow);
    // `last` is one model request's usage: a turn's is the sum of its requests' (a resumed thread's first `total` also
    // holds the turns before it).
    if (turn) {
     const add = { input: Math.max(0, (Number(last.inputTokens) || 0) - (Number(last.cachedInputTokens) || 0)), output: Number(last.outputTokens) || 0, cacheRead: Number(last.cachedInputTokens) || 0, cacheWrite: Number(last.cacheWriteInputTokens) || 0, reasoning: Number(last.reasoningOutputTokens) || 0 };
     const u0 = turn.lastUsage || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
     turn.lastUsage = Object.fromEntries(Object.keys(add).map(k => [k, u0[k] + add[k]]));
     turn.tokens = (turn.tokens || 0) + (Number(last.totalTokens) || add.input + add.output + add.cacheRead);
    }
    this._emit({ type: 'codex_context', tokens: this._contextTokens, window: this._contextWindow });
    return;
   }
   case 'account/rateLimits/updated': this._rateUpdate(p); return;
   case 'error': {
    const e = p?.error || {};
    const m = str(e.message);
    if (p?.willRetry) {
     const a = /(\d+)\s*\/\s*(\d+)/.exec(m);
     this._emit({ type: 'auto_retry_start', attempt: a ? +a[1] : 1, maxAttempts: a ? +a[2] : 5, delayMs: 0, errorMessage: codexError(e.additionalDetails || m, e.codexErrorInfo) });
     if (turn) turn.retrying = true;
    } else if (turn) turn.error = codexError(m, e.codexErrorInfo);
    else this._emit({ type: 'notice', level: 'error', message: codexError(m, e.codexErrorInfo) });
    return;
   }
   case 'thread/name/updated': if (str(p?.threadName || p?.name).trim()) this._emit({ type: 'codex_title', title: str(p.threadName || p.name).trim() }); return;
   case 'thread/compacted': return;
   case 'model/rerouted': this._emit({ type: 'notice', level: 'info', message: `Codex answered on ${str(p?.toModel || p?.to || 'another model')}${p?.reason ? ` (${str(p.reason)})` : ''}.` }); return;
   case 'mcpServer/startupStatus/updated': {
    const st = str(p?.status);
    if (st === 'failed') this._diagnostics.add(codexDiagnostic(method, p, this._version));
    else if (st === 'ready' && this._diagnostics.found.delete('mcp:' + str(p?.name))) this._diagnostics.flushSoon();
    this._mcp ??= {};
    if (p?.name) this._mcp[p.name] = st;
    return;
   }
   // The user's own setup (config.toml, an agent role's file, a deprecated key): Codex runs on past it, so it is a
   // warning, gathered with the rest of the startup's into one (the thread that fails on a config reports its error).
   case 'configWarning': case 'deprecationNotice': this._diagnostics.add(codexDiagnostic(method, p, this._version || findCodex()?.version)); return;
   case 'warning': case 'guardianWarning': case 'windows/worldWritableWarning': {
    const d = codexDiagnostic(method, p, this._version);
    if (d) { this._diagnostics.add(d); return; }
    const text = str(p?.summary || p?.message || p?.details || '').replace(/\s+/g, ' ').trim();
    if (!text || DIAG_SHOWN.has('text:' + text)) return;
    DIAG_SHOWN.add('text:' + text);
    this._emit({ type: 'notice', level: 'warning', message: `Codex: ${text.slice(0, 500)}` });
    return;
   }
   case 'serverRequest/resolved': {
    // Codex answered a request itself (or withdrew it): its card goes.
    for (const [uiId, pnd] of [...this._requests.open]) if (pnd.rpcId === p?.requestId) { this._requests.open.delete(uiId); this._emit({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId }); }
    return;
   }
  }
 }

 // ── plan ───────────────────────────────────────────────────────────────────────────────────────────────────────────
 _setPlan(phases, restored = false) {
  this._todos = phases;
  this._emit({ type: 'codex_todos', phases, restored });
 }
 setTodos(phases) {
  this._todos = phases;
  this._todoReminder = this.s.codexTodoReminder = codexTodoReminder(phases);
  return { todoPhases: phases };
 }

 // ── approvals and questions ────────────────────────────────────────────────────────────────────────────────────────
 _request(method, p, rpcId) {
  switch (method) {
   case 'item/commandExecution/requestApproval': return this._requests.approval('command', p, rpcId);
   case 'item/fileChange/requestApproval': return this._requests.approval('file', p, rpcId);
   case 'item/permissions/requestApproval': return this._requests.approval('permissions', p, rpcId);
   case 'execCommandApproval': return this._requests.approval('command', { ...p, command: Array.isArray(p?.command) ? p.command.join(' ') : p?.command, legacy: true }, rpcId);
   case 'applyPatchApproval': return this._requests.approval('file', { ...p, legacy: true }, rpcId);
   case 'item/tool/requestUserInput': return this._requests.questions(p, rpcId);
   case 'mcpServer/elicitation/request': return this._requests.elicitation(p, rpcId);
  }
  throw new Error(`OMP Control Room does not handle ${method}.`);
 }
 answer(uiId, response) { return this._requests.answer(uiId, response); }
 subagents() { return this._subagents.list(); }
 cancelSubagent(id) { return this._subagents.cancel(id); }
 async steerSubagent() { throw new Error('Codex CLI subagents take messages from the main conversation only. Tell the main conversation what to change, or stop the subagent.'); }
 async messageSubagent() { return this.steerSubagent(); }

 // ── settings ───────────────────────────────────────────────────────────────────────────────────────────────────────
 // Model and level apply from the next turn (turn/start carries them); Codex keeps them for the turns after.
 async setModel(model, effort) {
  if (model === 'default') this._model = this.s.codexModel || this._configModel || this._models.find(m => m.isDefault)?.id || '';
  else if (model) this._model = model;
  if (effort !== undefined) this._effortChoice = effort || '';
  this._effort = codexEffort(this._effortChoice, this._modelInfo()?.efforts) || this._modelInfo()?.defaultEffort || this._effort;
  this._sessionFrame();
 }
 async setThinkingLevel(effort) { return this.setModel(null, effort); }
 async setThinking(effort) { return this.setModel(null, effort); }
 // Approvals follow the new mode at once; the sandbox from the next turn (a running one keeps its own).
 async setPermissionMode(mode) {
  if (!CODEX_PERMISSION_MODES.includes(mode)) throw error('Invalid permission mode.');
  this._mode = mode;
  if (this._readyFlag && !this._turn) {
   const pol = this._policy();
   await this.server.request('thread/settings/update', { threadId: this.threadId, approvalPolicy: pol.approvalPolicy, sandboxPolicy: pol.sandboxPolicy }, { timeout: 15000 }).catch(() => {});
  }
  return { mode, ...(this._turn ? { deferred: true } : {}) };
 }
 // /clear: a new thread in the same process.
 async newSession() {
  await this._whenReady();
  if (this._turn) throw error('Wait for Codex CLI to finish first.');
  this._requests.closeAll(true);
  this.threadId = '';
  this.rollout = '';
  this._todos = null;
  this._todoReminder = '';
  this._costMicros = 0;
  this._contextTokens = 0;
  this._subagents.byThread.clear();
  await this._openThread();
  this._sessionFrame();
 }
 async restore() { return {}; }
 async entries() { return { entries: [], leafId: null }; }
 async tree() { return { tree: [] }; }
 async lastAssistantText() { return { text: '' }; }
 async sessionStats() { return {}; }
 async branchMessages() { return { messages: [] }; }
 async setSessionName(name) { if (this.threadId && this.alive && name) await this.server.request('thread/name/set', { threadId: this.threadId, name: String(name).slice(0, 120) }, { timeout: 10000 }).catch(() => {}); }
 async setPref() {}

 async state() {
  const busy = !!this._turn;
  const win = this._contextWindow, tokens = this._contextTokens;
  return {
   isSettled: !busy && !this._requests.open.size,
   isStreaming: busy,
   isCompacting: false,
   ...(this._model || this._configModel ? { model: { id: this._model || this._configModel, provider: 'codex-cli' } } : {}),
   thinkingLevel: this._effort || undefined,
   contextUsage: { tokens, contextWindow: win, percent: win && tokens ? Math.min(100, tokens / win * 100) : undefined },
   contextTokens: tokens,
   contextWindow: win,
   commands: CODEX_COMMANDS,
   codexThreadId: this.threadId,
   permissionMode: this._mode,
   ...(this._todos ? { todoPhases: this._todos } : {}),
  };
 }
}

export function createCodexRunner(opts = {}) {
 return { start({ cwd, s, first, onEvent, onExit }) { return new CodexSession({ cwd, s, first, onEvent, onExit, ...opts }); } };
}

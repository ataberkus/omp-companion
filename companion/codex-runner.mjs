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
import { CodexServer, CODEX_CLIENT, CODEX_EFFORTS, CODEX_MIN_VERSION, codexUsageReport, codexConfigError, codexConfigFile, codexDiagnostic, codexDiagGroups, codexDiagSummary, findCodex, versionBelow, takeCodexConfigNote, codexComputerUsePipes, codexServedPipes, codexPipeAlive, codexDesktopAppRunning } from './codex-cli.mjs';
import { codexTool, codexToolResult, codexTodoPhases, codexApprovalTitle, codexUserText, codexStripReminders } from './codex-tools.mjs';
import { agyElicitQuestions, agyElicitContent, agyAnswerSummary } from './agy-runner.mjs';
import { guardReason, guardMessage } from './claude-git-guard.mjs';
import { CLAUDE_BASE_PROMPT } from './claude-runner.mjs';
import { codexPermissionMode, CODEX_PERMISSION_MODES, maxTimeMs } from './launch.mjs';
import { splitPdfRefs } from './pdfs.mjs';
import { isCopy, copyPrompt } from './folder-copy.mjs';
import { error } from './util.mjs';

const str = v => typeof v === 'string' ? v : '';
const STOP_GRACE_MS = 6000;
const SUB_MAX = 40;
const SUB_RUNNING = /run|start|pend|init/i;
// A Computer Use call that could not reach the Codex desktop app's pipe (node_repl's own wording).
const CUA_PIPE_ERROR = /Computer Use native pipe (?:is unavailable|closed before response|connection timed out)/i;
// Causes already told in this companion run (codexDiagnostic keys, or a warning's text): every session reads the same
// config.toml, so a new session, a restart or a resume does not tell them again; the session's header keeps them listed.
const DIAG_SHOWN = new Set();
// Codex reports its startup diagnostics as a burst of notifications: they are gathered for this long, then told as one.
const DIAG_SETTLE_MS = 1500;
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

// An MCP form elicitation that asks only to go ahead: a well-formed object schema with no fields (MCP's confirmation
// shape) and a message to show. Anything else malformed stays a form, which refuses it.
const plainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function elicitConfirmation(mode, schema, message) {
 return mode === 'form' && plainObject(schema) && schema.type === 'object' && plainObject(schema.properties)
  && !Object.keys(schema.properties).length && (schema.required == null || (Array.isArray(schema.required) && !schema.required.length))
  && !!str(message).trim();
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
  this._pendingUi = new Map();
  this._items = new Map();
  this._todos = Array.isArray(s.todos) && s.todos.length ? s.todos : null;
  this._todoReminder = str(s.codexTodoReminder);
  this._subs = new Map();
  this._rate = null;
  this._abortWaiters = [];
  this._diag = new Map();
  this._diagTimer = null;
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
  this._cuaPipes = codexComputerUsePipes().join('|');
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
  this._diagSoon();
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

 // Computer Use's pipe renamed (the Codex desktop app restarted): this process's MCP servers keep the old name, and neither
 // js_reset nor a new turn rereads it, so Codex CLI restarts here (same thread) before the next message. Not while the
 // pipe this process has is still served: the app did not move, only its config text changed.
 _followComputerUse() {
  if (this._cuaPipes === undefined || codexComputerUsePipes().join('|') === this._cuaPipes) return null;
  if (!this._cuaRestart && this._cuaPipes) {
   const served = codexServedPipes();
   if (this._cuaPipes.split('|').some(p => codexPipeAlive(p, served))) return null;
  }
  return this._cuaRestart ??= (async () => {
   const old = this.server;
   this.server = null;
   this._readyFlag = false;
   await old?.close(2000).catch(() => {});
   if (this.stopping) return;
   this.ready = this._start();
   this.ready.catch(() => {});
   await this.ready;
   if (this.stopping) { await this.server?.close(2000).catch(() => {}); return; }
   this._emit({ type: 'notice', level: 'info', message: 'The Codex desktop app was restarted, so Codex CLI was restarted too: Computer Use reaches the app again.' });
  })().finally(() => { this._cuaRestart = null; });
 }
 // What to do about a Computer Use call that could not reach the desktop app, by what is true now: which Computer Use
 // pipes are served (the app's, whatever the config says) and whether the app's process is open. The config naming no
 // live pipe never alone means the app is closed: an open app can have its Computer Use stopped, or not yet published.
 _computerUseHint() {
  const served = codexServedPipes();
  const mine = this._cuaPipes ? this._cuaPipes.split('|') : [];
  if (mine.some(p => codexPipeAlive(p, served))) return 'Computer Use: the Codex desktop app dropped the connection during this call; it is running and serves the pipe this Codex CLI uses. Send your message again to retry.';
  if (served?.length) {
   if (codexComputerUsePipes().some(p => codexPipeAlive(p, served))) return 'Computer Use: the Codex desktop app was restarted and listens on a new pipe this Codex CLI process does not know. Send your message again: the panel restarts Codex CLI first, so Computer Use reaches the app.';
   return 'Computer Use: the Codex desktop app is running on a new pipe but has not written it to its config yet, so Codex CLI cannot be pointed at it. Quit and reopen the Codex app, then send your message again: the panel restarts Codex CLI on the new pipe.';
  }
  const app = codexDesktopAppRunning();
  if (app === true) return 'Computer Use: the Codex desktop app is open but is not serving Computer Use right now (its Computer Use connection stopped, or Computer Use is turned off in the app). Turn Computer Use on in the app, or quit and reopen it, then send your message again; if it comes back under a new pipe, the panel restarts Codex CLI to reach it.';
  if (app === false) return 'Computer Use needs the Codex desktop app: Codex CLI controls the desktop through a pipe that app serves while it runs, and the app is not running now (closed or crashed). Open the Codex app and leave it open, then send your message again; if the app starts under a new pipe, the panel restarts Codex CLI to reach it.';
  return 'Computer Use: Codex CLI could not reach the Codex desktop app, and the panel could not tell whether the app is running. Make sure the Codex app is open with Computer Use on, then send your message again; if it runs under a new pipe, the panel restarts Codex CLI to reach it.';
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
  const restart = this._followComputerUse();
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
  this._closePendingUi(false);
  for (const [id, it] of [...this._items]) {
   if (!it.card) continue;
   this._items.delete(id);
   this._emit({ type: 'tool_execution_end', toolCallId: id, toolName: it.card.name, result: { content: [{ type: 'text', text: status === 'aborted' ? 'Cancelled.' : 'Did not finish.' }] }, isError: true });
  }
  this._items.clear();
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

 // ── startup diagnostics ────────────────────────────────────────────────────────────────────────────────────────────
 _diagnose(item) {
  if (!item) return;
  this._diag.set(item.key, item);
  this._diagSoon();
 }
 _diagSoon() {
  clearTimeout(this._diagTimer);
  this._diagTimer = setTimeout(() => this._diagFlush(), DIAG_SETTLE_MS);
  this._diagTimer.unref?.();
 }
 // The session's list (its header's "Codex config" indicator), and one warning for the causes this companion run has not
 // told yet: a toast and a phone banner, kept out of the transcript.
 _diagFlush() {
  this._diagTimer = null;
  if (this._closed) return;
  const items = [...this._diag.values()];
  const groups = codexDiagGroups(items);
  this._emit({ type: 'codex_diag', count: items.length, groups, config: codexConfigFile(), summary: codexDiagSummary(groups) });
  const fresh = items.filter(i => !DIAG_SHOWN.has(i.key));
  if (!fresh.length) return;
  for (const i of fresh) DIAG_SHOWN.add(i.key);
  this._emit({ type: 'notice', level: 'warning', kind: 'codex-config', chat: false, message: codexDiagSummary(codexDiagGroups(fresh)) });
 }

 abort({ wait = true } = {}) {
  this._queue.length = 0;
  this._closePendingUi(true);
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
  this._closePendingUi(true);
  const turn = this._turn;
  if (turn && !turn.settled) {
   turn.aborting = true;
   if (turn.codexId && this.alive) await this.server.request('turn/interrupt', { threadId: this.threadId, turnId: turn.codexId }, { timeout: 3000 }).catch(() => {});
   this._finish('aborted');
  }
  this._stopSubs();
  if (this.server) await this.server.close(2000);
  if (!this._closed) { this._closed = true; try { this.onExit?.(new Error('Codex CLI stopped.'), true); } catch {} }
 }

 _exit(code, signal, stderr) {
  const turn = this._turn;
  const midTurn = !!turn && !turn.settled && !turn.aborting;
  const msg = this.server?.exitMessage(code, signal) || 'Codex CLI stopped.';
  const full = midTurn ? `${codexError(msg)} The conversation so far is saved; press Retry last message to continue it.` : codexError(msg);
  this._closePendingUi(false);
  if (turn && !turn.settled) this._finish(turn.aborting ? 'aborted' : 'error', full);
  this._stopSubs();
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
  if (tid && this.threadId && tid !== this.threadId) { this._subNotify(method, p); return; }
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
    const it = this._items.get(p.itemId) || { reasoning: true, raw: false, summary: false };
    if (method === 'item/reasoning/textDelta') { if (it.summary) return; it.raw = true; } else it.summary = true;
    this._items.set(p.itemId, it);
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
   case 'item/started': this._itemStarted(p?.item, turn); return;
   case 'item/completed': this._itemCompleted(p?.item, turn); return;
   case 'item/commandExecution/outputDelta':
   case 'item/fileChange/outputDelta': {
    const it = this._items.get(p?.itemId);
    if (!it?.card) return;
    it.output = ((it.output || '') + str(p.delta)).slice(-8000);
    this._emit({ type: 'tool_execution_update', toolCallId: p.itemId, partialResult: { content: [{ type: 'text', text: it.output }] } });
    return;
   }
   case 'item/mcpToolCall/progress': {
    const it = this._items.get(p?.itemId);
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
    if (st === 'failed') this._diagnose(codexDiagnostic(method, p, this._version));
    else if (st === 'ready' && this._diag.delete('mcp:' + str(p?.name))) this._diagSoon();
    this._mcp ??= {};
    if (p?.name) this._mcp[p.name] = st;
    return;
   }
   // The user's own setup (config.toml, an agent role's file, a deprecated key): Codex runs on past it, so it is a
   // warning, gathered with the rest of the startup's into one (the thread that fails on a config reports its error).
   case 'configWarning': case 'deprecationNotice': this._diagnose(codexDiagnostic(method, p, this._version || findCodex()?.version)); return;
   case 'warning': case 'guardianWarning': case 'windows/worldWritableWarning': {
    const d = codexDiagnostic(method, p, this._version);
    if (d) { this._diagnose(d); return; }
    const text = str(p?.summary || p?.message || p?.details || '').replace(/\s+/g, ' ').trim();
    if (!text || DIAG_SHOWN.has('text:' + text)) return;
    DIAG_SHOWN.add('text:' + text);
    this._emit({ type: 'notice', level: 'warning', message: `Codex: ${text.slice(0, 500)}` });
    return;
   }
   case 'serverRequest/resolved': {
    // Codex answered a request itself (or withdrew it): its card goes.
    for (const [uiId, pnd] of [...this._pendingUi]) if (pnd.rpcId === p?.requestId) { this._pendingUi.delete(uiId); this._emit({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId }); }
    return;
   }
  }
 }

 _itemStarted(item, turn) {
  if (!item?.id) return;
  if (item.type === 'contextCompaction') { this._emit({ type: 'auto_compaction_start' }); return; }
  if (item.type === 'enteredReviewMode') { this._emit({ type: 'notice', level: 'info', message: `Codex is reviewing: ${str(item.review).slice(0, 300) || 'the changes'}` }); return; }
  const card = codexTool(item);
  if (!card || !turn) { if (card) this._items.set(item.id, { card, item }); return; }
  // What Codex said before this call ends there, so the card follows it in the chat.
  this._flushText(turn);
  this._items.set(item.id, { card, item });
  this._emit({ type: 'tool_execution_start', toolCallId: item.id, toolName: card.name, args: card.args, ...(card.intent ? { intent: card.intent } : {}) });
  if (item.type === 'collabAgentToolCall') this._collab(item);
 }

 _itemCompleted(item, turn) {
  if (!item?.id) return;
  switch (item.type) {
   case 'userMessage': {
    if (!turn) return;
    const said = codexStripReminders(codexUserText(item.content).text).trim();
    const i = turn.steers.findIndex(st => st.sent && (st.message.trim() === said || said.endsWith(st.message.trim())));
    if (i >= 0) { const [st] = turn.steers.splice(i, 1); this._flushText(turn); this._userShown(st); }
    return;
   }
   case 'agentMessage': {
    if (!turn) return;
    // The full text, when deltas were missed (or none came).
    if (!turn.text && str(item.text)) turn.text = item.text;
    this._flushText(turn);
    return;
   }
   case 'plan': {
    if (!turn) return;
    if (!turn.text && str(item.text)) turn.text = item.text;
    this._flushText(turn);
    return;
   }
   case 'reasoning': {
    const it = this._items.get(item.id);
    this._items.delete(item.id);
    if (turn && !it && Array.isArray(item.summary) && item.summary.length) turn.thinking += (turn.thinking ? '\n\n' : '') + item.summary.join('\n\n');
    return;
   }
   case 'contextCompaction': this._emit({ type: 'auto_compaction_end' }); return;
   case 'exitedReviewMode': {
    if (!turn) return;
    if (str(item.review)) { turn.text += (turn.text ? '\n\n' : '') + item.review; this._flushText(turn); }
    return;
   }
   case 'enteredReviewMode': return;
  }
  const known = this._items.get(item.id);
  const card = known?.card || codexTool(item);
  if (!card) return;
  this._items.delete(item.id);
  if (!known && turn) {
   this._flushText(turn);
   this._emit({ type: 'tool_execution_start', toolCallId: item.id, toolName: card.name, args: card.args, ...(card.intent ? { intent: card.intent } : {}) });
  }
  const r = codexToolResult(item);
  const denied = known?.denied;
  if (denied) r.content.unshift({ type: 'text', text: denied });
  // Computer Use could not reach the Codex desktop app: what that means and what to do, on the card and once a turn as an error.
  if (item.type === 'mcpToolCall' && r.isError && r.content.some(c => CUA_PIPE_ERROR.test(str(c?.text)))) {
   const hint = this._computerUseHint();
   r.content.unshift({ type: 'text', text: hint });
   if (turn && !turn.cuaHinted) { turn.cuaHinted = true; this._emit({ type: 'notice', level: 'error', message: hint }); }
  }
  this._emit({ type: 'tool_execution_end', toolCallId: item.id, toolName: card.name, result: { content: r.content, ...(r.details ? { details: r.details } : {}) }, isError: r.isError || !!denied });
  if (item.type === 'collabAgentToolCall') this._collab(item);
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
   case 'item/commandExecution/requestApproval': return this._approval('command', p, rpcId);
   case 'item/fileChange/requestApproval': return this._approval('file', p, rpcId);
   case 'item/permissions/requestApproval': return this._approval('permissions', p, rpcId);
   case 'execCommandApproval': return this._approval('command', { ...p, command: Array.isArray(p?.command) ? p.command.join(' ') : p?.command, legacy: true }, rpcId);
   case 'applyPatchApproval': return this._approval('file', { ...p, legacy: true }, rpcId);
   case 'item/tool/requestUserInput': return this._questions(p, rpcId);
   case 'mcpServer/elicitation/request': return this._elicitation(p, rpcId);
  }
  throw new Error(`OMP Control Room does not handle ${method}.`);
 }

 _sub(p) { const tid = str(p?.threadId); return tid && tid !== this.threadId ? this._subs.get(tid) : null; }

 _approval(kind, p, rpcId) {
  const legacy = p?.legacy === true;
  const dec = d => legacy ? { decision: { accept: 'approved', acceptForSession: 'approved_for_session', decline: 'denied', cancel: 'abort' }[d] } : kind === 'permissions'
   ? (d === 'accept' || d === 'acceptForSession' ? { permissions: { ...(p.permissions?.network ? { network: p.permissions.network } : {}), ...(p.permissions?.fileSystem ? { fileSystem: p.permissions.fileSystem } : {}) }, scope: d === 'acceptForSession' ? 'session' : 'turn' } : { permissions: {}, scope: 'turn' })
   : { decision: d };
  const known = this._items.get(str(p?.itemId))?.item;
  // The git guard first: no mode or auto-approve lets a branch or worktree command through.
  if (kind === 'command') {
   const cmd = str(p?.command) || str(known?.command);
   const g = cmd ? guardReason(cmd, str(p?.cwd) || this.cwd) : '';
   if (g) {
    const msg = guardMessage(g);
    const it = this._items.get(str(p?.itemId));
    if (it) it.denied = msg;
    this._emit({ type: 'notice', level: 'warning', message: `Refused: \`${g.command.slice(0, 200)}\` would ${g.why}.` });
    // Codex hears why with its next step, so it carries on without the branch step.
    const turn = this._turn;
    if (turn?.codexId && !turn.aborting) void this.server.request('turn/steer', { threadId: this.threadId, input: [{ type: 'text', text: msg, text_elements: [] }], expectedTurnId: turn.codexId }).catch(() => {});
    return dec('decline');
   }
  }
  if (this._mode === 'bypassPermissions' || this.s.autoApprove) {
   if (this.s.autoApprove && this._mode !== 'bypassPermissions') this._emit({ type: 'notice', level: 'info', message: `Auto-approved: ${codexApprovalTitle(kind, p, known).replace(/^Allow /, '').replace(/\?.*$/, '')}` });
   return dec('accept');
  }
  const sub = this._sub(p);
  const title = (sub ? 'Subagent · ' : '') + codexApprovalTitle(kind, p, known);
  const options = kind === 'permissions' ? ['Allow for this turn', 'Allow for this session', 'Deny'] : ['Allow once', 'Always allow in this session', 'Deny'];
  const decisions = ['accept', 'acceptForSession', 'decline'];
  const uiId = `codex-perm-${rpcId}-${randomUUID().slice(0, 8)}`;
  const itemId = str(p?.itemId);
  this._pendingUi.set(uiId, {
   rpcId,
   cancel: send => { this._pendingUi.delete(uiId); if (send) this.server?.respond(rpcId, dec('cancel')); },
   answer: response => {
    this._pendingUi.delete(uiId);
    let d = 'decline';
    if (!response?.cancelled) {
     const idx = typeof response?.selectedIndex === 'number' ? response.selectedIndex : options.indexOf(response?.value);
     d = decisions[idx >= 0 ? idx : 2] || 'decline';
    }
    if (d === 'decline') { const it = this._items.get(itemId); if (it) it.denied = `Permission denied: you did not allow this ${kind === 'command' ? 'command' : kind === 'file' ? 'change' : 'request'}.`; }
    this.server?.respond(rpcId, dec(d));
   },
  });
  this._emit({ type: 'extension_ui_request', id: uiId, method: 'select', title, options, optionDetails: kind === 'command' && p?.cwd ? [{ description: `Runs in ${p.cwd}` }, { description: 'Codex runs this command again without asking, for the rest of this session.' }, { description: 'Codex is told you refused and carries on without it.' }] : [] });
  return undefined;
 }

 // request_user_input: Codex's own question tool. Questions always reach the user (no mode answers them).
 _questions(p, rpcId) {
  const list = Array.isArray(p?.questions) ? p.questions.slice(0, 30) : [];
  if (!list.length) return { answers: {} };
  const questions = list.map((q, i) => ({
   id: str(q.id) || `q${i + 1}`,
   question: str(q.question) || str(q.header) || 'Question',
   ...(str(q.header) && str(q.header) !== str(q.question) ? { header: str(q.header).slice(0, 60) } : {}),
   multi: false,
   options: (Array.isArray(q.options) ? q.options : []).slice(0, 50).map(o => ({ label: str(o?.label), ...(str(o?.description) ? { description: str(o.description) } : {}) })).filter(o => o.label),
   ...(q.isSecret ? { secret: true } : {}),
  }));
  const uiId = `codex-ask-${rpcId}-${randomUUID().slice(0, 8)}`;
  this._pendingUi.set(uiId, {
   rpcId,
   cancel: send => { this._pendingUi.delete(uiId); if (send) this.server?.respond(rpcId, { answers: {} }); },
   answer: response => {
    this._pendingUi.delete(uiId);
    const answers = {};
    if (!response?.cancelled) for (const q of questions) {
     const a = (Array.isArray(response?.answers) ? response.answers : []).find(x => x?.id === q.id) || {};
     const vals = [...(Array.isArray(a.selectedOptions) ? a.selectedOptions : []), str(a.customInput).trim()].filter(Boolean);
     answers[q.id] = { answers: vals };
    }
    if (!response?.cancelled) this._emit({ type: 'notice', level: 'info', message: agyAnswerSummary(questions, response?.answers).slice(0, 4000) });
    this.server?.respond(rpcId, { answers });
   },
  });
  this._emit({ type: 'extension_ui_request', id: uiId, method: 'ask', questions });
  return undefined;
 }

 // An MCP server asking the user: a form is a question card; a form with no fields is a Yes / No confirmation (shown even
 // under Auto-approve or Full access: only the user's Yes accepts it); a URL to open is a card with the link.
 _elicitation(p, rpcId) {
  const server = str(p?.serverName) || 'An MCP server';
  if (p?.mode === 'url' && /^https?:\/\//i.test(str(p.url))) {
   const uiId = `codex-url-${rpcId}-${randomUUID().slice(0, 8)}`;
   this._pendingUi.set(uiId, {
    rpcId,
    cancel: send => { this._pendingUi.delete(uiId); if (send) this.server?.respond(rpcId, { action: 'cancel', content: null, _meta: null }); },
    answer: response => { this._pendingUi.delete(uiId); const ok = !response?.cancelled && (response?.selectedIndex === 0 || response?.value === 'Done'); this.server?.respond(rpcId, { action: ok ? 'accept' : 'decline', content: null, _meta: null }); },
   });
   this._emit({ type: 'extension_ui_request', id: uiId, method: 'select', title: `${server}: ${str(p.message).slice(0, 300) || 'open this link'}\n${p.url}`, options: ['Done', 'Decline'] });
   return undefined;
  }
  const mode = p?.mode === 'openai/form' || p?.mode === 'openaiForm' ? 'form' : p?.mode ?? 'form';
  if (elicitConfirmation(mode, p?.requestedSchema, p?.message)) {
   const uiId = `codex-confirm-${rpcId}-${randomUUID().slice(0, 8)}`;
   const title = `${this._sub(p) ? 'Subagent · ' : ''}${server} asks for confirmation`;
   // A server that can remember the answer lists how in _meta.persist (Computer Use: 'session' = this conversation,
   // 'always' = every conversation); the chosen one goes back as _meta.persist and the server stops asking.
   const persist = Array.isArray(p?._meta?.persist) ? ['session', 'always'].filter(k => p._meta.persist.includes(k)) : [];
   const choices = [
    { label: 'Yes', persist: null },
    ...persist.map(k => k === 'session'
     ? { label: 'Yes, for this conversation', persist: k, description: 'It does not ask again in this conversation.' }
     : { label: 'Always allow', persist: k, description: 'It does not ask again, in any conversation.' }),
    { label: 'No', persist: null },
   ];
   this._pendingUi.set(uiId, {
    rpcId,
    cancel: send => { this._pendingUi.delete(uiId); if (send) this.server?.respond(rpcId, { action: 'cancel', content: null, _meta: null }); },
    answer: response => {
     this._pendingUi.delete(uiId);
     if (response?.cancelled) { this.server?.respond(rpcId, { action: 'cancel', content: null, _meta: null }); return; }
     if (!persist.length) {
      const ok = response?.confirmed === true;
      this.server?.respond(rpcId, { action: ok ? 'accept' : 'decline', content: ok ? {} : null, _meta: null });
      return;
     }
     const idx = typeof response?.selectedIndex === 'number' ? response.selectedIndex : choices.findIndex(c => c.label === response?.value);
     const c = choices[idx];
     const ok = !!c && idx !== choices.length - 1;
     this.server?.respond(rpcId, { action: ok ? 'accept' : 'decline', content: ok ? {} : null, _meta: ok && c.persist ? { persist: c.persist } : null });
    },
   });
   this._emit(persist.length
    ? { type: 'extension_ui_request', id: uiId, method: 'select', title: `${title}\n${p.message.trim()}`, options: choices.map(c => c.label), optionDetails: choices.map(c => ({ description: c.description || '' })) }
    : { type: 'extension_ui_request', id: uiId, method: 'confirm', title, message: p.message.trim() });
   return undefined;
  }
  const parsed = agyElicitQuestions({ mode, requestedSchema: p?.requestedSchema, message: p?.message });
  if (parsed.error) { this._emit({ type: 'notice', level: 'warning', message: `${server} asked something the panel cannot show (${parsed.error}); it was declined.` }); return { action: 'decline', content: null, _meta: null }; }
  if (str(p?.message) && parsed.questions.length > 1) parsed.questions[0].header = parsed.questions[0].header || str(p.message).slice(0, 60);
  const uiId = `codex-elicit-${rpcId}-${randomUUID().slice(0, 8)}`;
  this._pendingUi.set(uiId, {
   rpcId,
   cancel: send => { this._pendingUi.delete(uiId); if (send) this.server?.respond(rpcId, { action: 'cancel', content: null, _meta: null }); },
   answer: response => {
    this._pendingUi.delete(uiId);
    if (response?.cancelled) { this.server?.respond(rpcId, { action: 'decline', content: null, _meta: null }); return; }
    this.server?.respond(rpcId, { action: 'accept', content: agyElicitContent(parsed.fields, response?.answers), _meta: null });
   },
  });
  this._emit({ type: 'extension_ui_request', id: uiId, method: 'ask', questions: parsed.questions });
  return undefined;
 }

 _closePendingUi(reply = true) {
  for (const [uiId, pnd] of [...this._pendingUi]) {
   this._pendingUi.delete(uiId);
   this._emit({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
   pnd.cancel(reply);
  }
 }
 answer(uiId, response) {
  const pnd = this._pendingUi.get(uiId);
  if (!pnd) return false;
  pnd.answer(response);
  return true;
 }

 // ── subagents (Codex's spawn_agent: child threads) ─────────────────────────────────────────────────────────────────
 _subRec(id) {
  let r = this._subs.get(id);
  if (r) return r;
  r = { id, agent: 'subagent', description: '', prompt: '', status: 'started', startedAt: Date.now(), endedAt: 0, model: '', effort: '', turnId: '', sessionFile: '', toolCount: 0, currentTool: '', lastIntent: '', summary: '', thinking: '', tokens: 0 };
  this._subs.set(id, r);
  while (this._subs.size > SUB_MAX) { const old = [...this._subs.values()].find(x => !SUB_RUNNING.test(x.status)) || this._subs.values().next().value; this._subs.delete(old.id); }
  return r;
 }
 _subView(r) {
  const running = SUB_RUNNING.test(r.status);
  return { id: r.id, agent: r.agent, description: r.description, status: r.status, sessionFile: r.sessionFile, parentToolCallId: r.callId || r.id, steerable: false, lastUpdate: r.updatedAt || r.startedAt,
   progress: { id: r.id, status: r.status, model: r.model, effort: r.effort, tokens: r.tokens, toolCount: r.toolCount, ...(running && r.currentTool ? { currentTool: r.currentTool } : {}), ...(running && r.lastIntent ? { lastIntent: r.lastIntent } : {}), durationMs: (r.endedAt || Date.now()) - r.startedAt, startedAt: new Date(r.startedAt).toISOString(), ...(r.summary ? { summary: r.summary } : {}) } };
 }
 _subEmit(r) { r.updatedAt = Date.now(); this._emit({ type: 'subagent_lifecycle', payload: this._subView(r) }); }
 _subEnd(r, status, summary) {
  if (SUB_RUNNING.test(r.status)) { r.status = status; r.endedAt = Date.now(); }
  if (summary && !r.summary) r.summary = summary.slice(0, 4000);
  r.currentTool = '';
  if (r.thinking) this._emit({ type: 'subagent_event', payload: { id: r.id, event: { type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: r.thinking.slice(-40000) }], timestamp: Date.now() } } } });
  this._subEmit(r);
 }
 _stopSubs() { for (const r of this._subs.values()) if (SUB_RUNNING.test(r.status)) this._subEnd(r, 'stopped'); }
 _collab(item) {
  const ids = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
  const states = item.agentsStates || {};
  for (const id of ids) {
   const fresh = !this._subs.has(id);
   const r = this._subRec(id);
   if (item.tool === 'spawnAgent') {
    r.callId = r.callId || item.id;
    if (item.prompt && !r.prompt) { r.prompt = str(item.prompt).slice(0, 4000); r.description = r.description || str(item.prompt).split('\n')[0].slice(0, 300); }
    if (item.model) r.model = str(item.model);
    if (item.reasoningEffort) r.effort = str(item.reasoningEffort);
   }
   if (fresh) { this._subEmit(r); r.status = 'running'; }
   const st = states[id];
   if (st?.status) {
    const map = { pendingInit: 'started', running: 'running', interrupted: 'stopped', completed: 'completed', errored: 'failed', shutdown: 'completed', notFound: 'failed' };
    const next = map[st.status] || r.status;
    if (SUB_RUNNING.test(next)) r.status = next; else this._subEnd(r, next, str(st.message));
   }
   this._subEmit(r);
  }
 }
 // A child thread's own notifications: its progress, reasoning and end on its Activity card.
 _subNotify(method, p) {
  const id = str(p?.threadId);
  if (!id) return;
  const r = this._subs.get(id) || (method === 'thread/started' || method === 'turn/started' ? this._subRec(id) : null);
  if (!r) return;
  switch (method) {
   case 'thread/started': {
    const t = p.thread || {};
    if (t.path) r.sessionFile = t.path;
    if (t.agentNickname || t.agentRole) r.agent = [t.agentNickname, t.agentRole].filter(Boolean).join(' · ') || r.agent;
    if (r.status === 'started') { this._subEmit(r); r.status = 'running'; }
    break;
   }
   case 'turn/started': r.turnId = str(p?.turn?.id); if (!SUB_RUNNING.test(r.status)) { r.status = 'running'; r.endedAt = 0; } break;
   case 'turn/completed': { const st = str(p?.turn?.status); r.turnId = ''; this._subEnd(r, st === 'interrupted' ? 'stopped' : st === 'failed' ? 'failed' : 'completed'); return; }
   case 'item/started': {
    const card = codexTool(p.item);
    if (card) { r.toolCount++; r.currentTool = card.name; r.lastIntent = (card.intent || card.args?.command || card.args?.path || card.args?.query || '').toString().split('\n')[0].slice(0, 300); }
    break;
   }
   case 'item/completed': {
    if (p.item?.type === 'agentMessage' && str(p.item.text)) r.summary = str(p.item.text).slice(0, 4000);
    if (codexTool(p.item)) r.currentTool = '';
    break;
   }
   case 'item/reasoning/summaryTextDelta': case 'item/reasoning/textDelta': {
    r.thinking = (r.thinking + str(p.delta)).slice(-40000);
    this._emit({ type: 'subagent_event', payload: { id: r.id, event: { type: 'message_update', message: { role: 'assistant', content: [{ type: 'thinking', thinking: r.thinking }], timestamp: Date.now() } } } });
    return;
   }
   case 'thread/tokenUsage/updated': r.tokens = Number(p?.tokenUsage?.total?.totalTokens) || r.tokens; break;
   default: return;
  }
  this._subEmit(r);
 }
 async subagents() { return { subagents: [...this._subs.values()].map(r => this._subView(r)) }; }
 // Stop one subagent: its own turn is interrupted; when that is not known yet, the main turn running it stops.
 async cancelSubagent(id) {
  const r = this._subs.get(id);
  if (!r || !SUB_RUNNING.test(r.status)) return { cancelled: false };
  if (r.turnId && this.alive) {
   try { await this.server.request('turn/interrupt', { threadId: id, turnId: r.turnId }, { timeout: 10000 }); this._subEnd(r, 'stopped'); return { cancelled: true, scope: 'subagent' }; } catch {}
  }
  if (this._turn) { await this.abort({ wait: false }); this._subEnd(r, 'stopped'); return { cancelled: true, scope: 'turn' }; }
  return { cancelled: false };
 }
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
  this._closePendingUi(true);
  this.threadId = '';
  this.rollout = '';
  this._todos = null;
  this._todoReminder = '';
  this._costMicros = 0;
  this._contextTokens = 0;
  this._subs.clear();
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
   isSettled: !busy && !this._pendingUi.size,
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

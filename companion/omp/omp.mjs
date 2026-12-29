// OMP runs inside the companion's own process through its SDK: each live session is an AgentSession, built the way
// `omp` builds its own (same CLI flag semantics), and driven with direct calls; its events arrive as plain objects.
// OMP's SDK is TypeScript that needs Bun, so this module only loads OMP when a session starts under Bun.
// The plan, goal, side-question, subagent, prompt-result and settle controllers are OMP's own in-process classes
// (shipped under modes/rpc/); the companion uses them so it behaves exactly like OMP's other hosts. OMP builds without
// the /goal or plan-mode hosts get the companion's (goal-host.mjs, plan-host.mjs), built on OMP's goal controller and the
// TUI's plan-mode pieces; built-ins OMP ships only for its terminal UI run on the companion's hosts (command-hosts.mjs).
import { sdkFile } from './omp-compat.mjs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { unhostedMessage } from './hosts/command-hosts.mjs';
import { pinSdk, ompSources, setAside, versionAt } from './omp-sdk.mjs';
import { customUI } from './hosts/custom-ui.mjs';
import { treeRoot } from './irc-scope.mjs';
import { loadFirst } from './omp-runtime.mjs';
import { plain, message } from '../core/util.mjs';
import { OmpPlanMode } from './omp-plan-mode.mjs';
import { OmpCommands } from './omp-commands.mjs';
import { OmpModels } from './omp-models.mjs';

export const NOT_RUNNING = 'OMP process is not running.';
const LOAD_MS = 5 * 60_000, READY_MS = 90_000;
// The OMP extension every panel session loads: refuses tool calls that would create, switch, rename or delete a branch
// or worktree (omp-git-guard.mjs).
const GIT_GUARD = fileURLToPath(new URL('./omp-git-guard.mjs', import.meta.url));
// OMP's worktree settings, held off on each session's settings copy (#open). Settings an older OMP lacks are skipped.
const PANEL_WORKTREE_SETTINGS = [['task.isolation.enabled', false], ['worktree.onStart', 'off'], ['worktree.clone', false]];

/**
 * The companion's OMP: `start` opens one session. `entry` is OMP_BIN: a checkout's cli.ts selects that checkout's SDK;
 * otherwise sessions load the newest OMP SDK installed under `dataDir` by syncOmpSdk, else the bundled one.
 */
export function ompHost(entry, { dataDir } = {}) {
 // Chosen once per process, so sessions never mix two OMP copies (an SDK installed meanwhile counts from the next start).
 let loaded, pendingSrc, loadedSrc, skippedVersion;
 const load = () => loaded ??= (async () => {
  const sources = ompSources(entry, dataDir);
  pendingSrc = sources[0];
  pinSdk(dataDir, pendingSrc);
  // A newer copy that does not load is set aside (omp-sdk.mjs setAside): the next start neither imports it nor warns again.
  const rt = await loadFirst(sources, (src, e) => { if (dataDir) void setAside(dataDir, src, e.message); });
  loadedSrc = rt.src;
  // Remember an unimportable newer copy so drift checks don't restart in a loop.
  if (sources[0] && rt.src !== sources[0]) skippedVersion = versionAt(sources[0]);
  return rt;
 })().catch(e => { loaded = undefined; pendingSrc = undefined; throw e; });
 return {
  // Loads OMP ahead of the first session so opening one does not pay for the import.
  warm() { if (process.versions.bun) load().catch(() => {}); },
  /** The OMP SDK version this process uses (loaded, loading, or next to load). */
  sdkVersion() {
   if (loadedSrc || pendingSrc) return versionAt(loadedSrc ?? pendingSrc);
   try { return versionAt(ompSources(entry, dataDir)[0]); } catch { return undefined; }
  },
  /** Version of a newer SDK copy that failed to load in this process, if any. */
  sdkSkippedVersion() { return skippedVersion; },
  /** Available chat model selectors in the loaded SDK (`provider/id`), or null when not loaded under Bun. */
  async sdkModels() {
   if (!process.versions.bun) return null;
   try {
    const rt = await load();
    await rt.modelRegistry.awaitBackgroundRefresh();
    return rt.modelRegistry.getAvailable('chat').map(m => `${m.provider}/${m.id}`);
   } catch { return null; }
  },
  /** Device IDs are opaque. Settings uses the SDK's display names, just like the live device picker. */
  async liveChoices() {
   if (!process.versions.bun) return {};
   const rt = await load();
   const [voices, devices] = await Promise.all([rt.optional(sdkFile.liveVoices), rt.optional(sdkFile.liveDevices)]);
   return { 'live.voice': voices?.LIVE_VOICE_OPTIONS, ...Object.fromEntries(devices?.liveDeviceSettingOptions() ?? []) };
  },
  /** Returns the session at once; `ready` settles when it can take commands. */
  start({ cwd, args, onEvent, onExit }) { return new OmpSession(load, cwd, args, onEvent, onExit); },
  /** Configured MCP servers (mcp-config.mjs `list`): scopes [{ cwd, project? }]. */
  async mcpServers(scopes) { return (await (await load()).mcpConfig()).list(scopes); },
  /** Turns one MCP server on or off in OMP's config: { cwd, project, name, enabled }. */
  async setMcpEnabled(options) { return (await (await load()).mcpConfig()).setEnabled(options); },
  /** PIDs of the processes the OMP shells of these OMP session ids still hold (background jobs included: a stopped
   *  session's shells are kept while one runs). Empty when OMP is not loaded in this process. */
  async heldPids(ids) {
   const shells = await part(sdkFile.bashExecutor);
   if (typeof shells?.heldShellProcesses !== 'function') return [];
   return ids.flatMap(id => { try { return shells.heldShellProcesses(id).map(p => p.pid); } catch { return []; } });
  },
  /** Stops OMP's language servers working in dir (every session shares them, and they outlive the session that started
   *  them) and waits until they have exited. */
  async stopLsp(dir) {
   const lsp = await part(sdkFile.lspClient);
   if (typeof lsp?.shutdownStaleClients !== 'function') return;
   await lsp.shutdownStaleClients(dir, []).catch(e => console.error(`Could not stop the language servers in ${dir}: ${e.message}`));
  },
  /** Whether OMP is loaded (or loading) in this process: only then can it have started processes. */
  get loaded() { return !!loaded; },
 };
 // One of OMP's modules, from the copy this process loaded; null when none is loaded (nothing of it runs) or it lacks the file.
 async function part(rel) {
  if (!loaded) return null;
  const rt = await loaded.catch(() => null);
  return await rt?.optional(rel)?.catch(() => null) ?? null;
 }
}

// Ghost-text query like OMP's TUI editor: only at the end of a line.
function wordQueryAt(words, text, cursor) {
 if (cursor < text.length && text[cursor] !== '\n') return undefined;
 const lines = text.split('\n');
 let line = 0, start = 0;
 while (start + lines[line].length < cursor) start += lines[line++].length + 1;
 return words.wordCompletionQuery(lines, line, cursor - start);
}

class OmpSession {
 // What model choices need of this session.
 #models = new OmpModels((self => ({
   get planMode() { return self.#planMode; }, get rt() { return self.#rt; }, get session() { return self.#session; },
   guard: (...args) => self.#guard(...args), serial: (...args) => self.#serial(...args),
 }))(this));
 // What slash commands and message input need of this session.
 #slash = new OmpCommands((self => ({
   get custom() { return self.#custom; }, get gate() { return self.#gate; }, get hosted() { return self.#hosted; },
   get mcp() { return self.#mcp; }, get plan() { return self.#plan; }, get results() { return self.#results; },
   get rt() { return self.#rt; }, get session() { return self.#session; }, get shutdown() { return self.#shutdown; },
   get tracker() { return self.#tracker; }, get alive() { return self.alive; },
   eachHost: (...args) => self.#eachHost(...args), emit: (...args) => self.#emit(...args),
   track: (...args) => self.#track(...args),
 }))(this));
 // What plan mode needs of this session.
 #planMode = new OmpPlanMode((self => ({
   get plan() { return self.#plan; }, get ui() { return self.#ui; }, get alive() { return self.alive; },
   accept: (...args) => self.#slash.accept(...args), changeNow: (...args) => self.#changeNow(...args),
   emit: (...args) => self.#emit(...args), serial: (...args) => self.#serial(...args),
   track: (...args) => self.#track(...args),
 }))(this));
 alive = true; stopping = false; startedAt = Date.now();
 #onEvent; #onExit; #rt; #session; #opened = false; #opening; #closed; #closeDone; #dead; #exitError; #shutdown = false; #tail = Promise.resolve(); #tasks = new Set(); #disposing = false; #exited = false;
 #pending; #ui; #ownUi; #gate; #predictor; #btw; #goal; #results; #settle; #scheduled; #subagents; #plan; #tracker; #persistFailure;   
 // Hosted built-ins (command-hosts.mjs), the session's MCP manager and event buses, and the abort controllers of built-in
 // commands still running (OMP 18.12.6 RPC semantics: host abort and shutdown tear them down).
 #hosted = [];  #mcp; #buses;  
 // Components open through ctx.ui.custom (custom-ui.mjs).
 #custom;

 constructor(load, cwd, args, onEvent, onExit) {
  this.#onEvent = onEvent; this.#onExit = onExit;
  this.#closed = new Promise(resolve => { this.#closeDone = resolve; });
  this.#dead = new Promise((_, reject) => { this.#exitError = reject; });
  this.#dead.catch(() => {});
  let timer, expire;
  // Like a stuck OMP process that was killed: the runner is being stopped, not crashing. Loading OMP (thousands of files, in
  // a session host's own process) has its own deadline, so a cold disk or an antivirus scan does not use up the session's.
  const late = new Promise((_, reject) => { expire = (ms, what) => { clearTimeout(timer); timer = setTimeout(() => { this.stopping = true; reject(new Error(`OMP did not ${what} within ${ms / 1000} seconds. Check your OMP installation.`)); }, ms); }; });
  expire(LOAD_MS, 'load');
  const opening = this.#opening = (async () => { const rt = await load(); if (this.alive) expire(READY_MS, 'become ready'); return this.#open(rt, cwd, args); })();
  this.ready = Promise.race([opening, late, this.#dead]).finally(() => clearTimeout(timer));
  this.ready.catch(e => {
   this.#exit(e);
   // A session that finishes opening after its deadline is closed straight away.
   opening.then(() => this.#dispose(e), () => this.#closeDone());
  });
 }
 /** Settles once the session is disposed and onExit has run. */
 get closed() { return this.#closed; }
 /** OMP's id for the session it has open now (its shells are keyed by it); undefined until it is open. */
 get ompSessionId() { return this.#opened ? this.#session.sessionManager?.getSessionId?.() : undefined; }

 #emit(frame) { if (this.#disposing && frame.type !== 'notice') return; try { this.#onEvent(frame); } catch (e) { console.error('Companion event handler failed:', e); } }
 #exit(error) {
  this.alive = false; this.#exitError(error);
  if (this.#exited) return;
  this.#exited = true;
  try { this.#onExit(error, this.stopping); } catch (e) { console.error(e); }
 }

 async #open(rt, cwd, args) {
  this.#rt = rt;
  const { main, cliArgs, sdk, bus } = rt;
  const parsed = cliArgs.parseArgs(args);
  parsed.cwd = cwd;
  const settings = await rt.settings.cloneForCwd(cwd);
  // The launch flags runRootCommand applies to its settings, on this session's copy only.
  if (parsed.approvalMode) rt.toolSettings.cfgToolsApprovalMode.override(settings, parsed.approvalMode);
  for (const setting of rt.configRegistry.all()) if (setting.definition.protocolDefault?.includes('rpc')) setting.pinDefault(settings);
  if (parsed.smol || parsed.slow || parsed.plan) settings.overrideModelRoles({ smol: parsed.smol, slow: parsed.slow, plan: parsed.plan });
  // OMP's own worktree system stays off in a panel session, as Claude Code's does (claude-runner.mjs): the companion's
  // omp-web/<id> worktree or folder copy, chosen on New session, is the only isolation a session gets. No isolated
  // subagents, no worktree at start, no clone-first `git worktree add` (refused anyway by omp-git-guard.mjs). This
  // session's settings copy only: `omp worktree` on the Tools page runs the CLI with the user's own settings.
  for (const [id, value] of PANEL_WORKTREE_SETTINGS) rt.configRegistry.lookup(id)?.override(settings, value);
  const scoped = await main.resolveScopedModels(parsed, rt.modelRegistry, settings);
  main.normalizeContinueSessionArgs(parsed, args);
  // A new session (no --resume/--continue) gets no session manager here and OMP would make one inside createAgentSession,
  // leaving the session without an agent id: OMP then registers it as the process's "Main" agent, which is shown every
  // other session's subagent traffic and receives messages their subagents send "Main". Made here as OMP would, it gets
  // its own id like every other session.
  const resumed = await main.createSessionManager(parsed, cwd, settings, async () => 'unavailable', { nativeFlagOwnership: 'preliminary' });
  if (typeof parsed.resume === 'string' && !resumed) throw new Error('Resume cancelled: session was not moved.');
  const sessionManager = resumed ?? rt.sessionMod.SessionManager.create(cwd);
  const options = await main.buildSessionOptions(parsed, scoped, sessionManager, rt.modelRegistry, settings);
  // The branch and worktree guard (omp-git-guard.mjs), on every start (restarts, --resume, launch-option changes) and for
  // every subagent: an explicit extension path loads even with --no-extensions, and worker-thread subagents load it too.
  options.additionalExtensionPaths = [...(options.additionalExtensionPaths ?? []), GIT_GUARD];
  const eventBus = new bus.EventBus(), subagentEventBus = new bus.EventBus();
  Object.assign(options, {
   cwd, settings, authStorage: rt.authStorage, modelRegistry: rt.modelRegistry, hasUI: true, allowSessionModelFallback: false, settingsApproval: false,
   tuiTranscript: false, autoTitle: false, eventBus, subagentEventBus, deferRetryFallbackValidation: true,
   // OMP compresses skill descriptions with a background model request (its `smol` role) as soon as the session is built,
   // which a companion session does on open, before the user has sent anything. Held instead until the first prompt
   // (#slash.input calls startSkillDescriptionCompression): no model request runs at session open.
   deferSkillDescriptionCompression: true,
   agentId: `companion:${sessionManager.getSessionId()}`,
  });
  const { session, setToolUIContext, modelFallbackMessage, mcpManager } = await sdk.createAgentSession(options);
  this.#session = session; this.#mcp = mcpManager; this.#buses = { eventBus, subagentEventBus };
  // Helper roles the user has not assigned (OMP's `tiny` titles and `smol` background work) fall back to this session's
  // model instead of OMP's default role: a session on another provider never sends its helper requests to Claude just
  // because modelRoles.default is one. A role the user configured is left exactly as configured; a model switch in the
  // panel moves the roles this session owns with it (#models.applyHelperRoles).
  this.#models.settings = settings;
  {
   const roles = settings.getModelRoles?.() ?? {};
   for (const role of ['tiny', 'smol']) this.#models.helperRoles[role] = !roles[role] && !parsed[role];
   this.#models.applyHelperRoles();
  }
  // OMP 18.22's root (main.ts): sign-in and sign-out re-resolve the scoped model list through this refresher.
  if (typeof session.setScopedModelsRefresher === 'function' && typeof main.rebuildScopedModels === 'function') {
   session.setScopedModelsRefresher(async () => { await main.rebuildScopedModels(session, parsed, rt.modelRegistry, settings); });
  }
  try {
   session.validateRetryFallbackChains();
   cliArgs.validateToolNames(parsed.tools, session.getAllToolNames());
   if (!session.model) throw new Error(rt.modelRegistry.getError()?.message || modelFallbackMessage || 'No models available.');
   await this.#host(rt, session, subagentEventBus, setToolUIContext);
   // Stopped while OMP was still building the session.
   if (this.#disposing) throw new Error('OMP stopped.');
  } catch (e) { await session.dispose().catch(() => {}); throw e; }
  this.#opened = true;
 }

 // runRpcMode's setup, minus the stdio protocol.
 async #host(rt, session, subagentEventBus, setToolUIContext) {
  const out = f => this.#emit(f);
  const { rpc } = rt;
  this.#pending = new rpc.RpcPendingExtensionRequests();
  this.#ui = this.#uiContext(rt);
  // The dialogs of the user's own commands: the dashboard's alone. A shared session's guests get the agent's and the
  // extensions' questions only, as in OMP's TUI; /pause's Resume, /logout's accounts or /todo edit are not theirs to answer.
  const ui = this.#ui;
  this.#ownUi = Object.create(ui, {
   select: { value: (title, options, dialog) => ui.select(title, options, { ...dialog, private: true }) },
   editor: { value: (title, prefill, dialog, ...rest) => ui.editor(title, prefill, { ...dialog, private: true }, ...rest) },
  });
  this.#tracker = new rt.results.RpcExtensionUserMessageTracker();
  this.#predictor = new rpc.RpcWordPredictor();
  this.#btw = new rt.btw.RpcBtwController(session, out);
  // Hosts can withhold goal continuation (/loop, as the TUI does while loop mode is on); OMP's own controller (fork builds) cannot.
  this.#goal = rt.goalController(session, () => void this.#settle.check(), () => this.#hosted.some(h => h.holdsGoalContinuation?.()));
  const scheduled = rt.settle.watchedScheduledTurnProbe(() => this.#goal.continuationPending, () => this.#settle);
  // OMP's RPC host hooks: a prompt the cost gate refused reports `cost_cap` (not "aborted"); one that ended without a
  // run re-checks settlement; a follow-up an IRC wake parked off the queue is still queued, not dropped.
  this.#results = new rt.results.RpcPromptResults(session, out, scheduled, {
   costCapRefusal: () => session.costCapRefusal,
   isQueued: message => session.agent.peekSteeringQueue().includes(message) || session.agent.peekFollowUpQueue().includes(message) || session.heldQueuedMessages.has(message),
   sessionSettled: () => this.#settle.isSettled(),
   settledWithoutRun: () => void this.#settle.check(),
  });
  this.#settle = new rt.settle.RpcSessionSettleWatcher(session, out, scheduled);
  this.#scheduled = scheduled;
  this.#subagents = new rt.subagents.RpcSubagentRegistry(subagentEventBus, out);
  this.#subagents.setSubscriptionLevel('events');
  this.#gate = new rpc.RpcUserInputGate();
  setToolUIContext?.(this.#ui, true);
  // OMP's initializeExtensions has no option for the plan review calls of an extension's context, so they are added here.
  const extensions = session.extensionRunner;
  if (rt.plan && extensions) {
   const initialize = extensions.initialize;
   extensions.initialize = (actions, contextActions, ...rest) => initialize.call(extensions, actions, { ...contextActions, ...this.#planMode.reviewActions() }, ...rest);
  }
  await rt.runtimeInit.initializeExtensions(session, {
   mode: 'rpc',
   wrapSessionChange: async (change, { detachesRun }) => {
    this.#guard('session');
    await this.#btw.close(); await this.#goal.beginSessionChange();
    for (const h of this.#hosted) await h.beforeSessionChange?.();
    let result;
    try { result = await change(); return result; }
    finally {
     await this.#goal.endSessionChange({ detachedRun: detachesRun && result?.cancelled !== true });
     if (result && !result.cancelled) { if (detachesRun) this.#results.abortOpen(); void this.#settle.check(); this.#eachHost(h => h.afterSessionChange?.()); }
    }
   },
   reportSendError: (action, err) => out({ type: 'notice', level: 'error', message: `${action}: ${err.message}` }),
   reportRuntimeError: err => out({ type: 'extension_error', extensionPath: err.extensionPath, event: err.event, error: err.error }),
   onShutdown: () => { this.#shutdown = true; this.#maybeShutdown(); },
   trackAgentInvokingMessage: task => this.#tracker.trackAgentMessageTask(task),
   uiContext: this.#ui,
  });
  if (rt.plan) { this.#plan = new rt.plan.RpcPlanMode(session, out); await this.#plan.reconcile(); }
  for (const h of rt.commandHosts) {
   try { const x = await h.create(this.#hostIO()); if (x) this.#hosted.push(x); }
   catch (e) { console.error(`/${h.name} is unavailable in this session: ${message(e)}`); }
  }
  // OMP's single-slot switch reconcilers (the TUI's live stop, vibe quiesce and mode reconcile), fanned out to hosts:
  // they fire inside every session switch, new session and branch, whoever started it.
  session.setSessionBeforeSwitchReconciler?.(async () => { for (const h of this.#hosted) await h.beforeSwitch?.(); });
  session.setSessionSwitchReconciler?.(async () => { for (const h of this.#hosted) await Promise.resolve(h.afterSwitch?.()).catch(e => console.error('Companion command host failed:', e)); });
  session.subscribe(event => {
   // The event only says they changed.
   out(event.type === 'config_warnings_changed' ? { ...event, warnings: [...(session.configWarnings ?? [])] } : event);
   // Goal first: a continuation decided at this agent_end must be scheduled before either report reads settlement.
   this.#goal.observe(event); this.#plan?.observe(event); this.#results.observe(event); this.#settle.observe(event);
   for (const h of this.#hosted) { try { h.observe?.(event); } catch (e) { console.error('Companion command host failed:', e); } }
  });
  await this.#goal.reconcile(); await this.#goal.settled();
  rpc.registerRpcPersistenceSurface(session, out, e => { this.#persistFailure = e; });
  session.subscribeCommandMetadataChanged(() => void this.#slash.publish());
  await this.#slash.publish();
 }

 #uiContext(rt) {
  const { rpc } = rt, pending = this.#pending, out = f => this.#emit(f);
  const fire = request => out({ type: 'extension_ui_request', id: randomUUID(), ...request });
  const custom = this.#custom = rt.custom ? customUI(rt.custom, rt.theme, out) : null;
  // A host may race a dialog against another answerer (a collab host's guests, as OMP's TUI does): its raceUi returns
  // the first answer, the loser cancelled; `local(signal)` shows the dashboard's dialog bound to that signal.
  // dialog.private: a command's own dialog about this PC's files or process, which no room guest is shown.
  const raced = (method, args, dialog, local) => {
   if (!dialog?.private) for (const h of this.#hosted) { const r = h.raceUi?.(method, args, dialog?.signal, signal => local({ ...dialog, signal })); if (r) return r; }
   return local(dialog);
  };
  return {
   supportsEditor: true,
   get askDialog() { return (questions, options) => raced('askDialog', { questions }, options, d => rpc.requestRpcAskDialog(pending, out, questions, d)); },
   get formDialog() { return rt.form ? (html, options) => this.#askForm(rt.form(html), options, (questions, d) => {
    const local = o => rpc.requestRpcDialog(pending, out, o, undefined, { method: 'ask', questions }, r => r.cancelled ? undefined : { kind: 'submit', results: r.answers ?? [] });
    // A room's guests answer by picking options; a form with text fields is the dashboard's alone.
    return questions.some(q => q.text) ? local(d) : raced('askDialog', { questions }, d, local);
   }) : undefined; },
   select: (title, options, dialog) => raced('select', { title, options, dialog }, dialog, d => rpc.requestRpcSelect(pending, out, title, options, d)),
   confirm: (title, msg, dialog) => rpc.requestRpcDialog(pending, out, dialog, false, { method: 'confirm', title, message: msg, timeout: dialog?.timeout }, r => {
    if (r.cancelled) { if (r.timedOut) dialog?.onTimeout?.(); return false; }
    return 'confirmed' in r ? r.confirmed : false;
   }),
   // requestRpcInput forwards `secret` (a masked field).
   input: (title, placeholder, dialog) => rpc.requestRpcInput(pending, out, title, placeholder, dialog),
   editor: (title, prefill, dialog, editorOptions) => raced('editor', { title, prefill }, dialog, d => rpc.requestRpcEditor(pending, out, title, prefill, d, editorOptions)),
   notify: (msg, type) => fire({ method: 'notify', message: msg, notifyType: type }),
   setStatus: (key, text) => fire({ method: 'setStatus', statusKey: key, statusText: text }),
   setWidget: (key, content, options) => { if (content === undefined || Array.isArray(content)) fire({ method: 'setWidget', widgetKey: key, widgetLines: content, widgetPlacement: options?.placement, ...(key === 'live' && options?.live ? { widgetLive: options.live } : {}) }); },
   setEditorText: text => fire({ method: 'set_editor_text', text }),
   pasteToEditor: text => fire({ method: 'set_editor_text', text }),
   getEditorText: () => '',
   onTerminalInput: () => () => {},
   // Required by OMP's ExtensionUIContext; the dashboard redraws its transcript itself and opens no terminal links,
   // so these are the no-ops OMP's RPC host has.
   rerenderMessage() {}, refreshTranscript() {}, getLinkClicksAvailable: () => false,
   setWorkingMessage() {}, setFooter() {}, setHeader() {}, setTitle() {}, addAutocompleteProvider() {}, setToolsExpanded() {},
   getToolsExpanded: () => false,
   custom: custom ? (factory, options) => custom.show(factory, options) : async () => undefined,
   get theme() { return rt.theme(); },
   getAllThemes: async () => [], getTheme: async () => undefined,
   setTheme: async () => ({ success: false, error: 'Theme switching is not supported in the companion.' }),
  };
 }

 // A dialog answer: { value } | { confirmed } | { answers } | { cancelled: true }; a custom component's: { input } | { resize } | { cancelled: true }.
 answer(id, reply) {
  if (!this.alive || !this.#pending) throw new Error(NOT_RUNNING);
  if (this.#custom?.has(id)) return this.#custom.reply(id, reply);
  this.#pending.get(id)?.resolve({ type: 'extension_ui_response', id, ...reply });
 }

 // `type` names the operation in timeout errors; 0 waits as long as OMP needs (bash, login, handoff).
 async #call(type, timeout, work) {
  await this.ready;
  if (!this.alive) throw new Error(NOT_RUNNING);
  let timer;
  const limit = timeout ? new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`OMP timed out while processing ${type}.`)), timeout); }) : null;
  try { return await Promise.race([work(), this.#dead, ...(limit ? [limit] : [])]); }
  finally { clearTimeout(timer); }
 }
 // Ordinary commands run one at a time in call order, as OMP's own hosts serialize them, and only once the session is
 // open: a command sent right after start() (a --no-session probe's commands()) waits for #open instead of running first.
 #serial(type, timeout, work) {
  const next = () => this.ready.then(work);
  const run = this.#tail.then(next, next);
  this.#tail = run.then(() => this.#maybeShutdown(), () => this.#maybeShutdown());
  return this.#call(type, timeout, () => run);
 }
 #track(task) { this.#tasks.add(task); task.finally(() => { this.#tasks.delete(task); this.#maybeShutdown(); }).catch(() => {}); return task; }
 #eachHost(fn) { for (const h of this.#hosted) { try { fn(h); } catch (e) { console.error('Companion command host failed:', e); } } }

 // What a hosted command (command-hosts.mjs) gets for its session.
 #hostIO() {
  const self = this;
  return {
   rt: this.#rt, ui: this.#ownUi, buses: this.#buses,
   get session() { return self.#session; }, get mcpManager() { return self.#mcp; }, get goal() { return self.#goal; },
   /** Plan mode as the companion's plan host sees it ({ enabled, … }); undefined when this build has none. */
   get planMode() { return self.#plan?.state; },
   emit: f => this.#emit(f),
   output: t => this.#emit({ type: 'command_output', text: t }),
   notice: (level, text) => this.#emit({ type: 'notice', level, message: text }),
   /** A dashboard dialog with fields of the host's own (OMP's requestRpcDialog): `request` is the extension_ui_request
    *  minus type and id, `parse(response)` its answer; options.signal cancels it and withdraws it from every client. */
   dialog: (request, parse, options) => this.#rt.rpc.requestRpcDialog(this.#pending, f => this.#emit(f), options, undefined, request, parse),
   track: task => this.#track(task),
   publishCommands: () => this.#slash.publish(),
   commandRuntime: signal => this.#slash.runtime(signal),
   /** A new, switched, branched or forked session from inside a command (the prompt queue is already held). `change`, when
    *  given, performs the change itself (resolving to { cancelled }) instead of OMP's RPC session change for `type`. */
   changeSession: (type, extra, change) => this.#changeNow(this.#slash.accept(type, extra), change),
   /** The same from outside a command (a host reacting to its own events): accepted now, run in command order. */
   queueSessionChange: (type, extra, change) => this.#change(type, extra, 0, change),
   /** Sends text as the user's next prompt, after whatever the companion is doing now. */
   submit: (text, images, id) => this.prompt({ id, message: text, images }, 0),
   /** True while user input (a prompt, steer, follow-up, Stop & send or session change) is accepted but not yet admitted. */
   inputPending: () => this.#slash.inputs.size > 0,
   plain,
  };
 }

 /** Sends a message as a new turn (or, while one runs, as `streamingBehavior` says). Slash commands run here too. */
 prompt({ id = randomUUID(), message: text, images, streamingBehavior }, timeout = 30000) {
  const command = this.#slash.accept('prompt', { id, message: text, images, streamingBehavior });
  return this.#slash.pendingInput(command, this.#serial('prompt', timeout, async () => {
   const ticket = this.#results.begin(id);
   try {
    const goalArgs = this.#rt.goalSlash?.parseRpcGoalSlash(text);
    if (goalArgs !== undefined) {
     // Handled before #slash.input (where hosts intercept slash commands), so a host may refuse it here.
     this.#guard('/goal');
     try {
      const { objective } = await this.#rt.goalSlash.runRpcGoalSlash(goalArgs, this.#session, this.#goal, this.#ownUi, this.#plan?.state);
      if (objective === undefined) { this.#results.discard(ticket); return { agentInvoked: false }; }
      command.message = objective;
      const outcome = await this.#slash.input('prompt', command, ticket);
      if (outcome === 'local') { this.#results.discard(ticket); return { agentInvoked: false }; }
      if (outcome === 'cancelled') this.#results.settle(ticket);
      return { agentInvoked: outcome !== 'cancelled' };
     } finally { this.#goal.hostTurnDone?.(); }
    }
    const planSlash = this.#plan && typeof text === 'string' ? text.trim().match(/^\/(plan|plan-review)(?:\s+(.*))?$/) : null;
    if (planSlash) {
     this.#guard(`/${planSlash[1]}`);
     if (planSlash[1] === 'plan-review') { if (planSlash[2]?.trim()) throw new Error('/plan-review takes no arguments'); await this.#plan.review(); }
     else {
      // OMP's TUI /plan [prompt]: toggles plan mode on and off (OMP 19 has no paused state), and `/plan <prompt>` enters
      // plan mode and submits the prompt as the first planning turn; while planning it leaves plan mode. on/off/parallel/
      // iterative are the RPC host's explicit modes.
      const option = planSlash[2]?.trim(), plan = this.#plan, keyword = ['on', 'off', 'parallel', 'iterative'].includes(option);
      const enable = keyword ? option !== 'off' : !plan.state.enabled;
      if (enable || await this.#planMode.confirmExit()) {
       await plan.setMode(enable, option === 'parallel' || option === 'iterative' ? option : undefined);
       if (enable && option && !keyword) {
        command.message = option;
        const outcome = await this.#slash.input('prompt', command, ticket);
        if (outcome === 'local') { this.#results.discard(ticket); return { agentInvoked: false }; }
        if (outcome === 'cancelled') this.#results.settle(ticket);
        return { agentInvoked: outcome !== 'cancelled' };
       }
      }
     }
     this.#results.discard(ticket); return { agentInvoked: false };
    }
    const outcome = await this.#slash.input('prompt', command, ticket);
    // sessionChanged: the command replaced the transcript; failed: a built-in reported failure (OMP 18.12.6).
    if (outcome === 'local') { this.#results.discard(ticket); return { agentInvoked: false, ...command.result }; }
    if (outcome === 'builtin-agent') return { agentInvoked: true };
    if (outcome === 'cancelled') this.#results.settle(ticket);
    return {};
   } catch (e) { this.#results.discard(ticket); throw e; }
  }));
 }
 steer({ message: text, images }) { const c = this.#slash.accept('steer', { message: text, images }); return this.#slash.pendingInput(c, this.#serial('steer', 30000, async () => { await this.#slash.input('steer', c); })); }
 followUp({ message: text, images }) { const c = this.#slash.accept('follow_up', { message: text, images }); return this.#slash.pendingInput(c, this.#serial('follow_up', 30000, async () => { await this.#slash.input('follow_up', c); })); }
 /** Stop & send: aborts the turn, then starts this message. */
 interrupt({ id = randomUUID(), message: text, images }) {
  const command = this.#slash.accept('abort_and_prompt', { id, message: text, images });
  this.#slash.inputs.add(command);
  const done = () => { this.#slash.inputs.delete(command); };
  return this.#serial('abort_and_prompt', 30000, async () => {
   this.#plan?.cancel(); this.#goal.stopForHostAbort(); this.#slash.abortBuiltins('RPC command aborted by host');
   await this.#session.abort({ reason: this.#rt.messages.USER_INTERRUPT_LABEL });
   await this.#plan?.settle();
   const ticket = this.#results.begin(id);
   void this.#slash.input('abort_and_prompt', command, ticket).then(
    outcome => { done(); if (outcome === 'cancelled') this.#results.settle(ticket); else if (outcome === 'local') this.#results.completeLocal(ticket); },
    e => { done(); this.#slash.lateError(id, 'abort_and_prompt')(e); this.#results.fail(ticket, message(e)); });
  }).catch(e => { done(); throw e; });
 }
 // One ui.formDialog: the countdown submits the form as it was sent, as OMP's own dialog does with untouched fields.
 async #askForm(form, options, ask) {
  let timedOut = false;
  const answer = await ask(form.questions, { ...options, onTimeout: () => { timedOut = true; options?.onTimeout?.(); } });
  if (timedOut) return { data: form.defaults, timedOut: true };
  return answer?.kind === 'submit' ? { data: form.data(answer.results) } : undefined;
 }
 abort() {
  this.#slash.accept('abort');
  return this.#call('abort', 30000, async () => {
   this.#plan?.cancel(); this.#goal.stopForHostAbort(); this.#slash.abortBuiltins('RPC command aborted by host');
   this.#session.abortBranchSummary?.();
   await this.#session.abort({ reason: this.#rt.messages.USER_INTERRUPT_LABEL });
  });
 }
 /** Stop for one background run a hosted command reported (`command_run` frame key; every run when omitted): the TUI's Esc
  * on that command's panel. The turn and other runs are not touched. */
 stopCommands(run) { return this.#call('stop_commands', 30000, async () => { for (const h of this.#hosted) await h.stopRun?.(run); }); }
 /** A phone app hosting the /live call's microphone and speaker (live-host.mjs `liveAudio`). */
 liveAudio(request) {
  return this.#call('live_audio', 60000, async () => {
   await this.ready;
   const host = this.#hosted.find(h => h.liveAudio);
   if (!host) throw new Error(unhostedMessage('live'));
   return host.liveAudio(request);
  });
 }
 removeQueued(text, queue) {
  return this.#serial('remove_queued_message', 30000, async () => {
   const removed = this.#session.takeQueuedMessage(text, queue);
   return { removed: removed !== undefined, ...(removed?.images ? { images: plain(removed.images) } : {}) };
  });
 }

 state() {
  return this.#serial('get_state', 30000, async () => {
   await this.#goal.settled();
   const s = this.#session, q = s.getQueuedMessages();
   return plain({
    model: s.model, thinkingLevel: s.thinkingLevel, isStreaming: s.isStreaming, isCompacting: s.isCompacting,
    steeringMode: s.steeringMode, followUpMode: s.followUpMode, interruptMode: s.interruptMode,
    sessionFile: s.sessionFile, sessionId: s.sessionId, sessionName: s.sessionName, autoCompactionEnabled: s.autoCompactionEnabled,
    // OMP 18.22 dropped hasPendingAsyncWork() (its own get_state reads wakeSources). Calling it threw, failing every
    // get_state, so refresh() never learned a new session's file, todos or subagents.
    queuedMessageCount: s.queuedMessageCount, hasPendingAsyncWork: typeof s.hasPendingAsyncWork === 'function' ? s.hasPendingAsyncWork() : s.wakeSources !== undefined,
    isSettled: this.#rt.isSettled(s, this.#scheduled),
    queuedMessages: { steering: [...q.steering], followUp: [...q.followUp], liveSteered: q.liveSteered },
    todoPhases: s.getTodoPhases(), fastModeEnabled: s.isFastModeEnabled(), fastModeActive: s.isFastModeActive(),
    tokensPerSecond: this.#rt.tokenRate.calculateTokensPerSecond(s.messages, s.isStreaming),
    usageLimit: s.getUsageLimitState?.(), messageCount: s.messages.length, contextUsage: s.getContextUsage(), configWarnings: s.configWarnings ?? [],
    ...(this.#plan ? { planMode: this.#plan.state, planReview: this.#plan.proposal } : {}),
    // Images on /skill: commands reach the skill prompt (dispatchRpcSkillPrompt takes them).
    skillImages: true,
    ...(this.#rt.goalSlash ? { goalMode: this.#rt.goalSlash.rpcGoalModeState(s) } : {}),
    goal: s.getGoalModeState() ?? null,
    // Built-ins the companion rejects (terminal UI only, not hosted), and what the hosted ones report.
    unhostedCommands: [...this.#slash.unhosted],
    ...Object.assign({}, ...this.#hosted.map(h => h.state?.() ?? {})),
    // The live model's selectable levels, `off` included (OMP's RPC get_available_thinking_levels).
    thinkingLevels: ['off', ...s.getAvailableThinkingLevels()],
    slowModeSupported: s.isSlowModeSupported(), slowModeEnabled: s.isSlowModeEnabled(), slowModeScope: s.getSlowModeScope() ?? null,
    cacheWarming: this.#rt.configRegistry.lookup('providers.cacheWarming')?.get(s.settings) ?? null,
   });
  });
 }
 commands() { return this.#serial('get_available_commands', 30000, async () => plain(await this.#slash.list())); }
 entries(since) {
  return this.#serial('get_entries', 30000, async () => {
   const m = this.#session.sessionManager;
   try { return plain(this.#rt.compat.selectRpcEntries(m.getEntries(), m.getLeafId(), since)); }
   catch (e) { throw Object.assign(new Error(message(e)), { code: 'unknown_since' }); }
  });
 }
 tree() { return this.#serial('get_tree', 30000, async () => { const m = this.#session.sessionManager; return plain({ tree: m.getTree(), leafId: m.getLeafId() }); }); }
 // A host that stands in for this session's agents (a collab guest: the room host's subagents, run through its Agent Hub).
 #roster() { for (const h of this.#hosted) { const r = h.agents?.(); if (r) return r; } }
 subagents() { return this.#serial('get_subagents', 30000, async () => plain({ subagents: this.#roster()?.list() ?? this.#subagents.getSubagents() })); }
 /** What `omp --restore` does on start, for a session reopened after a companion restart: every subagent its last run
  *  left mid-turn (parked, not killed) goes on as a background job of this session under its old id, and the session's
  *  own turn goes on when OMP finds it unfinished. { turn, subagents: ids }. */
 restore() {
  return this.#serial('restore', 30000, async () => plain(await this.#rt.restore.restoreSession(this.#session, this.#buses)));
 }
 // A subagent transcript the roster keeps from elsewhere (a collab guest's copy of the room host's), brought up to date
 // before the dashboard reads it; false when the file is not the roster's. Not serialized: the host's reply may take seconds.
 subagentTranscript(file) { return this.#call('subagent_transcript', 30000, async () => (await this.#roster()?.transcript?.(file)) ?? false); }
 lastAssistantText() { return this.#serial('get_last_assistant_text', 30000, async () => ({ text: this.#session.getLastAssistantText() })); }
 /** What /copy takes (`last`, `code`, `cmd`, `link`, `local`): { kind, text }. */
 copyText(what) { return this.#call('copy_text', 30000, async () => {
  const h = this.#hosted.find(x => typeof x.copyText === 'function');
  if (!h) throw new Error(unhostedMessage('copy'));
  return h.copyText(what);
 }); }
 /** /queue's messages: a numbered or lettered list is one message per item, as in OMP's TUI. */
 queueItems(text) { return this.#call('queue', 30000, async () => {
  // The room's host runs a guest's prompts, so there is no turn here to queue behind.
  this.#guard('session');
  const h = this.#hosted.find(x => typeof x.queueItems === 'function');
  if (!h) throw new Error(unhostedMessage('queue'));
  return h.queueItems(text);
 }); }
 /** Moves the conversation to another entry of the session tree in this same session file, as OMP's RPC `navigate_tree`:
  *  { cancelled, aborted, editorText }. `summarize` has the model summarise the branch being left (Stop aborts it). */
 navigate(entryId, { summarize = false, instructions } = {}) {
  return this.#serial('navigate_tree', 0, async () => {
   const s = this.#session, m = s.sessionManager;
   this.#guard('session'); this.#planMode.idle();
   if (!m.getEntry(entryId)) throw new Error('That entry is no longer in this session.');
   if (s.isBusyForSnapshot) throw new Error('Wait for OMP to finish or stop it before moving in the session tree.');
   const release = this.#settle.hold();
   try {
    await this.#btw.close(); await this.#goal.beginSessionChange();
    let r;
    try { r = await s.navigateTree(entryId, { summarize, customInstructions: instructions, allowAskReopen: true, requireIdle: true }); }
    finally { await this.#goal.endSessionChange({ detachedRun: false }); await this.#goal.settled(); }
    if (r.reopenAsk) throw new Error('OMP can answer that question again only in its terminal UI. Pick another entry.');
    // OMP keeps the new position in memory until the next entry: recorded, a restart before then resumes from it too.
    if (!r.cancelled && !r.aborted && !r.summaryEntry) m.appendCustomEntry('companion_tree_position', {});
    return plain({ cancelled: r.cancelled === true, aborted: r.aborted === true, editorText: r.editorText, images: r.editorImages?.length ?? 0 });
   } finally { release(); }
  });
 }
 /** Names an entry of the session tree; an empty label removes its name. */
 setLabel(entryId, label) {
  return this.#serial('set_label', 30000, async () => {
   this.#guard('session');
   const m = this.#session.sessionManager;
   if (!m.getEntry(entryId)) throw new Error('That entry is no longer in this session.');
   m.appendLabelChange(entryId, label || undefined);
  });
 }
 sessionStats() { return this.#serial('get_session_stats', 30000, async () => plain(this.#session.getSessionStats())); }
 branchMessages() { return this.#serial('get_branch_messages', 30000, async () => plain({ messages: this.#session.getUserMessagesForBranching() })); }
 exportHtml(outputPath) { return this.#serial('export_html', 120000, async () => ({ path: await this.#session.exportToHtml(outputPath) })); }
 setTodos(phases) {
  return this.#serial('set_todos', 30000, async () => {
   const s = this.#session;
   s.setTodoPhases(phases);
   const todoPhases = s.getTodoPhases();
   s.sessionManager.appendCustomEntry(this.#rt.todo.USER_TODO_EDIT_CUSTOM_TYPE, { phases: todoPhases });
   return plain({ todoPhases });
  });
 }
 setSessionName(name) {
  return this.#serial('set_session_name', 30000, async () => {
   const trimmed = String(name).trim();
   if (!trimmed || !(await this.#session.setSessionName(trimmed, 'user'))) throw new Error('Session name cannot be empty');
  });
 }
 // Session operations a hosted command can refuse while it owns the session (a collab guest: the room's host runs them).
 // `detail`: for 'session', the host-supplied change function (undefined for the companion's and extensions' changes).
 #guard(op, detail) { for (const h of this.#hosted) { const why = h.refuse?.(op, detail); if (why) throw new Error(why); } }
 setModel(provider,modelId) { return this.#models.setModel(provider,modelId); }
 cycleModel() { return this.#models.cycleModel(); }
 availableModels() { return this.#models.availableModels(); }
 setThinking(level) { return this.#models.setThinking(level); }
 cycleThinking() { return this.#models.cycleThinking(); }
 /** The dashboard's per-session toggles. */
 async setBudgetBlocked(value) { for (const h of this.#hosted) h.setBudgetBlocked?.(value); }
 setPref(key,value) { return this.#models.setPref(key,value); }
 compact(customInstructions) { return this.#serial('compact', 0, async () => { this.#guard('compact'); this.#planMode.idle(); return plain(await this.#session.compact(customInstructions)); }); }
 // Outside the command queue, so abortBash can stop it.
 bash(command) {
  return this.#call('bash', 0, () => this.#track((async () => {
   this.#guard('bash');
   if (this.#plan && (this.#plan.state.enabled || this.#plan.busy)) throw new Error('User bash commands are unavailable during native read-only planning');
   return plain(await this.#session.executeBash(command));
  })()));
 }
 abortBash() { return this.#call('abort_bash', 30000, async () => { this.#session.abortBash(); }); }
 handoff(customInstructions) {
  return this.#serial('handoff', 0, async () => {
   this.#guard('handoff');
   if (this.#session.isStreaming) throw new Error('Cannot hand off while a response is in progress');
   // OMP 19 made handoff a compaction mode (session.handoff() is gone): the handoff document replaces the history in
   // this session, as OMP's RPC `handoff` does.
   await this.#session.compact(customInstructions, { mode: 'handoff' });
   return null;
  });
 }

 // New, switched and branched sessions: the same quiesce/reattach OMP's hosts run around a session change.
 // Accepted when requested, not when it runs: input sent after the change survives it (RpcUserInputGate's ordering).
 #change(type, extra, timeout, change) { const command = this.#slash.accept(type, extra); return this.#slash.pendingInput(command, this.#serial(type, timeout, () => this.#changeNow(command, change))); }
 // The change itself, for #change and for hosted commands that already hold the command queue (/fork, /clear).
 async #changeNow(command, change) {
  const type = command.type, keepsRun = type === 'branch' || type === 'fork';
  // Checked when the change runs, not when it was queued: a guest's own queued restore must not let an earlier one through.
  this.#guard('session', change);
  await this.#plan?.beforeSessionChange();
  for (const h of this.#hosted) await h.beforeSessionChange?.();
  let result;
  try {
   await this.#btw.close(); await this.#goal.beginSessionChange();
   try {
    if (change) { const data = await change(); if (!data.cancelled) this.#subagents.clear(); result = { data }; }
    else result = await this.#rt.rpc.handleRpcSessionChange(this.#session, command, this.#subagents, undefined);
   }
   // As OMP's RPC host: branch and fork switch files in-process without detaching a run (fork requires idle).
   finally { await this.#goal.endSessionChange({ detachedRun: !keepsRun && result?.data.cancelled !== true }); await this.#goal.settled(); }
  } finally { await this.#plan?.reconcile(); }
  if (!result.data.cancelled) {
   this.#gate.commitSessionChange(command);
   if (!keepsRun) this.#results.abortOpen();
   void this.#settle.check();
   this.#eachHost(h => h.afterSessionChange?.());
   await this.#slash.publish();
  }
  return plain(result.data);
 }
 newSession() { return this.#change('new_session', {}, 60000); }
 switchSession(sessionPath) { return this.#change('switch_session', { sessionPath }, 60000); }
 branch(entryId) { return this.#change('branch', { entryId }, 30000); }

 // Sign-in runs in the /login host (login-host.mjs), the one flow for the typed command and the dashboard's menu.
 #loginHost() {
  const h = this.#hosted.find(x => typeof x.start === 'function' && x.names.includes('login'));
  if (!h) throw new Error('This OMP build has no login the companion can run (see the companion log).');
  return h;
 }
 loginProviders() { return this.#serial('get_login_providers', 30000, async () => ({ providers: await this.#loginHost().freshProviders() })); }
 /** Starts an OAuth login and returns once it runs: the link arrives as open_url, progress as login_state and the outcome
  *  as login_end. Outside the command queue, so prompts go on while the user signs in. */
 login(providerId) { return this.#call('login', 30000, async () => this.#loginHost().start(providerId)); }
 cancelLogin() { return this.#call('login_cancel', 30000, async () => ({ cancelled: this.#loginHost().cancel() })); }

 btw(question, recordId) { return this.#serial('btw', 60000, async () => plain({ record: await this.#btw.ask(question, recordId) })); }
 btwCancel(recordId) { return this.#call('btw_cancel', 30000, async () => ({ cancelled: this.#btw.cancel(recordId) })); }
 btwHistory() { return this.#serial('get_btw_history', 30000, async () => plain({ records: await this.#btw.history() })); }
 cancelSubagent(subagentId) {
  return this.#serial('cancel_subagent', 30000, async () => {
   const roster = this.#roster();
   return { cancelled: roster ? await roster.cancel(subagentId) : await this.#rt.rpc.handleRpcCancelSubagent(this.#subagents, subagentId) };
  });
 }
 steerSubagent(subagentId, text) {
  return this.#serial('steer_subagent', 60000, async () => {
   const roster = this.#roster();
   if (roster) { await roster.steer(subagentId, text); return; }
   const failure = await this.#rt.rpc.handleRpcSteerSubagent(this.#subagents, subagentId, text);
   if (failure) throw new Error(failure);
  });
 }
 // Any subagent of this session (running, finished or parked) by its transcript, as its user: OMP's Agent Hub chat in the
 // TUI/Tern. ensureLive revives a finished one, then the prompt runs on the subagent's own session (steered into a running
 // turn, else a new turn); its reply lands in its transcript. OMP's steer_subagent RPC reaches only running subagents.
 // Subagents of an earlier process are not in the registry: the companion installs no cold reviver (main.ts does, per process).
 messageSubagent(sessionFile, text) {
  return this.#serial('message_subagent', 120000, async () => {
   const registry = this.#rt.agentRegistry.AgentRegistry.global(), root = this.#session.getAgentId?.(), want = path.resolve(sessionFile);
   const ref = registry.list().find(r => r.kind === 'sub' && r.sessionFile && path.resolve(r.sessionFile) === want);
   if (!ref || !root || treeRoot(registry, ref.id) !== root) throw new Error('This subagent can no longer be messaged: OMP keeps only the subagents started since this session last opened.');
   const session = await this.#rt.agentLifecycle.AgentLifecycleManager.global().ensureLive(ref.id);
   const accepted = Promise.withResolvers();
   const off = session.subscribe(e => { if (e.type === 'agent_start') accepted.resolve(); });
   session.prompt(text, { streamingBehavior: 'steer', throwOnDrop: true }).then(() => accepted.resolve(), e => accepted.reject(e));
   try { await accepted.promise; } catch (e) { throw new Error(`The subagent refused the message: ${message(e)}`); } finally { off(); }
  });
 }
 predictWord(text, cursor) {
  return this.#call('predict_word', 155000, async () => {
   const method = this.#rt.modeSettings.cfgSpellingAutocomplete.get(this.#session.settings);
   return { suffix: await this.#predictor.predict(method, text, cursor) };
  });
 }
 predictFeedback(text, cursor, suggestion, accepted) {
  return this.#call('predict_word_feedback', 30000, async () => {
   const method = this.#rt.modeSettings.cfgSpellingAutocomplete.get(this.#session.settings);
   if (method === 'off') return;
   const query = wordQueryAt(this.#rt.words, text, cursor);
   if (query) this.#rt.predict.textPredictionBackend(method).feedback(query.before, query.prefix, suggestion, accepted);
  });
 }
 setPlanMode(enabled,workflow) { return this.#planMode.set(enabled,workflow); }
 reviewPlan() { return this.#planMode.review(); }
 approvePlan(request) { return this.#planMode.approve(request); }

 // An extension called pi.shutdown(): close once no command or background task still owes a result.
 #maybeShutdown() {
  if (!this.#shutdown || !this.alive || this.#tasks.size) return;
  void this.#tail.then(() => { if (this.alive && !this.#tasks.size) void this.#dispose(new Error('OMP exited (0).')); });
 }
 /** Stops the session; `closed` settles when OMP has released it. */
 kill() {
  if (this.stopping && this.#disposing) return this.#closed;
  this.stopping = true;
  return this.#dispose(new Error('OMP stopped.'));
 }
 async #dispose(error) {
  if (this.#disposing) return this.#closed;
  this.#disposing = true;
  this.#plan?.cancel();
  this.#pending?.rejectAll('The companion stopped this OMP session before the dialog was answered.');
  this.alive = false; this.#exitError(error);
  // A session still opening disposes itself once it sees #disposing (see #open).
  if (!this.#opened) await this.#opening.catch(() => {});
  const s = this.#opened ? this.#session : undefined;
  try {
   if (s) {
    await this.#btw.close().catch(e => console.error('OMP side question:', message(e)));
    for (const c of this.#slash.builtinAborts) c.abort('RPC client disconnected');
    this.#custom?.closeAll('RPC client disconnected');
    for (const h of this.#hosted) await Promise.resolve(h.dispose?.()).catch(e => console.error('Companion command host failed:', e));
    await s.abort({ reason: this.#rt.messages.USER_INTERRUPT_LABEL }).catch(() => {});
    this.#subagents.dispose();
    await s.dispose();
   }
  } catch (e) { error = this.#persistFailure && e === this.#persistFailure ? new Error(`OMP could not save the session: ${message(e)}`) : e instanceof Error ? e : new Error(String(e)); }
  finally { this.#exit(error); this.#closeDone(); }
  return this.#closed;
 }
}

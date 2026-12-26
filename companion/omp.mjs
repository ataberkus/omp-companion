// OMP runs inside the companion's own process through its SDK: each live session is an AgentSession, built the way
// `omp` builds its own (same CLI flag semantics), and driven with direct calls; its events arrive as plain objects.
// OMP's SDK is TypeScript that needs Bun, so this module only loads OMP when a session starts under Bun.
// The plan, goal, side-question, subagent, prompt-result and settle controllers are OMP's own in-process classes
// (shipped under modes/rpc/); the companion uses them so it behaves exactly like OMP's other hosts. OMP builds without
// the /goal or plan-mode hosts get the companion's (goal-host.mjs, plan-host.mjs), built on OMP's goal controller and the
// TUI's plan-mode pieces; built-ins OMP ships only for its terminal UI run on the companion's hosts (command-hosts.mjs).
import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GoalController, goalSlashHost } from './goal-host.mjs';
import { loadPlanMode } from './plan-host.mjs';
import { loadCommandHosts, unhostedMessage } from './command-hosts.mjs';
import { pinSdk, RUNTIME_FILES, RUNTIME_PACKAGES, ompSources, preheat, setAside, versionAt } from './omp-sdk.mjs';
import { loadCustomUI, customUI } from './custom-ui.mjs';
import { loadFormDialog } from './form-dialog.mjs';
import { loadMcpConfig } from './mcp-config.mjs';
import { scopeIrc, treeRoot } from './irc-scope.mjs';

export const NOT_RUNNING = 'OMP process is not running.';
const READY_MS = 30000;
// The OMP extension every panel session loads: refuses tool calls that would create, switch, rename or delete a branch
// or worktree (omp-git-guard.mjs).
const GIT_GUARD = fileURLToPath(new URL('./omp-git-guard.mjs', import.meta.url));
// OMP's worktree settings, held off on each session's settings copy (#open). Settings an older OMP lacks are skipped.
const PANEL_WORKTREE_SETTINGS = [['task.isolation.enabled', false], ['worktree.onStart', 'off'], ['worktree.clone', false]];
// OMP's `/wt` (alias `/worktree`) moves the session into a new worktree on a new branch: refused in a panel session,
// whose only isolation is the one chosen on New session.
const WORKTREE_COMMANDS = new Set(['wt', 'worktree']);
const WORKTREE_REFUSED = 'OMP Control Room sessions never move into a worktree of their own: /wt would create a branch and worktree you did not ask for. To work isolated, start a new session with "Isolated git worktree" ticked; to use another branch, switch it yourself in a terminal.';
// OMP 19.8.9's command catalog takes the features its own /plan, /goal and /loop handlers may use (older builds take a
// file-command loader there, and only `session` is required). None: the companion's hosts run and list those commands.
const HOST_FEATURES = { plan: false, loop: false, goal: false };

// An SDK copy that fails to load (a newer OMP that moved files the companion imports, say) falls back to the next one;
// onFail(src, error) hears of each that did. Each folder's files are read ahead first (preheat), so the import, which holds
// Bun's event loop while it runs, does not also wait for a cold disk and antivirus scans.
async function loadFirst(sources, onFail) {
 if (!process.versions.bun) throw new Error('OMP sessions need the Bun runtime. Start the companion with `node companion/server.mjs` or `bun companion/server.mjs`.');
 for (let i = 0; ; i++) {
  try { await preheat(sources[i]); return await runtime(sources[i]); }
  catch (e) { if (i === sources.length - 1) throw e; console.error(`OMP in ${sources[i]} could not load (${e.message}); using ${sources[i + 1]}.`); onFail?.(sources[i], e); }
 }
}

const runtimes = new Map();
function runtime(src) {
 let r = runtimes.get(src);
 if (!r) { r = loadRuntime(src); runtimes.set(src, r); r.catch(() => runtimes.delete(src)); }
 return r;
}

async function loadRuntime(src) {
 if (!existsSync(path.join(src, 'sdk.ts'))) throw new Error(`OMP's SDK was not found in ${src}. Run npm install, or point OMP_BIN at a checkout's packages/coding-agent/src/cli.ts.`);
 // No OMP auto-titles (the companion titles sessions), as in OMP's headless hosts.
 process.env.PI_NO_TITLE = '1';
 const at = rel => import(pathToFileURL(path.join(src, rel)).href);
 const optional = rel => existsSync(path.join(src, rel)) ? at(rel) : null;
 const pkg = spec => import(pathToFileURL(Bun.resolveSync(spec, src)).href);
 const names = Object.keys(RUNTIME_FILES);
 const [modules, oauth, themeRuntime, forkPlan, goalSlash, mcpReauth, restore, mcpManager] = await Promise.all([
  Promise.all(names.map(name => at(RUNTIME_FILES[name]))),
  pkg(RUNTIME_PACKAGES.oauth), pkg(RUNTIME_PACKAGES.themeRuntime),
  // Plan-mode and /goal hosting ship only in some OMP builds; state() reports plan mode only when it does.
  optional('modes/rpc/rpc-plan-mode.ts'), optional('modes/rpc/rpc-goal-slash.ts'),
  at('mcp/oauth-reauth.ts'),
  // `omp --restore` (task/restore.ts): a session goes on with the subagent turns its last process cut off.
  at('task/restore.ts'),
  at('mcp/manager.ts'),
 ]);
 const m = Object.fromEntries(names.map((name, i) => [name, modules[i]]));
 // OMP 19 replaced pi-tui's theme singleton with a theme service (ui/theme/service.ts) and a reactive current theme;
 // extensions get it through the ExtensionTheme facade (bold, italic, … helpers), as OMP's RPC host gives it.
 const theme = () => m.renderOutput.extensionTheme(themeRuntime.currentTheme());
 // Builds without OMP's RPC plan mode get the companion's (plan-host.mjs); without its pieces plan mode stays unsupported.
 const plan = forkPlan ?? await loadPlanMode({ at, pkg, text: rel => Bun.file(path.join(src, rel)).text() })
  .catch(e => { console.error(`Plan mode is unavailable with this OMP build: ${e.message}`); return null; });
 const goal = goalSlash
  ? { goalSlash, goalController: (session, dropped) => new m.goal.RpcGoalController(session, dropped, 'interactive') }
  : await companionGoal(at, pkg, m.goal);
 // One settings tree, credential store and model catalog for every session, as OMP's ACP server shares them;
 // each session gets its project's settings overlay.
 const settings = await m.settingsMod.Settings.init({ cwd: os.homedir() });
 const authStorage = await m.sdk.discoverAuthStorage(undefined, { settings });
 m.authSync.createAuthStorageSettingsSync(settings, authStorage);
 const modelRegistry = new m.registryMod.ModelRegistry(authStorage, undefined, { settings });
 m.discovery.initializeWithSettings(settings);
 scopeMcpCwd(mcpManager?.MCPManager);
 // Every session of this process shares OMP's agent registry and IRC bus: partition them by session (irc-scope.mjs).
 scopeIrc(m.agentRegistry.AgentRegistry.global(), m.ircBus.IrcBus.global(), m.agentRegistry.MAIN_AGENT_ID);
 await modelRegistry.hydrateCredentialScopedModelCaches();
 modelRegistry.refreshInBackground();
 m.themeService.ensureTheme();
 settings.startWatching();
 const commandHosts = await loadCommandHosts({ at, optional, pkg, text: rel => Bun.file(path.join(src, rel)).text(), m });
 // ctx.ui.custom (custom-ui.mjs) draws extension panels and the bash tool's `pty: true` terminal in the dashboard. Without
 // it, custom() resolves undefined as in OMP's RPC host, and bash runs without a PTY as OMP's headless hosts do.
 const custom = await loadCustomUI({ at, pkg }).catch(e => { console.error(`Custom extension UI is unavailable with this OMP build: ${e.message}`); return null; });
 if (!custom) process.env.PI_NO_PTY = '1';
 // ui.formDialog (form-dialog.mjs): the `ask` tool's forms as one question card. Without it OMP asks field by field.
 const form = await loadFormDialog(at).catch(e => { console.error(`Question forms are asked one field at a time with this OMP build: ${e.message}`); return null; });
 // Settings › MCP servers: OMP's MCP config modules, loaded on first use so a build that moved them still runs sessions.
 let mcp;
 const mcpConfig = () => mcp ??= loadMcpConfig({ at, pkg, settings }).catch(e => { mcp = undefined; throw e; });
 return { src, ...m, oauth, theme, plan, ...goal, mcpReauth, isSettled: m.sessionSettle.isSessionSettled, restore, commandHosts, custom, form, settings, authStorage, modelRegistry, mcpConfig, optional };
}

// OMP starts a stdio MCP server without its own `cwd` in the process's project folder (getProjectDir), which in this one
// process is the companion's folder for every session: Serena's --project-from-cwd then finds no project. Each session's
// MCP manager loads configs for the session's folder, so its stdio servers are given that folder, as `omp` run there would.
function scopeMcpCwd(MCPManager) {
 const discover = MCPManager?.prototype?.discoverAndConnect;
 if (typeof discover !== 'function' || discover.scoped) return;
 const scoped = function (options) {
  const load = this.loadConfigs;
  if (typeof load === 'function' && !load.scoped) {
   const inCwd = async (cwd, opts) => {
    const loaded = await load.call(this, cwd, opts);
    for (const config of Object.values(loaded?.configs ?? {})) if (config?.type === 'stdio' && !config.cwd) config.cwd = cwd;
    return loaded;
   };
   inCwd.scoped = true;
   this.loadConfigs = inCwd;
  }
  return discover.call(this, options);
 };
 scoped.scoped = true;
 MCPManager.prototype.discoverAndConnect = scoped;
}

// The companion's /goal host for OMP builds without modes/rpc/rpc-goal-slash.ts. Without the pieces it needs, /goal stays
// unsupported (state() reports no goalMode) instead of keeping sessions from starting.
async function companionGoal(at, pkg, goal) {
 try {
  const [goalSettings, registry, format] = await Promise.all([at('goals/settings.ts'), at('slash-commands/builtin-registry.ts'), at('modes/view-model/chrome/format.ts')]);
  const goalCommand = registry.BUILTIN_SLASH_COMMAND_DEFS.find(c => c.name === 'goal');
  if (!goalCommand) throw new Error('OMP defines no /goal command');
  return {
   goalSlash: goalSlashHost({ cfgGoalEnabled: goalSettings.cfgGoalEnabled, goalCommand, formatCoarseDuration: format.formatCoarseDuration }),
   goalController: (session, dropped, held) => new GoalController(goal.RpcGoalController, session, dropped, goalSettings, 'interactive', held),
  };
 } catch (e) {
  console.error(`Goal mode is unavailable with this OMP build: ${e.message}`);
  return { goalSlash: null, goalController: (session, dropped) => new goal.RpcGoalController(session, dropped) };
 }
}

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
   const [voices, devices] = await Promise.all([rt.optional('live/voices.ts'), rt.optional('live/devices.ts')]);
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
   const shells = await part('exec/bash-executor.ts');
   if (typeof shells?.heldShellProcesses !== 'function') return [];
   return ids.flatMap(id => { try { return shells.heldShellProcesses(id).map(p => p.pid); } catch { return []; } });
  },
  /** Stops OMP's language servers working in dir (every session shares them, and they outlive the session that started
   *  them) and waits until they have exited. */
  async stopLsp(dir) {
   const lsp = await part('lsp/client.ts');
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
// Results are copies, so the companion never holds (or mutates) OMP's live objects.
const plain = v => v === undefined || v === null ? v ?? null : JSON.parse(JSON.stringify(v));
const message = e => e instanceof Error ? e.message : String(e);

class OmpSession {
 alive = true; stopping = false; startedAt = Date.now();
 #onEvent; #onExit; #rt; #session; #opened = false; #opening; #closed; #closeDone; #dead; #exitError; #shutdown = false; #tail = Promise.resolve(); #tasks = new Set(); #disposing = false; #exited = false;
 #pending; #ui; #ownUi; #gate; #predictor; #btw; #goal; #results; #settle; #scheduled; #subagents; #plan; #tracker; #persistFailure; #settings; #helperRoles = {}; #ownRoles = {};
 // Hosted built-ins (command-hosts.mjs), the session's MCP manager and event buses, and the abort controllers of built-in
 // commands still running (OMP 18.12.6 RPC semantics: host abort and shutdown tear them down).
 #hosted = []; #unhosted = new Set(); #mcp; #buses; #builtinAborts = new Set(); #inputs = new Set();
 // Components open through ctx.ui.custom (custom-ui.mjs).
 #custom;

 constructor(load, cwd, args, onEvent, onExit) {
  this.#onEvent = onEvent; this.#onExit = onExit;
  this.#closed = new Promise(resolve => { this.#closeDone = resolve; });
  this.#dead = new Promise((_, reject) => { this.#exitError = reject; });
  this.#dead.catch(() => {});
  let timer;
  // Like a stuck OMP process that was killed: the runner is being stopped, not crashing.
  const late = new Promise((_, reject) => { timer = setTimeout(() => { this.stopping = true; reject(new Error('OMP did not become ready within 30 seconds. Check your OMP installation.')); }, READY_MS); });
  const opening = this.#opening = (async () => this.#open(await load(), cwd, args))();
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
   // (#input calls startSkillDescriptionCompression): no model request runs at session open.
   deferSkillDescriptionCompression: true,
   agentId: `companion:${sessionManager.getSessionId()}`,
  });
  const { session, setToolUIContext, modelFallbackMessage, mcpManager } = await sdk.createAgentSession(options);
  this.#session = session; this.#mcp = mcpManager; this.#buses = { eventBus, subagentEventBus };
  // Helper roles the user has not assigned (OMP's `tiny` titles and `smol` background work) fall back to this session's
  // model instead of OMP's default role: a session on another provider never sends its helper requests to Claude just
  // because modelRoles.default is one. A role the user configured is left exactly as configured; a model switch in the
  // panel moves the roles this session owns with it (#applyHelperRoles).
  this.#settings = settings;
  {
   const roles = settings.getModelRoles?.() ?? {};
   for (const role of ['tiny', 'smol']) this.#helperRoles[role] = !roles[role] && !parsed[role];
   this.#applyHelperRoles();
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
   extensions.initialize = (actions, contextActions, ...rest) => initialize.call(extensions, actions, { ...contextActions, ...this.#planReviewActions() }, ...rest);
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
  session.subscribeCommandMetadataChanged(() => void this.#publishCommands());
  await this.#publishCommands();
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

 async #commands() {
  const s = this.#session, rt = this.#rt;
  const { buildAvailableSlashCommands: build } = rt.available;
  const list = await (build.length > 1 ? build(s, HOST_FEATURES) : build(s));
  const hosted = this.#hosted.flatMap(h => h.commands());
  const own = new Set([...(this.#plan ? ['plan', 'plan-review'] : []), ...(rt.goalSlash ? ['goal'] : []), ...hosted.map(c => c.name)]);
  // OMP's /wt is left out (WORKTREE_COMMANDS): a panel session never moves into a worktree of its own.
  const all = [...(this.#plan?.commands() ?? []), ...(rt.goalSlash?.rpcGoalCommands(s) ?? []), ...hosted, ...list.filter(c => !own.has(c.name) && !(WORKTREE_COMMANDS.has(c.name) && (c.source ?? 'builtin') === 'builtin'))];
  // Built-ins OMP ships only for its terminal UI and nothing here runs: rejected instead of reaching the model as text,
  // unless an extension, custom or file command of that name takes them.
  const taken = new Set(all.flatMap(c => [c.name, ...(c.aliases ?? [])]));
  for (const h of this.#hosted) for (const n of h.names) taken.add(n);
  this.#unhosted = new Set(rt.builtinRegistry.BUILTIN_SLASH_COMMANDS_INTERNAL.filter(c => !c.handle).flatMap(c => [c.name, ...(c.aliases ?? [])]).filter(n => !taken.has(n) && !(n.startsWith('plan') && !this.#plan) && n !== 'goal'));
  return all;
 }
 async #publishCommands() { if (this.alive) this.#emit({ type: 'available_commands_update', commands: plain(await this.#commands()) }); }
 async #reloadPlugins() {
  const cwd = this.#session.sessionManager.getCwd(), h = this.#rt.discoveryHelpers;
  const project = await h.resolveActiveProjectRegistryPath(cwd);
  h.clearPluginRootsAndCaches(project ? [project] : undefined);
  await this.#session.refreshSkillsAndCommands();
  await this.#publishCommands();
 }

 // The SlashCommandRuntime OMP's RPC host gives built-in commands (18.12.6: MCP reconnect and a host abort signal).
 #commandRuntime(signal, background = task => this.#track(task())) {
  const s = this.#session, manager = this.#mcp, reauth = this.#rt.mcpReauth;
  return {
   session: s, sessionManager: s.sessionManager, settings: s.settings, cwd: s.sessionManager.getCwd(),
   output: t => this.#emit({ type: 'command_output', text: t }),
   refreshCommands: () => this.#publishCommands(),
   reloadPlugins: () => this.#reloadPlugins(),
   mcpManager: manager,
   reconnectMcpServer: manager && reauth ? async (name, selected) => {
    const state = await reauth.reconnectMcpManagerServer(manager, name, selected);
    // No tools-changed callback is wired here, as in OMP's RPC host: rebind so later prompts see the recovered tools.
    if (state) await s.refreshMCPTools(manager.getTools());
    return state;
   } : undefined,
   signal,
   runCommandInBackground: background,
   notifyTitleChanged: async () => this.#emit({ type: 'session_info_update', title: s.sessionName, sessionId: s.sessionId }),
   notifyConfigChanged: async () => { await this.#plan?.refreshPlanModelRole?.(); this.#emit({ type: 'config_update', model: plain(s.model), thinkingLevel: s.thinkingLevel }); },
  };
 }
 // A host abort (Stop, Stop & send): built-in commands still running are torn down and hosted commands told (abort?()).
 #abortBuiltins(reason) {
  for (const c of this.#builtinAborts) c.abort(reason);
  this.#builtinAborts.clear();
  this.#eachHost(h => h.abort?.());
  this.#custom?.closeAll(reason);
 }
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
   publishCommands: () => this.#publishCommands(),
   commandRuntime: signal => this.#commandRuntime(signal),
   /** A new, switched, branched or forked session from inside a command (the prompt queue is already held). `change`, when
    *  given, performs the change itself (resolving to { cancelled }) instead of OMP's RPC session change for `type`. */
   changeSession: (type, extra, change) => this.#changeNow(this.#accept(type, extra), change),
   /** The same from outside a command (a host reacting to its own events): accepted now, run in command order. */
   queueSessionChange: (type, extra, change) => this.#change(type, extra, 0, change),
   /** Sends text as the user's next prompt, after whatever the companion is doing now. */
   submit: (text, images, id) => this.prompt({ id, message: text, images }, 0),
   /** True while user input (a prompt, steer, follow-up, Stop & send or session change) is accepted but not yet admitted. */
   inputPending: () => this.#inputs.size > 0,
   plain,
  };
 }
 // runRpcMode's ordered user input: extension input hooks, then skills, then OMP's built-in slash commands, then the model.
 #input(kind, command, ticket) {
  const s = this.#session, sessionId = s.sessionId;
  return this.#gate.enqueue(async () => {
   const current = () => this.#gate.isCurrent(command) && !this.#shutdown && s.sessionId === sessionId;
   if (!current()) return 'cancelled';
   let text = command.message, images = command.images;
   if (s.extensionRunner?.hasHandlers('input')) {
    const r = await s.extensionRunner.emitInput(text, images, 'rpc');
    if (!current()) return 'cancelled';
    if (r.handled) return 'local';
    if (r.text !== undefined) text = r.text;
    if (r.images !== undefined) images = r.images;
   }
   if (!current()) return 'cancelled';
   if (!text.trim() && !images?.length) return 'local';
   // A host that takes over the session's input (a collab guest forwards it to the room's host).
   for (const h of this.#hosted) if (h.intercept?.(text, images, kind)) return 'local';
   // The session's skill descriptions are compressed by OMP's background model only from here on: the user's own input is
   // what starts that work (#open holds it), so nothing is asked of a model when the session merely opens.
   s.startSkillDescriptionCompression?.();
   if (kind !== 'steer' && kind !== 'follow_up') await this.#plan?.beforePrompt();
   if (!current()) return 'cancelled';
   if (kind === 'steer') { await s.steer(text, images); return 'admitted'; }
   if (kind === 'follow_up') { await s.followUp(text, images); return 'admitted'; }
   // What the user typed (or a command's prompt), for hosts that repeat it (/loop); queued: sent while a turn ran.
   let typed = command.message;
   const queued = s.isStreaming;
   if (kind === 'prompt') {
    const skillTurn = t => this.#rt.rpc.dispatchRpcSkillPrompt({ ticket, session: s, message: t, streamingBehavior: command.streamingBehavior, results: this.#results, onError: this.#lateError(command.id, kind), extensionUserMessageTracker: this.#tracker, images, isCurrent: current });
    const skill = await skillTurn(text);
    if (skill === 'cancelled') return 'cancelled';
    if (skill) { this.#eachHost(h => h.prompted?.(typed, { queued: false })); return 'admitted'; }
    // Companion-hosted built-ins first (they may refine a text-mode built-in, like /todo edit), then OMP's.
    const parsed = this.#rt.slashParse.parseSlashCommand(text);
    const host = parsed ? this.#hosted.find(h => h.claims ? h.claims(parsed) : h.names.includes(parsed.name)) : undefined;
    if (!host && parsed && WORKTREE_COMMANDS.has(parsed.name)) throw new Error(WORKTREE_REFUSED);
    const abort = new AbortController();
    let builtin, background = false;
    this.#builtinAborts.add(abort);
    try {
     builtin = host ? (await host.run(parsed, { images, signal: abort.signal })) ?? { consumed: true }
      : await this.#rt.builtins.executeAcpBuiltinSlashCommand(text, this.#commandRuntime(abort.signal, task => { background = true; this.#track(task().finally(() => this.#builtinAborts.delete(abort))); }));
    } finally { if (!background) this.#builtinAborts.delete(abort); }
    // The command replaced the transcript (and so invalidated input accepted before it): report it, whatever is current.
    if (builtin?.sessionChanged) { command.result = { sessionChanged: true, ...(builtin.note ? { note: builtin.note } : {}), ...(builtin.failed ? { failed: true } : {}) }; return 'local'; }
    if (!current()) return 'cancelled';
    if (builtin === false && parsed && this.#unhosted.has(parsed.name)) throw new Error(unhostedMessage(parsed.name));
    if (builtin !== false) {
     if (!('prompt' in builtin)) {
      if (builtin.failed) command.result = { failed: true };
      if (builtin.agentInvoked === true) {
       void s.waitForIdle().then(() => this.#results.settle(ticket), e => this.#results.fail(ticket, message(e)));
       return 'builtin-agent';
      }
      return 'local';
     }
     text = typed = builtin.prompt;
     // A hosted command's prompt can name a skill (/vibe /skill:x), which the TUI invokes as one.
     if (host) {
      const hostedSkill = await skillTurn(text);
      if (hostedSkill === 'cancelled') return 'cancelled';
      if (hostedSkill) { this.#eachHost(h => h.prompted?.(typed, { queued: false })); return 'admitted'; }
     }
    }
   }
   if (!current() || !ticket) return 'cancelled';
   this.#eachHost(h => h.prompted?.(typed, { queued }));
   await this.#rt.results.watchAndReportPromptResult({
    ticket, results: this.#results, onError: this.#lateError(command.id, kind), extensionUserMessageTracker: this.#tracker,
    startPrompt: onPromptAdmitted => s.prompt(text, { images, ...(kind === 'prompt' ? { streamingBehavior: command.streamingBehavior } : {}), onPromptAdmitted }),
   });
   return 'admitted';
  });
 }
 // A prompt that fails after it was accepted (say, the provider rejected it).
 #lateError(id, command) { return e => this.#emit({ type: 'prompt_error', id, command, error: message(e) }); }
 #accept(type, extra = {}) { const command = { type, ...extra }; this.#gate.accept(command); return command; }
 // User input accepted but not yet admitted (or finished locally), for io.inputPending().
 #pendingInput(command, run) { this.#inputs.add(command); const done = () => { this.#inputs.delete(command); }; run.then(done, done); return run; }

 /** Sends a message as a new turn (or, while one runs, as `streamingBehavior` says). Slash commands run here too. */
 prompt({ id = randomUUID(), message: text, images, streamingBehavior }, timeout = 30000) {
  const command = this.#accept('prompt', { id, message: text, images, streamingBehavior });
  return this.#pendingInput(command, this.#serial('prompt', timeout, async () => {
   const ticket = this.#results.begin(id);
   try {
    const goalArgs = this.#rt.goalSlash?.parseRpcGoalSlash(text);
    if (goalArgs !== undefined) {
     // Handled before #input (where hosts intercept slash commands), so a host may refuse it here.
     this.#guard('/goal');
     try {
      const { objective } = await this.#rt.goalSlash.runRpcGoalSlash(goalArgs, this.#session, this.#goal, this.#ownUi, this.#plan?.state);
      if (objective === undefined) { this.#results.discard(ticket); return { agentInvoked: false }; }
      command.message = objective;
      const outcome = await this.#input('prompt', command, ticket);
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
      if (enable || await this.#confirmPlanExit()) {
       await plan.setMode(enable, option === 'parallel' || option === 'iterative' ? option : undefined);
       if (enable && option && !keyword) {
        command.message = option;
        const outcome = await this.#input('prompt', command, ticket);
        if (outcome === 'local') { this.#results.discard(ticket); return { agentInvoked: false }; }
        if (outcome === 'cancelled') this.#results.settle(ticket);
        return { agentInvoked: outcome !== 'cancelled' };
       }
      }
     }
     this.#results.discard(ticket); return { agentInvoked: false };
    }
    const outcome = await this.#input('prompt', command, ticket);
    // sessionChanged: the command replaced the transcript; failed: a built-in reported failure (OMP 18.12.6).
    if (outcome === 'local') { this.#results.discard(ticket); return { agentInvoked: false, ...command.result }; }
    if (outcome === 'builtin-agent') return { agentInvoked: true };
    if (outcome === 'cancelled') this.#results.settle(ticket);
    return {};
   } catch (e) { this.#results.discard(ticket); throw e; }
  }));
 }
 steer({ message: text, images }) { const c = this.#accept('steer', { message: text, images }); return this.#pendingInput(c, this.#serial('steer', 30000, async () => { await this.#input('steer', c); })); }
 followUp({ message: text, images }) { const c = this.#accept('follow_up', { message: text, images }); return this.#pendingInput(c, this.#serial('follow_up', 30000, async () => { await this.#input('follow_up', c); })); }
 /** Stop & send: aborts the turn, then starts this message. */
 interrupt({ id = randomUUID(), message: text, images }) {
  const command = this.#accept('abort_and_prompt', { id, message: text, images });
  this.#inputs.add(command);
  const done = () => { this.#inputs.delete(command); };
  return this.#serial('abort_and_prompt', 30000, async () => {
   this.#plan?.cancel(); this.#goal.stopForHostAbort(); this.#abortBuiltins('RPC command aborted by host');
   await this.#session.abort({ reason: this.#rt.messages.USER_INTERRUPT_LABEL });
   await this.#plan?.settle();
   const ticket = this.#results.begin(id);
   void this.#input('abort_and_prompt', command, ticket).then(
    outcome => { done(); if (outcome === 'cancelled') this.#results.settle(ticket); else if (outcome === 'local') this.#results.completeLocal(ticket); },
    e => { done(); this.#lateError(id, 'abort_and_prompt')(e); this.#results.fail(ticket, message(e)); });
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
  this.#accept('abort');
  return this.#call('abort', 30000, async () => {
   this.#plan?.cancel(); this.#goal.stopForHostAbort(); this.#abortBuiltins('RPC command aborted by host');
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
    unhostedCommands: [...this.#unhosted],
    ...Object.assign({}, ...this.#hosted.map(h => h.state?.() ?? {})),
    // The live model's selectable levels, `off` included (OMP's RPC get_available_thinking_levels).
    thinkingLevels: ['off', ...s.getAvailableThinkingLevels()],
    slowModeSupported: s.isSlowModeSupported(), slowModeEnabled: s.isSlowModeEnabled(), slowModeScope: s.getSlowModeScope() ?? null,
    cacheWarming: this.#rt.configRegistry.lookup('providers.cacheWarming')?.get(s.settings) ?? null,
   });
  });
 }
 commands() { return this.#serial('get_available_commands', 30000, async () => plain(await this.#commands())); }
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
   this.#guard('session'); this.#planIdle();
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

 // Keeps the helper roles this session owns on its live model: the user configured neither role, so they follow the model
 // the panel switched to. A role the user configured (before the session opened or since) is never overwritten.
 #applyHelperRoles() {
  const model = this.#session?.model; if (!model || !this.#settings) return;
  const fallback = {};
  for (const role of ['tiny', 'smol']) {
   if (!this.#helperRoles[role]) continue;
   const current = this.#settings.getModelRole(role);
   if (current && current !== this.#ownRoles[role]) { delete this.#helperRoles[role]; delete this.#ownRoles[role]; continue; }
   const value = `${model.provider}/${model.id}`;
   this.#ownRoles[role] = value; fallback[role] = value;
  }
  if (Object.keys(fallback).length) this.#settings.overrideModelRoles(fallback);
 }
 #planIdle() { if (this.#plan?.busy) throw new Error('Plan approval is being prepared'); }
 // Session operations a hosted command can refuse while it owns the session (a collab guest: the room's host runs them).
 // `detail`: for 'session', the host-supplied change function (undefined for the companion's and extensions' changes).
 #guard(op, detail) { for (const h of this.#hosted) { const why = h.refuse?.(op, detail); if (why) throw new Error(why); } }
 async #findModel(provider, modelId) {
  const s = this.#session, find = () => s.getAvailableModels().find(m => m.provider === provider && m.id === modelId);
  const model = find(); if (model) return model;
  await s.modelRegistry.awaitBackgroundRefresh();
  return find();
 }
 setModel(provider, modelId) {
  return this.#serial('set_model', 30000, async () => {
   this.#guard('model'); this.#planIdle();
   const model = await this.#findModel(provider, modelId);
   // The model picker lists the CLI's models; this session runs the SDK the companion loaded, which can be older.
   if (!model) { const v = versionAt(this.#rt.src); throw new Error(`Model not found: ${provider}/${modelId}${v ? `. Sessions here run OMP SDK ${v}, which does not know it: update OMP in Settings (the matching SDK installs with it) and let the companion restart` : ''}`); }
   await this.#session.setModel(model);
   this.#applyHelperRoles();
   return plain(model);
  });
 }
 cycleModel() { return this.#serial('cycle_model', 30000, async () => { this.#guard('model'); this.#planIdle(); const model = await this.#session.cycleModel(); this.#applyHelperRoles(); return plain(model); }); }
 availableModels() { return this.#serial('get_available_models', 60000, async () => { await this.#session.modelRegistry.awaitBackgroundRefresh(); return plain({ models: this.#session.getAvailableModels() }); }); }
 setThinking(level) { return this.#serial('set_thinking_level', 30000, async () => { this.#guard('thinking'); this.#planIdle(); this.#session.setThinkingLevel(level); }); }
 cycleThinking() { return this.#serial('cycle_thinking_level', 30000, async () => { this.#guard('thinking'); this.#planIdle(); const level = this.#session.cycleThinkingLevel(); return level ? { level } : null; }); }
 /** The dashboard's per-session toggles. */
 setPref(key, value) {
  return this.#serial(PREF_COMMANDS[key] ?? 'set_pref', 30000, async () => {
   const s = this.#session;
   if (key === 'fast') { if (!s.setFastMode(value) && value) throw new Error('Fast mode is unavailable for the current model.'); }
   else if (key === 'autoCompaction') s.setAutoCompactionEnabled(value);
   else if (key === 'autoRetry') s.setAutoRetryEnabled(value);
   else if (key === 'steeringMode' || key === 'followUpMode' || key === 'interruptMode') this.#rt.rpc.applyRpcQueueModeCommand(s, { type: PREF_COMMANDS[key], mode: value });
   // As OMP's RPC set_slow_mode / set_cache_warming: slow mode follows the live model; cache warming is a session override.
   else if (key === 'slowMode') { if (!s.setSlowMode(value) && value) throw new Error('Slow mode is unavailable for the current model.'); }
   else if (key === 'cacheWarming') s.setCacheWarmingMode(value);
   else throw new Error(`Unknown session setting: ${key}`);
  });
 }
 compact(customInstructions) { return this.#serial('compact', 0, async () => { this.#guard('compact'); this.#planIdle(); return plain(await this.#session.compact(customInstructions)); }); }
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
 #change(type, extra, timeout, change) { const command = this.#accept(type, extra); return this.#pendingInput(command, this.#serial(type, timeout, () => this.#changeNow(command, change))); }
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
   await this.#publishCommands();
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

 #needPlan() { if (!this.#plan) throw new Error('This OMP build has no plan-mode host.'); return this.#plan; }
 // OMP's TUI asks before leaving plan mode with a draft plan (handlePlanModeCommand); No keeps planning.
 async #confirmPlanExit() {
  const plan = this.#plan;
  if (!plan.state.enabled || !(await plan.hasDraft?.())) return true;
  return this.#ui.confirm('Exit plan mode?', 'This exits plan mode without approving a plan.');
 }
 // No time limit: leaving plan mode with a draft waits for the user's answer.
 setPlanMode(enabled, workflow) {
  return this.#serial('set_plan_mode', 0, async () => {
   const plan = this.#needPlan();
   if (!enabled && !(await this.#confirmPlanExit())) return plain({ planMode: plan.state });
   return plain({ planMode: await plan.setMode(enabled, workflow) });
  });
 }
 reviewPlan() { return this.#serial('review_plan', 30000, async () => plain({ proposal: await this.#needPlan().review() })); }
 /** Errors keep OMP's code (stale_proposal). The approved plan then runs in the background. */
 approvePlan(request) {
  return this.#serial('approve_plan', 30000, async () => {
   const run = await this.#needPlan().acceptApproval({ type: 'approve_plan', ...request });
   if (request.action === 'save') {
    // "Save and quit": the plan is saved (OMP 19's TUI save keeps planning), then a fresh session starts, which leaves
    // plan mode (handleClearCommand).
    const { savedPath } = await run();
    const changed = await this.#changeNow(this.#accept('new_session', {}));
    const sessionChanged = changed?.cancelled !== true;
    return { proposalId: request.proposalId, action: request.action, savedPath, sessionChanged, note: sessionChanged ? `Saved plan to ${savedPath}.` : `Saved plan to ${savedPath}, but could not start a new session.` };
   }
   this.#runPlan(run);
   return { proposalId: request.proposalId, action: request.action };
  });
 }
 #planNotice(level, text) { this.#emit({ type: 'notice', level, source: 'plan-mode', message: text }); }
 #runPlan(run) { this.#track(new Promise(resolve => setImmediate(resolve)).then(run).catch(e => this.#planNotice('error', message(e)))); }
 /** An extension's answer to the open plan review. Its "Save" keeps the review open, unlike the dashboard's save and quit. */
 #answerPlan(request) {
  return this.#serial('approve_plan', 0, async () => {
   const run = await this.#needPlan().acceptApproval(request);
   if (request.action === 'save') this.#planNotice('info', `Saved plan to ${(await run()).savedPath}.`);
   else this.#runPlan(run);
  }).catch(e => { this.#plan?.reopen?.(request.proposalId); if (this.alive) this.#planNotice('error', message(e)); });
 }
 /** ctx.resolvePlanReview, getPendingPlanReview and openPlanReview; #plan exists only once the extensions have started,
  * and an SDK's own complete plan host may lack these calls. */
 #planReviewActions() {
  return {
   resolvePlanReview: (reviewId, choice, input) => {
    const request = this.#plan?.answer?.(reviewId, choice, input);
    if (request) this.#track(this.#answerPlan(request));
    return !!request;
   },
   getPendingPlanReview: () => this.#plan?.pendingReview?.(),
   openPlanReview: async () => !!await this.#plan?.openReview?.(),
  };
 }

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
    for (const c of this.#builtinAborts) c.abort('RPC client disconnected');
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

const PREF_COMMANDS = { fast: 'set_fast_mode', autoCompaction: 'set_auto_compaction', autoRetry: 'set_auto_retry', steeringMode: 'set_steering_mode', followUpMode: 'set_follow_up_mode', interruptMode: 'set_interrupt_mode', slowMode: 'set_slow_mode', cacheWarming: 'set_cache_warming' };

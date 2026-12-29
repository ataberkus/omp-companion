// Loads OMP's SDK for the session host and starts its working-folder and goal parts.
import { sdkAccess, sdkFile, sdkPackage } from './omp-compat.mjs';
import * as os from 'node:os';
import { GoalController, goalSlashHost } from './hosts/goal-host.mjs';
import { loadPlanMode } from './hosts/plan-host.mjs';
import { loadCommandHosts } from './hosts/command-hosts.mjs';
import { preheat } from './omp-sdk.mjs';
import { loadCustomUI } from './hosts/custom-ui.mjs';
import { loadFormDialog } from './hosts/form-dialog.mjs';
import { loadMcpConfig } from './mcp-config.mjs';
import { scopeIrc } from './irc-scope.mjs';

// An SDK copy that fails to load (a newer OMP that moved files the companion imports, say) falls back to the next one;
// onFail(src, error) hears of each that did. Each folder's files are read ahead first (preheat), so the import, which holds
// Bun's event loop while it runs, does not also wait for a cold disk and antivirus scans.
export async function loadFirst(sources, onFail) {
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
 // No OMP auto-titles (the companion titles sessions), as in OMP's headless hosts.
 process.env.PI_NO_TITLE = '1';
 const { at, optional, pkg, text, runtime } = sdkAccess(src);
 const [m, oauth, themeRuntime, forkPlan, goalSlash, mcpReauth, restore, mcpManager] = await Promise.all([
  runtime(), pkg(sdkPackage.oauth), pkg(sdkPackage.themeRuntime),
  // Plan-mode and /goal hosting ship only in some OMP builds; state() reports plan mode only when it does.
  optional(sdkFile.rpcPlanMode), optional(sdkFile.rpcGoalSlash),
  at(sdkFile.mcpReauth),
  // `omp --restore` (task/restore.ts): a session goes on with the subagent turns its last process cut off.
  at(sdkFile.restore),
  at(sdkFile.mcpManager),
 ]);
 // OMP 19 replaced pi-tui's theme singleton with a theme service (ui/theme/service.ts) and a reactive current theme;
 // extensions get it through the ExtensionTheme facade (bold, italic, … helpers), as OMP's RPC host gives it.
 const theme = () => m.renderOutput.extensionTheme(themeRuntime.currentTheme());
 // Builds without OMP's RPC plan mode get the companion's (plan-host.mjs); without its pieces plan mode stays unsupported.
 const plan = forkPlan ?? await loadPlanMode({ at, pkg, text })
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
 const commandHosts = await loadCommandHosts({ at, optional, pkg, text, m });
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
  const [goalSettings, registry, format] = await Promise.all([at(sdkFile.goalSettings), at(sdkFile.builtinRegistry), at(sdkFile.format)]);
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

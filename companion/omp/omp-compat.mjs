// One SDK copy per runtime. Keep OMP's private layout and sibling package imports here so the
// install check, the session hosts and the import helpers all use the same paths and resolver.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PACKAGE = '@oh-my-pi/pi-coding-agent';
export const bundledSrc = () => path.dirname(fileURLToPath(import.meta.resolve(PACKAGE)));

/** The SDK files (under its src/) companion/omp/omp.mjs imports to start a session; a copy missing one cannot run sessions.
 *  OMP 19 moved the theme and word completion out of @oh-my-pi/pi-tui into the SDK (ui/theme, modes/view-model). */
export const RUNTIME_FILES = {
 sdk: 'sdk.ts', settingsMod: 'config/settings.ts', registryMod: 'config/model-registry.ts', configRegistry: 'config/registry.ts',
 main: 'main.ts', cliArgs: 'cli/args.ts', toolSettings: 'tools/settings.ts', authSync: 'session/auth-broker-config.ts',
 discovery: 'discovery/index.ts', discoveryHelpers: 'discovery/helpers.ts', bus: 'utils/event-bus.ts', runtimeInit: 'modes/runtime-init.ts',
 rpc: 'modes/rpc/rpc-mode.ts', btw: 'modes/rpc/rpc-btw.ts', goal: 'modes/rpc/rpc-goal.ts', results: 'modes/rpc/rpc-prompt-results.ts',
 settle: 'modes/rpc/rpc-session-settle.ts', sessionSettle: 'session/session-settle.ts', subagents: 'modes/rpc/rpc-subagents.ts', compat: 'modes/rpc/rpc-compat.ts',
 builtins: 'slash-commands/acp-builtins.ts', available: 'slash-commands/available-commands.ts', messages: 'session/messages.ts',
 builtinRegistry: 'slash-commands/builtin-registry.ts', slashParse: 'slash-commands/helpers/parse.ts',
 todo: 'tools/todo.ts', tokenRate: 'utils/token-rate.ts', modeSettings: 'modes/settings.ts', predict: 'predict/client.ts',
 sessionMod: 'session/session-manager.ts', agentRegistry: 'registry/agent-registry.ts', agentLifecycle: 'registry/agent-lifecycle.ts', ircBus: 'irc/bus.ts',
 themeService: 'ui/theme/service.ts', renderOutput: 'ui/extensions/render-output.tsx', words: 'modes/view-model/prompt/word-completion.ts',
};

/** The packages beside the SDK that companion/omp/omp.mjs imports to start a session (by module specifier); a copy where one
 *  does not resolve cannot run sessions. */
export const RUNTIME_PACKAGES = { oauth: '@oh-my-pi/pi-ai/oauth', themeRuntime: '@oh-my-pi/pi-tui/theme/runtime' };

// Files the companion uses beyond session startup. A candidate missing one would silently lose a feature.
const requiredFiles = {
 mcpReauth: 'mcp/oauth-reauth.ts', restore: 'task/restore.ts', mcpManager: 'mcp/manager.ts',
 goalSettings: 'goals/settings.ts', format: 'modes/view-model/chrome/format.ts',
 modelResolver: 'config/model-resolver.ts', modelRoles: 'config/model-roles.ts',
 modelSettings: 'config/model-settings.ts', localProtocol: 'internal-urls/local-protocol.ts',
 approvedPlan: 'plan-mode/approved-plan.ts', planJournal: 'plan-mode/journal.ts',
 modelTransition: 'plan-mode/model-transition.ts', planAutosave: 'plan-mode/plan-autosave.ts',
 planFiles: 'plan-mode/plan-files.ts', planSettings: 'plan-mode/settings.ts', builtinNames: 'tools/builtin-names.ts',
 pathUtils: 'tools/path-utils.ts', planApprovedPrompt: 'prompts/system/plan-mode-approved.md',
 planCompactPrompt: 'prompts/system/plan-mode-compact-instructions.md', logout: 'slash-commands/helpers/logout.ts',
 oauthTerminal: 'cli/oauth-terminal.ts', rpcLive: 'modes/rpc/rpc-live.ts', liveSettings: 'live/settings.ts',
 powerAssertionBackend: 'session/power-assertion-backend.ts', liveController: 'live/controller.ts',
 liveDevices: 'live/devices.ts', liveRoutes: 'live/routes.ts', remoteAudio: 'live/remote-audio.ts',
 liveVoices: 'live/voices.ts', vocalizer: 'tts/vocalizer.ts', loopLimit: 'modes/loop-limit.ts',
 loopCondition: 'modes/loop-condition.ts', vibeRuntime: 'vibe/runtime.ts',
 guidedInterview: 'goals/guided-interview.ts', mcpWriter: 'mcp/config-writer.ts',
 extensibilitySettings: 'extensibility/settings.ts', mcpSettings: 'mcp/settings.ts',
 keybindings: 'config/keybindings/keybindings.ts', extensionUIBlocks: 'modes/controllers/extension-ui-blocks.tsx',
 styles: 'ui/styles/index.ts', shellViews: 'ui/shell/views.ts', keyHints: 'ui/keys/hints.ts',
 commonStyles: 'ui/styles/panels/common.ts', tanController: 'modes/controllers/tan-command-controller.ts',
 omfgController: 'modes/controllers/omfg-controller.ts', cleansePanel: 'ui/overlays/panels/cleanse-panel.tsx',
 renderUtils: 'utils/render-utils.ts', textWidth: 'utils/text-width.ts', cleanseCheckers: 'cleanse/checkers.ts',
 cleanseLoop: 'cleanse/loop.ts', cleanseAgent: 'cleanse/agent.ts', cleanseBalance: 'cleanse/balance.ts',
 collabController: 'collab/controller.ts', collabGuest: 'collab/guest.ts', collabRegistry: 'collab/registry.ts',
 displayText: 'extensibility/inventory/display-text.ts', qr: 'ui/transcript/figures/qr.ts',
 formParse: 'tools/html-form/parse.ts', formData: 'tools/html-form/data.ts',
 askDialog: 'modes/view-model/overlays/ask-dialog.ts', hookEditor: 'modes/view-model/overlays/hook-editor.ts',
 claudeSessionStore: 'session/claude-session-store.ts', codexSessionStore: 'session/codex-session-store.ts',
 foreignSessionImport: 'session/foreign-session-import.ts', sessionStorage: 'session/session-storage.ts',
};
const requiredPackages = {
 agentCore: '@oh-my-pi/pi-agent-core', compaction: '@oh-my-pi/pi-agent-core/compaction',
 models: '@oh-my-pi/pi-catalog/models', utils: '@oh-my-pi/pi-utils', tui: '@oh-my-pi/pi-tui',
 paint: '@oh-my-pi/pi-tui/term/paint', render: '@oh-my-pi/pi-tui/term/render',
 memoryTerminal: '@oh-my-pi/pi-tui/testing/memory-terminal', inputDecoder: '@oh-my-pi/pi-tui/driver/input/decoder',
};
export const HOST_FILES = Object.values(requiredFiles);
export const HOST_PACKAGES = Object.values(requiredPackages);

// Feature detection: only some OMP releases include these commands or the modules they load.
const optionalFiles = {
 scheduledPrompts: 'session/scheduled-prompts.ts', secretId: 'secrets/id.ts', secretDetect: 'secrets/detect.ts',
 secretSettings: 'secrets/settings.ts', browserSession: 'utils/browser-session.ts', debugMenu: 'debug/menu.ts',
 reportBundle: 'debug/report-bundle.ts', profiler: 'debug/profiler.ts', systemInfo: 'debug/system-info.ts',
 debugAgents: 'debug/agents.ts', remoteDebugger: 'debug/remote-debugger.ts',
 localFileEditor: 'modes/local-file-editor.ts', internalURLs: 'internal-urls/index.ts',
 copyTargets: 'modes/view-model/overlays/copy-targets.ts', queueInput: 'modes/view-model/prompt/queue-input.ts',
 builtinSkills: 'slash-commands/builtin-skills.ts', rpcPlanMode: 'modes/rpc/rpc-plan-mode.ts',
 rpcGoalSlash: 'modes/rpc/rpc-goal-slash.ts', bashExecutor: 'exec/bash-executor.ts', lspClient: 'lsp/client.ts',
 seance: 'slash-commands/seance.ts',
};
export const sdkFile = Object.freeze({ ...RUNTIME_FILES, ...requiredFiles, ...optionalFiles });
export const sdkPackage = Object.freeze({ ...RUNTIME_PACKAGES, ...requiredPackages, natives: '@oh-my-pi/pi-natives' });

/** What a copy's src/ lacks of what the companion imports: missing files, and (under Bun, whose resolver loads sessions)
 *  package specifiers that do not resolve from it. Empty when it fits. Synchronous and cheap: a few dozen stats. */
export function unfitParts(src) {
 const missing = [...Object.values(RUNTIME_FILES), ...HOST_FILES].filter(f => !existsSync(path.join(src, f)));
 if (process.versions.bun) for (const spec of [...Object.values(RUNTIME_PACKAGES), ...HOST_PACKAGES]) { try { Bun.resolveSync(spec, src); } catch { missing.push(spec); } }
 return missing;
}

const files = new Set(Object.values(sdkFile));
const packages = new Set(Object.values(sdkPackage));

export function sdkAccess(src) {
 function file(rel) {
  if (!files.has(rel)) throw new Error('Unknown OMP SDK file: ' + rel);
  return path.join(src, rel);
 }
 const at = rel => import(pathToFileURL(file(rel)).href);
 const optional = rel => existsSync(file(rel)) ? at(rel) : null;
 const text = rel => readFile(file(rel), 'utf8');
 const pkg = spec => {
  if (!packages.has(spec)) throw new Error('Unknown OMP SDK package: ' + spec);
  return import(pathToFileURL(Bun.resolveSync(spec, src)).href);
 };
 async function runtime() {
  if (!existsSync(file(sdkFile.sdk))) throw new Error(`OMP's SDK was not found in ${src}. Run npm install, or point OMP_BIN at a checkout's packages/coding-agent/src/cli.ts.`);
  const entries = await Promise.all(Object.entries(RUNTIME_FILES).map(async ([key, rel]) => [key, await at(rel)]));
  return Object.fromEntries(entries);
 }
 return { at, optional, text, pkg, runtime };
}

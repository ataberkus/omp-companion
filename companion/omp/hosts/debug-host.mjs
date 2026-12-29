// /debug: OMP runs it only in its terminal UI (debug/index.tsx, DebugTools). The tools that do not need a terminal run
// here on the same SDK pieces. One process holds every panel session, so agents of other sessions are left out of what a
// session's tools report; terminal state, the protocol probe and the TUI transcript have no counterpart without a terminal.
import { sdkFile, sdkPackage } from '../omp-compat.mjs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { builtinEntry } from './command-hosts.mjs';
import { treeRoot } from '../irc-scope.mjs';
import { fenced } from './tui-context.mjs';

const TERMINAL = new Set(['terminal', 'protocols', 'transcript']);
const LOG_LINES = 50, SSE_CHARS = 20000;
const PROFILE_KEY = 'debug-profile';
const message = e => e instanceof Error ? e.message : String(e);

export const host = {
 name: 'debug',
 async load({ at, optional, pkg, m }) {
  const menu = await optional(sdkFile.debugMenu);
  if (!menu) return null;
  const entry = builtinEntry(m.builtinRegistry, 'debug');
  const tools = menu.DEBUG_TOOLS.filter(t => !TERMINAL.has(t.id));
  // The tools themselves load on first use: they are rarely run, and one that moved costs only itself.
  let loaded;
  const load = () => loaded ??= Promise.all([at(sdkFile.reportBundle), at(sdkFile.profiler), at(sdkFile.systemInfo), at(sdkFile.debugAgents), at(sdkFile.remoteDebugger), pkg(sdkPackage.natives), pkg(sdkPackage.utils)])
   .then(([bundle, profiler, system, agents, remote, natives, utils]) => ({ ...bundle, ...profiler, ...system, ...agents, ...remote, getWorkProfile: natives.getWorkProfile, getSessionsDir: utils.getSessionsDir, formatBytes: utils.formatBytes, maxAgeDays: menu.ARTIFACT_CACHE_MAX_AGE_DAYS }))
   .catch(e => { loaded = undefined; throw e; });
  return io => new DebugCommand(io, { ...entry, ...(entry.subcommands ? { subcommands: entry.subcommands.filter(s => !TERMINAL.has(s.name)) } : {}) }, tools, load);
 },
};

class DebugCommand {
 names = ['debug'];
 #io; #entry; #tools; #load; #profile;
 constructor(io, entry, tools, load) { this.#io = io; this.#entry = entry; this.#tools = tools; this.#load = load; }
 commands() { return [this.#entry]; }

 async run(parsed, { signal }) {
  const { ui, output } = this.#io;
  let id = parsed.args.trim();
  if (!id) {
   const picked = await ui.select('Debug tools', this.#tools.map(t => ({ label: t.label, description: t.detail })), { signal });
   id = this.#tools.find(t => t.label === picked)?.id;
   if (!id) return { consumed: true };
  }
  if (TERMINAL.has(id)) throw new Error(`/debug ${id} examines OMP's terminal UI, which a panel session does not have. Run it in a terminal omp.`);
  if (!this.#tools.some(t => t.id === id)) throw new Error(`Unknown debug tool: ${id}. Use one of: ${this.#tools.map(t => t.id).join(', ')}.`);
  const sdk = await this.#load();
  switch (id) {
   case 'open-artifacts': {
    const dir = (await this.#file())?.slice(0, -6);
    if (!dir || !(await fs.stat(dir).catch(() => null))?.isDirectory()) throw new Error('Artifact folder does not exist yet.');
    output(`Artifact folder on the companion's PC: \`${dir}\``);
    break;
   }
   case 'performance': await this.#startProfile(sdk); break;
   case 'work': {
    const work = sdk.getWorkProfile(30);
    if (!work.svg) throw new Error(`No work profile data (${work.sampleCount} samples).`);
    const file = path.join(await this.#scratch(), `work-profile-${Date.now()}.svg`);
    await fs.writeFile(file, work.svg);
    output(`Work profile of the last 30 s (${work.sampleCount} samples) saved on the companion's PC: \`${file}\``);
    break;
   }
   case 'dump': await this.#report(sdk, 'Report bundle saved', {}); break;
   case 'memory': await this.#report(sdk, 'Memory report saved', { memoryStats: sdk.collectMemoryStats() }); break;
   case 'logs': {
    const lines = (await (await sdk.createDebugLogSource()).getInitialText()).trimEnd().split('\n').filter(Boolean);
    output(lines.length ? `Last log entries (every session of the companion):\n\n${fenced(lines.slice(-LOG_LINES))}` : 'No log entries found for today.');
    break;
   }
   case 'system': output(fenced(sdk.formatSystemInfo(await sdk.collectSystemInfo()).split('\n').map(l => Bun.stripANSI(l)))); break;
   case 'request': {
    const agents = await this.#agents(sdk);
    output(agents.length ? agents.map(a => `**${a.displayName || a.id}** · ${a.status}${a.model ? ` · ${a.model}` : ''}\n\n${fenced(Bun.stripANSI(a.request ?? 'No provider request yet.').split('\n'))}`).join('\n\n') : 'No live agents in this session.');
    break;
   }
   case 'raw-sse': {
    const text = this.#io.session.rawSseDebugBuffer.toRawText();
    output(text.trim() ? `${text.length > SSE_CHARS ? 'The end of the captured provider stream:' : 'The captured provider stream:'}\n\n${fenced(text.slice(-SSE_CHARS).split('\n'))}` : 'No provider stream captured yet.');
    break;
   }
   case 'remote-debugger': {
    const running = sdk.getRemoteDebugger();
    if (!running && !await ui.confirm('Start the JavaScript debugger?', 'It opens an inspector socket into the companion process, with every session in it. It cannot be stopped again without restarting the companion.', { signal })) break;
    const info = running ?? await sdk.startRemoteDebuggerServer();
    output(`JavaScriptCore remote inspector ${running ? 'already running' : 'started'} on ${info.host}:${info.port}.`);
    break;
   }
   case 'clear-cache': {
    const dir = sdk.getSessionsDir(), stats = await sdk.getArtifactCacheStats(dir);
    if (!stats.count) { output('Artifact cache is empty.'); break; }
    if (!await ui.confirm('Clear artifact cache?', `Found ${stats.count} saved tool outputs (${sdk.formatBytes(stats.totalSize)}). Remove those of sessions unused for ${sdk.maxAgeDays} days? Transcripts and other session files stay.`, { signal })) break;
    const r = await sdk.clearArtifactCache(dir, sdk.maxAgeDays);
    output(`Removed ${r.removed} saved tool outputs from sessions unused for ${sdk.maxAgeDays} days.`);
    break;
   }
   default: throw new Error(`/debug ${id} is not available in the companion.`);
  }
  return { consumed: true };
 }

 async #file() { const m = this.#io.session.sessionManager; await m.flush(); return m.getSessionFile(); }
 async #scratch() { const dir = this.#io.session.localRoot; await fs.mkdir(dir, { recursive: true }); return dir; }
 // This session's agents only: the registry is shared by every session of the companion.
 async #agents(sdk) {
  const registry = this.#io.rt.agentRegistry.AgentRegistry.global(), root = this.#io.session.getAgentId?.();
  return (await sdk.snapshotAgents()).filter(a => a.id === root || treeRoot(registry, a.id) === root);
 }
 async #report(sdk, title, extra) {
  const s = this.#io.session;
  const r = await sdk.createReportBundle({ sessionFile: await this.#file(), settings: { model: s.model?.id, thinkingLevel: s.thinkingLevel, planModeEnabled: !!this.#io.planMode?.enabled }, agents: await this.#agents(sdk), ...extra });
  this.#io.output(`${title} on the companion's PC: \`${r.path}\`\n\n${r.files.map(f => `- ${f}`).join('\n')}\n\nReview it before sharing: session data, logs and settings may contain secrets.`);
 }

 // The TUI profiles until Enter; here until Stop on the run's chip, so the problem can be reproduced meanwhile.
 async #startProfile(sdk) {
  if (this.#profile) throw new Error('A CPU profile is already running. Stop it to get the report.');
  const session = await sdk.startCpuProfile();
  this.#profile = { sdk, session };
  this.#io.emit({ type: 'command_run', key: PROFILE_KEY, label: 'CPU profile (stop it for the report)', active: true });
  this.#io.output('CPU profiling started. Reproduce the problem, then stop the profile to get the report.');
 }
 async stopRun(key) {
  if ((key !== undefined && key !== PROFILE_KEY) || !this.#profile) return;
  const { sdk, session } = this.#profile;
  this.#profile = undefined;
  try { await this.#report(sdk, 'Performance report saved', { cpuProfile: await session.stop(), workProfile: sdk.getWorkProfile(30) }); }
  catch (e) { this.#io.notice('error', `Could not create the report: ${message(e)}`); }
  finally { this.#io.emit({ type: 'command_run', key: PROFILE_KEY, active: false }); }
 }
 async dispose() { const p = this.#profile; this.#profile = undefined; await p?.session.stop().catch(() => {}); }
}

// Slash commands and message input of an OMP session: the command list, OMP's builtins, and what a sent message turns into.
import { unhostedMessage } from './hosts/command-hosts.mjs';
import { plain, message } from '../core/util.mjs';

// OMP's `/wt` (alias `/worktree`) moves the session into a new worktree on a new branch: refused in a panel session,
// whose only isolation is the one chosen on New session.
const WORKTREE_COMMANDS = new Set(['wt', 'worktree']);
const WORKTREE_REFUSED = 'OMP Control Room sessions never move into a worktree of their own: /wt would create a branch and worktree you did not ask for. To work isolated, start a new session with "Isolated git worktree" ticked; to use another branch, switch it yourself in a terminal.';
// OMP 19.8.9's command catalog takes the features its own /plan, /goal and /loop handlers may use (older builds take a
// file-command loader there, and only `session` is required). None: the companion's hosts run and list those commands.
const HOST_FEATURES = { plan: false, loop: false, goal: false };

export class OmpCommands {
 #session;
 unhosted = new Set();
 builtinAborts = new Set();
 inputs = new Set();
 constructor(session) { this.#session = session; }


 async list() {
  const s = this.#session.session, rt = this.#session.rt;
  const { buildAvailableSlashCommands: build } = rt.available;
  const list = await (build.length > 1 ? build(s, HOST_FEATURES) : build(s));
  const hosted = this.#session.hosted.flatMap(h => h.commands());
  const own = new Set([...(this.#session.plan ? ['plan', 'plan-review'] : []), ...(rt.goalSlash ? ['goal'] : []), ...hosted.map(c => c.name)]);
  // OMP's /wt is left out (WORKTREE_COMMANDS): a panel session never moves into a worktree of its own.
  const all = [...(this.#session.plan?.commands() ?? []), ...(rt.goalSlash?.rpcGoalCommands(s) ?? []), ...hosted, ...list.filter(c => !own.has(c.name) && !(WORKTREE_COMMANDS.has(c.name) && (c.source ?? 'builtin') === 'builtin'))];
  // Built-ins OMP ships only for its terminal UI and nothing here runs: rejected instead of reaching the model as text,
  // unless an extension, custom or file command of that name takes them.
  const taken = new Set(all.flatMap(c => [c.name, ...(c.aliases ?? [])]));
  for (const h of this.#session.hosted) for (const n of h.names) taken.add(n);
  this.unhosted = new Set(rt.builtinRegistry.BUILTIN_SLASH_COMMANDS_INTERNAL.filter(c => !c.handle).flatMap(c => [c.name, ...(c.aliases ?? [])]).filter(n => !taken.has(n) && !(n.startsWith('plan') && !this.#session.plan) && n !== 'goal'));
  return all;
 }
 async publish() { if (this.#session.alive) this.#session.emit({ type: 'available_commands_update', commands: plain(await this.list()) }); }
 async #reloadPlugins() {
  const cwd = this.#session.session.sessionManager.getCwd(), h = this.#session.rt.discoveryHelpers;
  const project = await h.resolveActiveProjectRegistryPath(cwd);
  h.clearPluginRootsAndCaches(project ? [project] : undefined);
  await this.#session.session.refreshSkillsAndCommands();
  await this.publish();
 }

 // The SlashCommandRuntime OMP's RPC host gives built-in commands (18.12.6: MCP reconnect and a host abort signal).
 runtime(signal, background = task => this.#session.track(task())) {
  const s = this.#session.session, manager = this.#session.mcp, reauth = this.#session.rt.mcpReauth;
  return {
   session: s, sessionManager: s.sessionManager, settings: s.settings, cwd: s.sessionManager.getCwd(),
   output: t => this.#session.emit({ type: 'command_output', text: t }),
   refreshCommands: () => this.publish(),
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
   notifyTitleChanged: async () => this.#session.emit({ type: 'session_info_update', title: s.sessionName, sessionId: s.sessionId }),
   notifyConfigChanged: async () => { await this.#session.plan?.refreshPlanModelRole?.(); this.#session.emit({ type: 'config_update', model: plain(s.model), thinkingLevel: s.thinkingLevel }); },
  };
 }
 // A host abort (Stop, Stop & send): built-in commands still running are torn down and hosted commands told (abort?()).
 abortBuiltins(reason) {
  for (const c of this.builtinAborts) c.abort(reason);
  this.builtinAborts.clear();
  this.#session.eachHost(h => h.abort?.());
  this.#session.custom?.closeAll(reason);
 }
 // runRpcMode's ordered user input: extension input hooks, then skills, then OMP's built-in slash commands, then the model.
 input(kind, command, ticket) {
  const s = this.#session.session, sessionId = s.sessionId;
  return this.#session.gate.enqueue(async () => {
   const current = () => this.#session.gate.isCurrent(command) && !this.#session.shutdown && s.sessionId === sessionId;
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
   for (const h of this.#session.hosted) if (h.intercept?.(text, images, kind)) return 'local';
   // The session's skill descriptions are compressed by OMP's background model only from here on: the user's own input is
   // what starts that work (#open holds it), so nothing is asked of a model when the session merely opens.
   s.startSkillDescriptionCompression?.();
   if (kind !== 'steer' && kind !== 'follow_up') await this.#session.plan?.beforePrompt();
   if (!current()) return 'cancelled';
   if (kind === 'steer') { await s.steer(text, images); return 'admitted'; }
   if (kind === 'follow_up') { await s.followUp(text, images); return 'admitted'; }
   // What the user typed (or a command's prompt), for hosts that repeat it (/loop); queued: sent while a turn ran.
   let typed = command.message;
   const queued = s.isStreaming;
   if (kind === 'prompt') {
    const skillTurn = t => this.#session.rt.rpc.dispatchRpcSkillPrompt({ ticket, session: s, message: t, streamingBehavior: command.streamingBehavior, results: this.#session.results, onError: this.lateError(command.id, kind), extensionUserMessageTracker: this.#session.tracker, images, isCurrent: current });
    const skill = await skillTurn(text);
    if (skill === 'cancelled') return 'cancelled';
    if (skill) { this.#session.eachHost(h => h.prompted?.(typed, { queued: false })); return 'admitted'; }
    // Companion-hosted built-ins first (they may refine a text-mode built-in, like /todo edit), then OMP's.
    const parsed = this.#session.rt.slashParse.parseSlashCommand(text);
    const host = parsed ? this.#session.hosted.find(h => h.claims ? h.claims(parsed) : h.names.includes(parsed.name)) : undefined;
    if (!host && parsed && WORKTREE_COMMANDS.has(parsed.name)) throw new Error(WORKTREE_REFUSED);
    const abort = new AbortController();
    let builtin, background = false;
    this.builtinAborts.add(abort);
    try {
     builtin = host ? (await host.run(parsed, { images, signal: abort.signal })) ?? { consumed: true }
      : await this.#session.rt.builtins.executeAcpBuiltinSlashCommand(text, this.runtime(abort.signal, task => { background = true; this.#session.track(task().finally(() => this.builtinAborts.delete(abort))); }));
    } finally { if (!background) this.builtinAborts.delete(abort); }
    // The command replaced the transcript (and so invalidated input accepted before it): report it, whatever is current.
    if (builtin?.sessionChanged) { command.result = { sessionChanged: true, ...(builtin.note ? { note: builtin.note } : {}), ...(builtin.failed ? { failed: true } : {}) }; return 'local'; }
    if (!current()) return 'cancelled';
    if (builtin === false && parsed && this.unhosted.has(parsed.name)) throw new Error(unhostedMessage(parsed.name));
    if (builtin !== false) {
     if (!('prompt' in builtin)) {
      if (builtin.failed) command.result = { failed: true };
      if (builtin.agentInvoked === true) {
       void s.waitForIdle().then(() => this.#session.results.settle(ticket), e => this.#session.results.fail(ticket, message(e)));
       return 'builtin-agent';
      }
      return 'local';
     }
     text = typed = builtin.prompt;
     // A hosted command's prompt can name a skill (/vibe /skill:x), which the TUI invokes as one.
     if (host) {
      const hostedSkill = await skillTurn(text);
      if (hostedSkill === 'cancelled') return 'cancelled';
      if (hostedSkill) { this.#session.eachHost(h => h.prompted?.(typed, { queued: false })); return 'admitted'; }
     }
    }
   }
   if (!current() || !ticket) return 'cancelled';
   this.#session.eachHost(h => h.prompted?.(typed, { queued }));
   await this.#session.rt.results.watchAndReportPromptResult({
    ticket, results: this.#session.results, onError: this.lateError(command.id, kind), extensionUserMessageTracker: this.#session.tracker,
    startPrompt: onPromptAdmitted => s.prompt(text, { images, ...(kind === 'prompt' ? { streamingBehavior: command.streamingBehavior } : {}), onPromptAdmitted }),
   });
   return 'admitted';
  });
 }
 // A prompt that fails after it was accepted (say, the provider rejected it).
 lateError(id, command) { return e => this.#session.emit({ type: 'prompt_error', id, command, error: message(e) }); }
 accept(type, extra = {}) { const command = { type, ...extra }; this.#session.gate.accept(command); return command; }
 // User input accepted but not yet admitted (or finished locally), for io.inputPending().
 pendingInput(command, run) { this.inputs.add(command); const done = () => { this.inputs.delete(command); }; run.then(done, done); return run; }
}

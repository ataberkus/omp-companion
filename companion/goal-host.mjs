// `/goal` for OMP builds that do not ship modes/rpc/rpc-goal-slash.ts. Same contract as that module (parseRpcGoalSlash,
// rpcGoalModeState, rpcGoalCommands, runRpcGoalSlash), run on OMP's RpcGoalController. That controller lacks what the
// patched one adds for prompt hosts, so GoalController supplies it: goals auto-continue under goal.continuationModes'
// "interactive" profile (the shipped controller only reads "rpc"), the host's objective prompt is the goal's first turn,
// objective replacement and budget changes re-arm continuation, and the `goal` tool /guided-goal added leaves with the
// goal (the TUI's #goalToolAddedByMode).

const GOAL_SLASH = /^\/goal(?:\s+([\s\S]*))?$/;

/** The `/goal` host functions, given OMP's goal settings, its `/goal` command definition and duration formatter. */
export function goalSlashHost({ cfgGoalEnabled, goalCommand, formatCoarseDuration }) {
 const rpcGoalModeState = session => {
  const state = session.getGoalModeState();
  return { available: cfgGoalEnabled.get(session.settings), enabled: state?.enabled === true, goal: state?.goal ? { ...state.goal } : null };
 };
 return {
  /** The `/goal` arguments of a prompt, or undefined when the prompt is not `/goal`. */
  parseRpcGoalSlash(message) {
   if (typeof message !== 'string') return undefined;
   const match = GOAL_SLASH.exec(message.trim());
   return match ? (match[1] ?? '') : undefined;
  },
  rpcGoalModeState,
  /** `/goal` for the command catalog; absent while goal mode is disabled. */
  rpcGoalCommands(session) {
   if (!cfgGoalEnabled.get(session.settings)) return [];
   return [{ name: goalCommand.name, description: goalCommand.description, input: goalCommand.inlineHint ? { hint: goalCommand.inlineHint } : undefined, subcommands: goalCommand.subcommands, source: 'builtin' }];
  },
  /** Runs one `/goal` command. Returns the objective the host submits as the goal's first prompt (`/goal <objective>`, `/goal set`). */
  async runRpcGoalSlash(args, session, controller, ui, planMode) {
   // The TUI's #goalCommandBlocked: plan, vibe, precise, then the setting.
   if (planMode?.enabled || session.getPlanModeState()?.enabled) throw new Error('Exit plan mode first.');
   if (session.getVibeModeState()?.enabled) throw new Error('Exit vibe mode first.');
   if (session.getPreciseModeState()?.enabled) throw new Error('Exit precise mode first.');
   if (!cfgGoalEnabled.get(session.settings)) throw new Error('Goal mode is disabled. Enable it in settings (goal.enabled).');
   const requireUi = () => { if (!ui) throw new Error('This goal command needs a dialog; provide an objective or budget explicitly.'); return ui; };
   const current = () => rpcGoalModeState(session);
   const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args.trim());
   let sub = match?.[1].toLowerCase(), rest = match?.[2]?.trim() ?? '';
   if (!goalCommand.subcommands?.some(c => c.name === sub)) { rest = args.trim(); sub = undefined; }
   const state = current();
   if (!sub && !rest && state.goal) {
    // The TUI's #openGoalMenu.
    const summary = state.goal.objective.length > 48 ? `${state.goal.objective.slice(0, 47)}…` : state.goal.objective;
    const choice = await requireUi().select(state.enabled ? `Goal: ${summary} (${state.goal.status})` : `Goal paused: ${summary}`, state.enabled ? ['Show details', 'Adjust budget…', 'Pause', 'Drop'] : ['Resume', 'Show details', 'Adjust budget…', 'Drop']);
    sub = { 'Show details': 'show', 'Adjust budget…': 'budget', Pause: 'pause', Resume: 'resume', Drop: 'drop' }[choice ?? ''];
    if (!sub) return {};
   }
   if (sub === 'set' || !sub) {
    const { goal, enabled } = current();
    if (goal && !enabled) throw new Error('Resume the current goal first, or drop it before setting a new objective.');
    if (!sub && enabled) throw new Error('Goal mode is already active. Use /goal to manage it, or /goal drop to start over.');
    const objective = rest || (await requireUi().input('Goal objective'))?.trim();
    if (!objective) return {};
    if (current().enabled) await controller.replace(objective);
    else await controller.handle({ op: 'create', objective }, { hostTurn: true });
    return { objective };
   }
   if (sub !== 'budget' && rest) throw new Error(`/goal ${sub} takes no arguments`);
   switch (sub) {
    case 'show': {
     // The TUI's #showGoalDetails.
     const { goal, enabled } = current();
     session.emitNotice('info', goal ? [
      `Objective: ${goal.objective}`,
      `Status: ${goal.status}${enabled ? '' : ' (paused)'}`,
      `Tokens: ${goal.tokensUsed.toLocaleString()}${goal.tokenBudget === undefined ? ' (no budget)' : ` / ${goal.tokenBudget.toLocaleString()} (${Math.max(0, goal.tokenBudget - goal.tokensUsed).toLocaleString()} left)`}`,
      `Time spent: ${formatCoarseDuration(goal.timeUsedSeconds * 1000)}`,
     ].join('\n') : 'No goal set.', 'goal-mode');
     break;
    }
    case 'pause':
     if (!current().enabled) throw new Error('No active goal to pause.');
     await controller.handle({ op: 'pause' });
     break;
    case 'resume':
     if (current().enabled || current().goal?.status !== 'paused') throw new Error('No paused goal to resume.');
     await controller.handle({ op: 'resume' });
     break;
    case 'drop':
     if (!current().goal) throw new Error('No goal to drop.');
     if (await requireUi().confirm('Drop goal?', 'This removes the goal record. Accumulated usage stays in the session log.')) await controller.handle({ op: 'drop' });
     break;
    case 'budget': {
     const { goal, enabled } = current();
     if (!enabled) throw new Error(goal ? 'Resume the goal before adjusting the budget.' : 'No active goal.');
     if (goal.status === 'complete') throw new Error('Goal is already complete.');
     const raw = rest || (await requireUi().input('Goal budget (number, `off`, or empty to cancel)', goal?.tokenBudget?.toString()))?.trim();
     if (!raw) break;
     const budget = raw.toLowerCase() === 'off' ? undefined : Number(raw);
     if (budget !== undefined && (!/^\d+$/.test(raw) || !Number.isSafeInteger(budget) || budget <= 0)) throw new Error('Goal budget must be a positive integer or `off`.');
     await controller.setBudget(budget);
     break;
    }
   }
   return {};
  },
 };
}

/**
 * OMP's shipped RpcGoalController with the patched controller's interface: continuationMode (the "interactive" profile),
 * handle(command, { hostTurn }), replace(objective), setBudget(budget), and hostTurnDone() once the host's prompt is
 * admitted or abandoned. The controller sees the session through a view whose settings map the profile onto the "rpc"
 * entry it reads, and which reports the host's pending objective prompt as an admitted submission so the controller's
 * own continuation never races it. `held()` true withholds continuation, as the TUI's #scheduleGoalContinuation does while
 * loop mode is on: the controller then reads a profile with no continuation mode.
 * The controller strips at goal exit only a `goal` tool it added itself; the one /guided-goal adds for its interview
 * (guide(true)) belongs to goal mode too, as the TUI's #goalToolAddedByMode, and leaves when the goal is paused, dropped,
 * completed, or reconciled away by a session switch (#removeGoalToolPreservingRoster).
 */
export class GoalController {
 #inner; #session; #cfgGoalEnabled; #hostTurn = false; #guidedTool = false;
 constructor(RpcGoalController, session, onContinuationDropped, { cfgGoalEnabled, cfgGoalContinuationModes }, continuationMode = 'interactive', held = () => false) {
  this.#session = session;
  this.#cfgGoalEnabled = cfgGoalEnabled;
  const settings = session.settings.overlay(), withheld = session.settings.overlay();
  const follow = modes => cfgGoalContinuationModes.override(settings, modes.includes(continuationMode) ? ['rpc'] : []);
  follow(cfgGoalContinuationModes.get(session));
  cfgGoalContinuationModes.listen(session, follow);
  cfgGoalContinuationModes.override(withheld, []);
  const view = new Proxy(session, {
   get: (target, key) => {
    if (key === 'settings') return held() ? withheld : settings;
    if (key === 'hasAdmittedSubmission') return this.#hostTurn || target.hasAdmittedSubmission;
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
   },
  });
  const inner = this.#inner = new RpcGoalController(view, onContinuationDropped);
  // Every reconcile (the controller's own after a session change too) first clears the source session's goal, as the
  // TUI's #clearTransientModeState does: the guided `goal` tool leaves with it, before the target's goal re-adds its own.
  const reconcile = RpcGoalController.prototype.reconcile;
  inner.reconcile = options => {
   const goal = session.getGoalModeState();
   if (!this.#guidedTool || !(goal?.enabled || goal?.goal?.status === 'paused')) return reconcile.call(inner, options);
   return this.#dropGuidedTool().then(() => reconcile.call(inner, options));
  };
 }
 get continuationPending() { return this.#inner.continuationPending; }
 stopForHostAbort() { this.#inner.stopForHostAbort(); }
 settled() { return this.#inner.settled(); }
 beginSessionChange() { return this.#inner.beginSessionChange(); }
 endSessionChange(options) { return this.#inner.endSessionChange(options); }
 reconcile(options) { return this.#inner.reconcile(options); }
 observe(event) {
  // The host's objective prompt started: from here the session itself reports the turn.
  if (event.type === 'agent_start') this.#hostTurn = false;
  // A completed goal (mode "exiting" at its turn's end) or a dropped one leaves goal mode.
  const exits = (event.type === 'agent_end' && this.#session.getGoalModeState()?.mode === 'exiting') || (event.type === 'goal_updated' && event.state?.goal?.status === 'dropped');
  this.#inner.observe(event);
  if (exits && this.#guidedTool) {
   this.#inner.settled().then(() => this.#dropGuidedTool())
    .catch(e => this.#session.emitNotice('error', `Goal mode could not remove its goal tool: ${e instanceof Error ? e.message : e}`, 'goal-mode'));
  }
 }
 /** /guided-goal added `goal` to the live roster for its interview (true): goal mode's exit removes it. */
 guide(added) { this.#guidedTool = added === true; }
 async #dropGuidedTool() {
  if (!this.#guidedTool) return;
  this.#guidedTool = false;
  const s = this.#session, live = s.getEnabledToolNames();
  if (live.includes('goal')) await s.setActiveToolsByName(live.filter(name => name !== 'goal'));
 }
 hostTurnDone() { this.#hostTurn = false; }
 /** `hostTurn`: the host prompts with the objective right after `create`, so the goal must not start its own turn first. */
 async handle(command, { hostTurn = false } = {}) {
  if (hostTurn) this.#hostTurn = true;
  let result;
  try { result = await this.#inner.handle(command); }
  catch (e) { if (hostTurn) this.#hostTurn = false; throw e; }
  if (command.op === 'pause') await this.#dropGuidedTool();
  return result;
 }
 /** `/goal set` while a goal runs: replaces its objective; the host prompts with it next. */
 async replace(objective) {
  await this.#inner.settled();
  const s = this.#session;
  if (!this.#cfgGoalEnabled.get(s.settings)) throw new Error('Goal mode is disabled (goal.enabled).');
  if (s.getPlanModeState()?.enabled) throw new Error('Exit plan mode before starting a goal.');
  if (!s.getGoalModeState()?.enabled) throw new Error('No active goal to replace.');
  this.#hostTurn = true;
  try {
   s.setGoalModeState(await s.goalRuntime.replaceGoal({ objective }));
   if (s.isStreaming) await s.sendGoalModeContext({ deliverAs: 'steer' });
  } catch (e) { this.#hostTurn = false; throw e; }
  return this.#inner.handle({ op: 'get' });
 }
 /** Sets or clears (undefined) the active goal's token budget; a goal the old budget stopped continues. */
 async setBudget(tokenBudget) {
  await this.#inner.settled();
  const s = this.#session;
  if (!s.getGoalModeState()?.enabled) throw new Error('No active goal.');
  await s.goalRuntime.onBudgetMutated(tokenBudget);
  this.#rearm();
  return this.#inner.handle({ op: 'get' });
 }
 /** A host's hold ended at user input (the TUI's next getUserInput schedules continuation): an idle goal continues. */
 release() { this.#rearm(); }
 // The shipped controller re-arms and schedules continuation only when a turn ends, so an idle session gets the end of
 // a non-goal turn, as the interactive host re-arms after a budget change.
 #rearm() {
  const s = this.#session;
  if (!s.isStreaming && !s.hasAdmittedSubmission && !this.#inner.continuationPending && s.getGoalModeState()?.mode === 'active') this.#inner.observe({ type: 'agent_end', messages: [] });
 }
}

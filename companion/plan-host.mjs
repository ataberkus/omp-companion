// Native plan mode (/plan, /plan-review, plan approval). OMP ships it only in its terminal UI, so the companion runs it
// as an RPC-style host with the public API and frames of the fork's RpcPlanMode (plan_mode_changed, plan_review,
// plan_review_clear; approve_plan actions preserve/fresh/compact/refine/save), built on the plan-mode mechanism OMP 19's
// terminal UI uses (interactive-mode.ts #enterPlanMode, #exitPlanMode, #tearDownPlanMode, handlePlanApproval,
// openPlanReview, #approvePlan, #savePlan):
// - the session's plan-proposal handler receives the model's `propose` call; the planning turn is then stopped silently
//   (markPlanInternalAbortPending + abort), as the TUI's #abortPlanApprovalTurnSilently does, and the plan file is
//   captured as the pending proposal;
// - PlanModeState has no reviewPending, so the hold on further model calls while a review is pending is an agent
//   before-model-call gate (an IRC wake or hidden next-turn message starts a turn that the gate stops before the model);
// - the pre-plan model is journaled on the plan's mode_change entries (plan-mode/journal.ts) for a reopened session;
// - Stop during the "compact" approval behaves like the TUI: the plan stays approved and plan mode ends, but execution
//   is not dispatched and the plan reference rides on the next submitted turn.
// Beyond the fork's contract, the TUI's own pieces: hasDraft() (the "Exit plan mode?" check of handlePlanModeCommand)
// and the approve_plan action "save" (the review's Save: write the plan to a project file; the review stays open).

/** Loads OMP's plan-mode pieces from one SDK copy; `text(rel)` reads an SDK src/ file. Returns { RpcPlanMode }. */
export async function loadPlanMode({ at, pkg, text }) {
 const [compaction, catalog, utils, resolver, roles, modelSettings, local, approved, transition, autosave, files, planSettings, journal, messages, builtinNames, pathUtils, approvedPrompt, compactPrompt] = await Promise.all([
  pkg('@oh-my-pi/pi-agent-core/compaction'), pkg('@oh-my-pi/pi-catalog/models'), pkg('@oh-my-pi/pi-utils'),
  at('config/model-resolver.ts'), at('config/model-roles.ts'), at('config/model-settings.ts'), at('internal-urls/local-protocol.ts'), at('plan-mode/approved-plan.ts'),
  at('plan-mode/model-transition.ts'), at('plan-mode/plan-autosave.ts'), at('plan-mode/plan-files.ts'), at('plan-mode/settings.ts'),
  at('plan-mode/journal.ts'), at('session/messages.ts'), at('tools/builtin-names.ts'), at('tools/path-utils.ts'),
  text('prompts/system/plan-mode-approved.md'), text('prompts/system/plan-mode-compact-instructions.md'),
 ]);
 const deps = {
  CompactionCancelledError: compaction.CompactionCancelledError, routedModelsAreEqual: catalog.routedModelsAreEqual,
  logger: utils.logger, prompt: utils.prompt, Snowflake: utils.Snowflake,
  resolveModelRoleValue: resolver.resolveModelRoleValue, formatModelStringWithRouting: resolver.formatModelStringWithRouting,
  resolveExactModelIdentity: resolver.resolveExactModelIdentity,
  getKnownRoleIds: roles.getKnownRoleIds, cfgCycleOrder: modelSettings.cfgCycleOrder, copyLocalArtifacts: local.copyLocalArtifacts, resolveLocalRoot: local.resolveLocalRoot,
  humanizePlanTitle: approved.humanizePlanTitle, resolvePlanTitle: approved.resolvePlanTitle, resolvePlanModelTransition: transition.resolvePlanModelTransition,
  autosaveApprovedPlan: autosave.autosaveApprovedPlan, planSaveFileName: autosave.planSaveFileName, resolveToCwd: pathUtils.resolveToCwd,
  readPlanFile: files.readPlanFile, resolvePlanFilePath: files.resolvePlanFilePath, listPlanFiles: files.listPlanFiles,
  cfgPlanDefaultOnStartup: planSettings.cfgPlanDefaultOnStartup, cfgPlanEnabled: planSettings.cfgPlanEnabled,
  prePlanJournalData: journal.prePlanJournalData, readPrePlanJournalData: journal.readPrePlanJournalData,
  USER_INTERRUPT_LABEL: messages.USER_INTERRUPT_LABEL, isMCPToolName: builtinNames.isMCPToolName,
  planModeApprovedPrompt: approvedPrompt, planModeCompactInstructionsPrompt: compactPrompt,
 };
 for (const [name, value] of Object.entries(deps)) if (value === undefined) throw new Error(`OMP's plan-mode ${name} was not found`);
 return { RpcPlanMode: planModeClass(deps) };
}

const stale = message => Object.assign(new Error(message), { code: 'stale_proposal' });

// Extensions' plan review choices (PlanReviewChoice) and the host's own action for each; keeping the context is off past
// this share of the model's window, as in the TUI.
const CHOICE_ACTIONS = { execute: 'fresh', compact: 'compact', keep: 'preserve', refine: 'refine', save: 'save' };
const ACTION_CHOICES = Object.fromEntries(Object.entries(CHOICE_ACTIONS).map(([choice, action]) => [action, choice]));
const KEEP_CONTEXT_LIMIT_PERCENT = 95;

function planModeClass(d) {
 const { CompactionCancelledError, routedModelsAreEqual, logger, prompt, Snowflake, USER_INTERRUPT_LABEL } = d;
 const snapshot = session => session.model ? { model: session.model, thinkingLevel: session.configuredThinkingLevel() } : undefined;

 /** Native restrictions stay active until a current, explicit approval finishes preparation. */
 return class RpcPlanMode {
  #workflow = 'parallel'; #entered = false; #sessionId;
  // The plan file an approval made the execution reference, journaled as approvedPlanFilePath for the session to restore.
  #approvedPath;
  // #previousModel: the TUI's #planModePreviousModelState ({ model?, identity?, thinkingLevel }), set only when the plan
  // role moved the model on entry (or restored from the journal); #previousTools its #planModePreviousToolPresentation.
  #previousTools; #previousModel; #suspendedModel; #pendingModel; #planRoleValue; #proposal;
  #generation = 0; #acceptProposals = false; #reviewWork = Promise.resolve(); #approvalWork; #detachReviewGate;
  // The generation a host Stop cancelled while an approval was in flight (see #executeApproval).
  #stopped;

  constructor(session, output) { this.session = session; this.output = output; this.#sessionId = session.sessionId; }

  get state() {
   const state = this.session.getPlanModeState();
   return {
    available: d.cfgPlanEnabled.get(this.session.settings),
    enabled: state?.enabled === true,
    reviewPending: state?.reviewPending === true,
    planFilePath: state?.planFilePath,
    workflow: state?.workflow,
   };
  }
  get proposal() { return this.#proposal; }
  get busy() { return this.#approvalWork !== undefined; }

  commands() {
   if (!this.state.available) return [];
   return [
    { name: 'plan', description: 'Toggle native read-only planning', input: { hint: '[on|off|parallel|iterative|prompt]' }, source: 'builtin', subcommands: ['on', 'off', 'parallel', 'iterative'].map(name => ({ name })) },
    { name: 'plan-review', description: 'Review the current plan before explicit approval', source: 'builtin' },
   ];
  }

  #fileOptions() {
   const manager = this.session.sessionManager;
   return { cwd: manager.getCwd(), localProtocolOptions: { getArtifactsDir: () => manager.getArtifactsDir(), getSessionId: () => manager.getSessionId() } };
  }
  #read(planFilePath) { return d.readPlanFile(planFilePath, this.#fileOptions()); }
  /** The TUI's #hasPlanModeDraftContent: the plan file or a session-local `*plan.md` holds text. */
  async hasDraft() {
   const state = this.session.getPlanModeState();
   const candidates = new Set([state?.planFilePath || this.#defaultPlanPath(), ...(await d.listPlanFiles(this.#fileOptions()))]);
   for (const candidate of candidates) if ((await this.#read(candidate))?.trim()) return true;
   return false;
  }
  /** The TUI's #getPlanFilePath. */
  #defaultPlanPath() { return this.session.getPlanReferencePath() || 'local://PLAN.md'; }
  #publish() { this.output({ type: 'plan_mode_changed', planMode: this.state }); }
  #clearProposal(choice, by = 'local') {
   if (!this.#proposal) return;
   const proposalId = this.#proposal.id;
   this.#proposal = undefined;
   this.#answered = undefined;
   this.output({ type: 'plan_review_clear', proposalId });
   this.#tellExtensions({ type: 'plan_review_resolved', reviewId: proposalId, sessionId: this.#sessionId, choice, by });
  }

  // What extensions see of a review (plan_review_requested, ctx.getPendingPlanReview, ctx.resolvePlanReview).
  #answered; // the review an extension has answered while its answer is still being carried out
  #told = Promise.resolve();
  /** In order: a review's resolved event waits until its requested event was delivered. */
  #tellExtensions(event) {
   const runner = this.session.extensionRunner;
   if (runner) this.#told = this.#told.then(() => runner.emit(event)).catch(error => this.#report(error));
  }
  #tiers() {
   const models = this.session.getRoleModelCycle(d.cfgCycleOrder.get(this.session.settings))?.models;
   return models?.length > 1 ? models : undefined;
  }
  #keepDisabled(model) {
   const contextWindow = model?.contextWindow;
   const usage = typeof contextWindow === 'number' ? this.session.getContextUsage({ contextWindow }) : this.session.getContextUsage();
   return usage !== undefined && usage.percent > KEEP_CONTEXT_LIMIT_PERCENT;
  }
  #reviewRequest({ id, title, planFilePath, content }) {
   const tiers = this.#tiers();
   return {
    type: 'plan_review_requested', reviewId: id, sessionId: this.#sessionId, title, planFilePath, planContent: content,
    options: [
     { id: 'execute', label: 'Approve and execute', disabled: false },
     { id: 'compact', label: 'Approve and compact context', disabled: false },
     { id: 'keep', label: 'Approve and keep context', disabled: this.#keepDisabled(this.#previousModel?.model) },
     { id: 'refine', label: 'Refine plan', disabled: false },
     { id: 'save', label: 'Save', disabled: false },
    ],
    ...(tiers ? { tiers: tiers.map(t => ({ role: t.role, provider: t.model.provider, model: t.model.id, ...(t.explicitThinkingLevel && t.thinkingLevel ? { thinkingLevel: t.thinkingLevel } : {}) })) } : {}),
   };
  }
  /** ctx.getPendingPlanReview: the open review nobody has answered yet. */
  pendingReview() {
   const open = this.#proposal;
   return open && !this.busy && this.#answered !== open.id ? this.#reviewRequest(open) : undefined;
  }
  /** ctx.resolvePlanReview: the approve_plan command for an extension's answer, or undefined when it does not apply. */
  answer(reviewId, choice, input) {
   const open = this.#proposal;
   if (!open || open.id !== reviewId || this.busy || this.#answered === open.id || !Object.hasOwn(CHOICE_ACTIONS, choice)) return;
   const feedback = input?.feedback, role = input?.role;
   if (choice === 'refine' && !(typeof feedback === 'string' && feedback.trim())) return;
   const tier = role === undefined ? undefined : this.#tiers()?.find(t => t.role === role);
   if (role !== undefined && (!tier || choice === 'refine' || choice === 'save')) return;
   if (choice === 'keep' && this.#keepDisabled(tier ? tier.model : this.#previousModel?.model)) return;
   if (choice !== 'save') this.#answered = open.id;
   return {
    type: 'approve_plan', proposalId: open.id, action: CHOICE_ACTIONS[choice], by: 'extension',
    ...(choice === 'refine' ? { feedback: feedback.trim() } : {}), ...(tier ? { executionModel: role } : {}),
   };
  }
  /** An extension's answer could not be carried out: the review can be answered again. */
  reopen(reviewId) { if (this.#answered === reviewId) this.#answered = undefined; }
  /** ctx.openPlanReview: whether a review is open now. It never interrupts a turn. */
  async openReview() {
   if (!this.state.enabled || this.busy) return false;
   if (this.#proposal) return this.#answered !== this.#proposal.id;
   if (this.session.isStreaming || this.session.isCompacting) return false;
   try { return !!await this.review(false); }
   catch { return false; }
  }

  /** The host's Stop: invalidates pending review/approval before the asynchronous native abort starts. */
  cancel() { this.#cancel(true); }
  #cancel(stop) {
   if (stop && this.#approvalWork) this.#stopped = this.#generation;
   this.#generation++;
   this.#acceptProposals = false;
   this.#clearProposal();
   this.session.clearPlanInternalAbortPending();
   if (this.#approvalWork) this.session.abortCompaction(USER_INTERRUPT_LABEL);
  }

  async settle() { await this.#reviewWork; await this.#approvalWork; }

  // OMP keeps tools registered after the snapshot (an extension's, a late MCP selection) and needs the snapshot's
  // registered names to tell them apart. `withRead` forces `read` on for executing an approved plan.
  #restoreTools(tools, withRead = false) {
   const enabled = withRead ? [...new Set([...tools.enabled, 'read'])] : tools.enabled;
   return this.session.restoreNonMCPToolPresentation(enabled, tools.mounted, tools.registered);
  }

  /** The TUI's #planModeJournalData: the plan file and the pre-plan model selection. */
  #journalData() {
   const previous = this.#previousModel;
   const identity = previous?.identity ?? (previous?.model ? d.formatModelStringWithRouting(previous.model) : undefined);
   return d.prePlanJournalData(identity ? { identity, thinkingLevel: previous?.thinkingLevel } : undefined);
  }
  #persist() {
   const state = this.session.getPlanModeState();
   if (state?.enabled) {
    this.session.sessionManager.appendModeChange('plan', {
     planFilePath: state.planFilePath, workflow: state.workflow ?? this.#workflow, reviewPending: state.reviewPending === true, ...this.#journalData(),
    });
   } else this.session.sessionManager.appendModeChange('none', this.#approvedPath ? { approvedPlanFilePath: this.#approvedPath } : undefined);
  }

  /** Loads the target journal, not the source session's transient snapshots (the TUI's #reconcileModeFromSession plan part). */
  async reconcile() {
   this.#cancel(false);
   this.#detachReviewGate?.();
   this.#detachReviewGate = undefined;
   const suspendedModel = this.#sessionId === this.session.sessionId ? this.#suspendedModel : undefined;
   this.#suspendedModel = undefined;
   this.#sessionId = this.session.sessionId;
   this.session.setPlanProposalHandler(null);
   this.session.setPlanModeState(undefined);
   this.#entered = false; this.#approvedPath = undefined;
   this.#previousTools = undefined; this.#previousModel = undefined; this.#pendingModel = undefined;
   const context = this.session.sessionManager.buildSessionContext();
   const data = context.modeData;
   this.#workflow = data?.workflow === 'iterative' ? 'iterative' : 'parallel';
   if (!this.state.available) {
    // Clear stale plan mode so re-enabling the setting later does not restore an old plan session.
    if (context.mode === 'plan') this.session.sessionManager.appendModeChange('none');
    this.#publish();
    return;
   }
   const byDefault = context.mode !== 'plan' && context.messages.length === 0 && !this.session.sessionManager.getEntries().some(entry => entry.type === 'mode_change') && d.cfgPlanDefaultOnStartup.get(this.session.settings);
   // #enter refuses a --no-tools session, which must still open: the TUI only warns, and leaves a journaled plan for a
   // session that can run it.
   if (this.session.restrictToolNames && (context.mode === 'plan' || byDefault)) {
    this.output({ type: 'notice', level: 'warning', source: 'plan-mode', message: 'Plan mode is unavailable in a --no-tools session.' });
    this.#publish();
    return;
   }
   if (context.mode === 'plan') {
    const prePlan = d.readPrePlanJournalData(data);
    const model = prePlan ? d.resolveExactModelIdentity(prePlan.identity, this.session.modelRegistry) : undefined;
    const previousModel = prePlan ? { ...(model ? { model } : {}), identity: prePlan.identity, thinkingLevel: prePlan.thinkingLevel } : undefined;
    await this.#enter(this.#workflow, typeof data?.planFilePath === 'string' ? data.planFilePath : undefined, { restored: true, previousModel });
    if (suspendedModel) await this.#applyModel(suspendedModel);
    if (data?.reviewPending === true) {
     try { await this.review(); } catch (error) { this.#report(error); }
    }
   } else if (byDefault) await this.#enter('parallel');
   this.#publish();
  }

  async setMode(enabled, workflow) {
   if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
   if (workflow !== undefined && workflow !== 'parallel' && workflow !== 'iterative') throw new Error('workflow must be "parallel" or "iterative"');
   this.#cancel(false);
   await this.settle();
   if (enabled) {
    if (this.state.enabled) {
     const state = this.session.getPlanModeState();
     this.#workflow = workflow ?? state.workflow ?? this.#workflow;
     this.session.setPlanModeState({ ...state, workflow: this.#workflow });
     this.#persist();
    } else {
     // The TUI's /plan refusals (handlePlanModeCommand, #enterPlanMode).
     if (!this.state.available) throw new Error('Plan mode is disabled. Enable it in settings (plan.enabled).');
     const goal = this.session.getGoalModeState();
     if (goal?.enabled || goal?.goal?.status === 'paused') throw new Error('Exit goal mode first.');
     if (this.session.getVibeModeState()?.enabled) throw new Error('Exit vibe mode first.');
     if (this.session.getPreciseModeState()?.enabled) throw new Error('Exit precise mode first.');
     await this.#enter(workflow ?? this.#workflow);
    }
    this.#acceptProposals = true;
   } else if (this.state.enabled) {
    // The TUI's #exitPlanMode: abort while the queue drain is paused so a queued turn starts with the normal tools.
    if (this.session.isStreaming) {
     await this.session.withQueueDrainPaused(async () => {
      await this.session.abort({ reason: USER_INTERRUPT_LABEL });
      await this.#leave();
     });
    } else await this.#leave();
   }
   this.#publish();
   return this.state;
  }

  #installReviewGate() {
   this.#detachReviewGate?.();
   this.#detachReviewGate = this.session.agent.addBeforeModelCall(() => this.session.getPlanModeState()?.reviewPending ? { stop: true, reason: 'plan review pending' } : undefined);
  }

  /** The TUI's #enterPlanMode; `restored`: resume already restored the plan model (preserveRestoredModel). */
  async #enter(workflow, planFilePath = this.#defaultPlanPath(), { restored = false, previousModel } = {}) {
   // Plan mode ends with `propose`, which a --no-tools session does not register.
   if (this.session.restrictToolNames) throw new Error('Plan mode is unavailable in a --no-tools session.');
   const previousTools = this.session.getEnabledToolNames();
   // The plan is drafted with `write`: activate it only as the built-in; an extension `write` would break plan mode's
   // read-only guard, so it is dropped.
   const builtInWrite = this.session.hasBuiltInTool('write');
   if (!builtInWrite && previousTools.includes('write'))
    this.session.emitNotice('warning', 'Plan mode: the `write` tool is provided by an extension and stays disabled while planning.', 'plan-mode');
   const planTools = [...new Set([...previousTools.filter(name => name !== 'write'), ...(builtInWrite ? ['write'] : [])])];
   this.#previousTools = {
    enabled: previousTools.filter(name => !d.isMCPToolName(name)),
    mounted: this.session.getMountedToolCommandNames().filter(name => !d.isMCPToolName(name)),
    registered: this.session.getAllToolNames(),
   };
   this.#previousModel = previousModel;
   this.#workflow = workflow;
   const previousState = this.session.getPlanModeState();
   // Plan mode state lands before the tool partition (it decides how `propose` is presented).
   this.session.setPlanModeState({ enabled: true, planFilePath, workflow, reentry: this.#entered });
   this.#acceptProposals = true;
   try {
    await this.session.setActiveToolsByName(planTools);
   } catch (error) {
    this.session.setPlanModeState(previousState);
    this.#previousTools = undefined; this.#previousModel = undefined;
    throw error;
   }
   this.session.setPlanProposalHandler(title => this.#prepareProposal(title));
   this.#installReviewGate();
   if (this.session.isStreaming) await this.session.sendPlanModeContext({ deliverAs: 'steer' });
   this.#entered = true;
   // A new planning round: an earlier approval is no longer the reference.
   this.#approvedPath = undefined;
   if (restored) this.#planRoleValue = this.session.settings.getModelRole('plan');
   else await this.refreshPlanModelRole(true);
   this.#persist();
  }

  async #prepareProposal(title) {
   const generation = this.#generation;
   const result = await this.session.preparePlanForReview(title);
   if (generation === this.#generation && this.#acceptProposals && this.state.enabled && result.details) {
    this.#acceptProposals = false;
    this.session.setPlanModeState({ ...this.session.getPlanModeState(), reviewPending: true });
    this.#publish();
    // The TUI's silent approval abort: an internal transition, not operator cancellation.
    this.session.markPlanInternalAbortPending();
    // Stop the core loop immediately; asynchronous tool-result subscribers are too late.
    this.session.agent.abort();
    this.#reviewWork = this.#reviewWork.then(() => this.#captureReview(result.details, generation)).catch(error => this.#report(error));
   }
   return result;
  }

  /**
   * Entry (`force`) captures the pre-plan model when the plan role moves it (the TUI's #applyPlanModeModel); a role
   * edit while planning moves the planning model onto the new role, never the pre-plan snapshot
   * (#reapplyPlanModeModelOnRoleChange).
   */
  async refreshPlanModelRole(force = false) {
   if (!this.state.enabled || this.busy) return;
   const value = this.session.settings.getModelRole('plan');
   if (!force && value === this.#planRoleValue) return;
   this.#planRoleValue = value;
   const current = this.session.model, resolved = this.session.resolveRoleModelWithThinking('plan');
   if (!resolved.model) { this.#pendingModel = undefined; return; }
   if (force) this.#previousModel = { ...(current ? { model: current, identity: d.formatModelStringWithRouting(current) } : {}), thinkingLevel: this.session.configuredThinkingLevel() };
   const t = d.resolvePlanModelTransition(current, resolved, this.session.isStreaming);
   this.#pendingModel = undefined;
   if (t.kind === 'thinking') this.session.setThinkingLevel(t.thinkingLevel);
   else if (t.kind === 'apply') {
    const next = { model: t.model, thinkingLevel: t.thinkingLevel };
    if (t.deferred) this.#pendingModel = next;
    else {
     try { await this.#applyModel(next); }
     catch (error) { this.session.emitNotice('warning', `Failed to switch to plan model for plan mode: ${error instanceof Error ? error.message : String(error)}`, 'plan-mode'); }
    }
   }
  }

  /** The TUI's #restorePlanPreviousModel (a selection whose model is not available is skipped). */
  async #applyModel(s) {
   if (!s?.model) return;
   if (routedModelsAreEqual(this.session.model, s.model)) this.session.setThinkingLevel(s.thinkingLevel);
   else await this.session.setModelTemporary(s.model, s.thinkingLevel);
  }

  /** The TUI's #tearDownPlanMode: restores the pre-plan tools (and model, unless `restoreModel` is false). */
  async #leave(persist = true, restoreModel = true) {
   const state = this.session.getPlanModeState();
   const tools = this.session.getEnabledToolNames(), mounted = this.session.getMountedToolCommandNames();
   const model = snapshot(this.session);
   this.session.setPlanModeState(undefined);
   try {
    if (this.#previousTools) await this.#restoreTools(this.#previousTools);
    if (restoreModel) await this.#applyModel(this.#previousModel);
    // A queued plan-role switch must not land after leaving plan mode.
    this.#pendingModel = undefined;
   } catch (error) {
    this.session.setPlanModeState(state);
    if (model && (!routedModelsAreEqual(this.session.model, model.model) || this.session.configuredThinkingLevel() !== model.thinkingLevel)) {
     try { await this.#applyModel(model); }
     catch (rollbackError) { logger.warn('Failed to restore plan model after plan exit failure', { error: String(rollbackError) }); }
    }
    if (!Bun.deepEquals(this.session.getEnabledToolNames(), tools) || !Bun.deepEquals(this.session.getMountedToolCommandNames(), mounted)) {
     try { await this.session.setActiveToolPresentation(tools, mounted); }
     catch (rollbackError) { logger.warn('Failed to restore plan tools after plan exit failure', { error: String(rollbackError) }); }
    }
    throw error;
   }
   this.session.setPlanProposalHandler(null);
   this.#detachReviewGate?.();
   this.#detachReviewGate = undefined;
   this.#entered = false;
   this.#previousTools = undefined;
   this.#previousModel = undefined;
   if (persist) this.#persist();
  }

  /** Explicit session transitions restore the source before native session loading. */
  async beforeSessionChange() {
   this.#cancel(false);
   await this.session.abort({ reason: USER_INTERRUPT_LABEL });
   await this.settle();
   this.#suspendedModel = this.state.enabled ? snapshot(this.session) : undefined;
   if (this.state.enabled) await this.#leave(false);
  }

  async beforePrompt() {
   if (this.busy) throw new Error('Plan approval is being prepared; abort it before submitting another turn');
   this.#cancel(false);
   await this.#reviewWork;
   const state = this.session.getPlanModeState();
   if (state?.reviewPending) {
    this.session.setPlanModeState({ ...state, reviewPending: false });
    this.#persist();
    this.#publish();
   }
   this.#acceptProposals = state?.enabled === true;
  }

  observe(event) {
   if (event.type === 'agent_end' && !this.session.isStreaming && this.#pendingModel) {
    const next = this.#pendingModel;
    this.#pendingModel = undefined;
    this.#reviewWork = this.#reviewWork.then(() => (this.state.enabled ? this.#applyModel(next) : undefined)).catch(error => this.#report(error));
   }
  }

  /** `interrupt` ends the running turn first; without it, a turn that started meanwhile keeps the review closed. */
  async #captureReview(details, generation, interrupt = true) {
   const current = () => generation === this.#generation && this.#sessionId === this.session.sessionId && this.state.enabled;
   if (!current()) return;
   if (interrupt) {
    this.#acceptProposals = false;
    const pendingState = this.session.getPlanModeState();
    if (!pendingState.reviewPending) {
     this.session.setPlanModeState({ ...pendingState, reviewPending: true });
     this.#publish();
    }
    // The TUI's #abortPlanApprovalTurnSilently, with queued input held until the review is answered.
    this.session.markPlanInternalAbortPending();
    try { await this.session.withQueueDrainPaused(() => this.session.abort({ goalReason: 'internal' })); }
    finally { this.session.clearPlanInternalAbortPending(); }
    if (!current()) return;
   }
   const content = await this.#read(details.planFilePath);
   if (!content?.trim()) throw new Error(`Plan file not found at ${details.planFilePath}`);
   if (!current() || !interrupt && (this.session.isStreaming || this.session.isCompacting)) return;
   this.#acceptProposals = false;
   // The reviewed path drives the next planning turn (the TUI promotes it into plan-mode state the same way).
   this.session.setPlanModeState({ ...this.session.getPlanModeState(), reviewPending: true, planFilePath: details.planFilePath });
   this.#persist();
   this.#clearProposal();
   this.#proposal = { id: String(Snowflake.next()), title: details.title, planFilePath: details.planFilePath, content };
   this.output({ type: 'plan_review', proposal: this.#proposal });
   this.#publish();
   if (this.session.extensionRunner) this.#tellExtensions(this.#reviewRequest(this.#proposal));
  }

  /** `/plan-review` (the TUI's openPlanReview): the pending proposal, or a fresh one from the newest plan file. */
  async review(interrupt = true) {
   if (this.busy) throw new Error('Plan approval is being prepared');
   if (!this.state.enabled) throw new Error('Plan mode is not active.');
   await this.#reviewWork;
   const pending = this.#proposal;
   if (pending && (await this.#read(pending.planFilePath)) === pending.content && this.#proposal === pending) return pending;
   const generation = this.#generation, noPlan = 'No plan to review yet — write one to a local://<slug>-plan.md file first.';
   const [planFilePath] = await d.listPlanFiles(this.#fileOptions());
   if (!planFilePath) throw new Error(noPlan);
   const planContent = await this.#read(planFilePath);
   if (!planContent?.trim()) throw new Error(noPlan);
   const { title } = d.resolvePlanTitle({ planContent, planFilePath });
   await this.#captureReview({ planFilePath, title }, generation, interrupt);
   if (!this.#proposal) throw new Error('Plan review was cancelled');
   return this.#proposal;
  }

  /** Validates and reserves once; the caller acknowledges before running the returned task ("save" resolves to { savedPath }). */
  async acceptApproval(command) {
   if (typeof command.proposalId !== 'string' || !command.proposalId.trim()) throw new Error('proposalId must be a non-empty string');
   if (!['preserve', 'fresh', 'compact', 'refine', 'save'].includes(command.action)) throw new Error('Invalid plan approval action');
   if (command.feedback !== undefined && typeof command.feedback !== 'string') throw new Error('feedback must be a string');
   if (command.action === 'refine' && !command.feedback?.trim()) throw new Error('Refinement requires explicit feedback');
   if (command.action !== 'refine' && command.feedback !== undefined) throw new Error('feedback is only supported for refinement');
   if (command.executionModel !== undefined && (typeof command.executionModel !== 'string' || !command.executionModel.trim() || command.action === 'refine' || command.action === 'save'))
    throw new Error('executionModel requires a non-empty execution selector');
   if (command.savePath !== undefined && (typeof command.savePath !== 'string' || command.action !== 'save')) throw new Error('savePath is only supported for save');
   if (this.busy) throw stale('Plan approval is already in progress');
   await this.#reviewWork;
   const proposal = this.#proposal, generation = this.#generation;
   if (!this.state.enabled || !proposal || proposal.id !== command.proposalId) throw stale('Stale or missing plan proposal; review the plan again');
   if (this.#answered === proposal.id && command.by !== 'extension') throw stale('An extension has already answered this plan review');
   const content = await this.#read(proposal.planFilePath);
   if (generation !== this.#generation || this.#proposal !== proposal) throw stale('Plan approval was cancelled');
   if (content !== proposal.content) { this.#clearProposal(); throw stale('Plan artifact changed; review the plan again before approving'); }
   const selector = command.executionModel?.trim();
   const resolved = selector
    ? d.getKnownRoleIds(this.session.settings).includes(selector)
     ? this.session.resolveRoleModelWithThinking(selector)
     : d.resolveModelRoleValue(selector, this.session.getAvailableModels(), { settings: this.session.settings })
    : undefined;
   if (selector && (!resolved?.model || resolved.warning)) throw new Error(resolved?.warning ?? `Execution model not found: ${selector}`);
   const executionModel = resolved?.model ? { model: resolved.model, thinkingLevel: resolved.explicitThinkingLevel ? resolved.thinkingLevel : this.#previousModel?.thinkingLevel } : undefined;
   // Save writes to the chosen project path; the TUI suggests <TITLE>_PLAN.md in the working directory.
   let destination;
   if (command.action === 'save') {
    try { destination = d.resolveToCwd(command.savePath?.trim() || d.planSaveFileName(proposal.title), this.session.sessionManager.getCwd()); }
    catch (error) { throw new Error(`Invalid plan save path: ${error instanceof Error ? error.message : String(error)}`); }
   } else this.#clearProposal(ACTION_CHOICES[command.action], command.by);
   const reserved = Promise.withResolvers();
   this.#approvalWork = reserved.promise;
   return async () => {
    try { return command.action === 'save' ? await this.#saveApproval(proposal, destination) : await this.#executeApproval(command, proposal, generation, executionModel); }
    finally { this.#approvalWork = undefined; reserved.resolve(); }
   };
  }

  /** The TUI's #savePlan: export the plan to a project file without resolving the review; plan mode stays on. */
  async #saveApproval(proposal, destination) {
   try { await Bun.write(destination, proposal.content); }
   catch (error) { throw new Error(`Failed to save plan to ${destination}: ${error instanceof Error ? error.message : String(error)}`); }
   return { savedPath: destination };
  }

  async #executeApproval(command, proposal, generation, executionModel) {
   const current = () => generation === this.#generation;
   if (!current()) return;
   if (command.action === 'refine') {
    this.session.setPlanModeState({ ...this.session.getPlanModeState(), reviewPending: false });
    this.#persist();
    this.#publish();
    this.#acceptProposals = true;
    void this.session.prompt(command.feedback, { streamingBehavior: 'followUp' }).catch(error => this.#report(error));
    return;
   }
   // Native read-only guards stay installed through compaction/cancellation and artifact migration.
   let compactionFailed = false;
   // The TUI's handleCompactCommand: a transcript with fewer than two messages has nothing to compact.
   const compactable = this.session.sessionManager.getEntries().filter(entry => entry.type === 'message').length >= 2;
   if (command.action === 'compact' && compactable) {
    this.session.markPlanInternalAbortPending();
    try {
     // The TUI's #approvePlan: `internalGuidance` (not customInstructions, which extensions read as user focus), read by
     // the model the transition restores.
     const readerModel = executionModel?.model ?? this.#previousModel?.model ?? this.session.model;
     await this.session.compact(undefined, { suppressContinuation: true, internalGuidance: prompt.render(d.planModeCompactInstructionsPrompt, { planFilePath: proposal.planFilePath }), readerModel });
    } catch (error) {
     if (error instanceof CompactionCancelledError || !current()) {
      if (this.#stopped === generation) await this.#approvedWithoutExecution(proposal, executionModel);
      return;
     }
     compactionFailed = true;
     logger.warn('Plan approval compaction failed; retaining context', { error: String(error) });
    } finally { this.session.clearPlanInternalAbortPending(); }
   }
   if (!current()) return;
   if ((await this.#read(proposal.planFilePath)) !== proposal.content) throw new Error('Plan artifact changed; review it again');
   if (!current()) return;
   const previousTools = this.#previousTools, previousModel = this.#previousModel;
   const planningState = this.session.getPlanModeState();
   const planningModel = snapshot(this.session);
   const planningTools = { enabled: this.session.getEnabledToolNames(), mounted: this.session.getMountedToolCommandNames() };
   if (command.action === 'fresh') {
    const oldRoot = d.resolveLocalRoot(this.#fileOptions().localProtocolOptions);
    if (!(await this.session.newSession())) return;
    this.#sessionId = this.session.sessionId;
    this.session.setPlanModeState(planningState);
    this.#persist();
    await d.copyLocalArtifacts(oldRoot, d.resolveLocalRoot(this.#fileOptions().localProtocolOptions));
    await Bun.write(d.resolvePlanFilePath(proposal.planFilePath, this.#fileOptions()), proposal.content);
   }
   if (!current()) return;
   this.session.setPlanReferencePath(proposal.planFilePath); this.#approvedPath = proposal.planFilePath;
   await this.#autosave(proposal);
   if (!current()) return;
   if (!this.session.sessionName) await this.session.sessionManager.setSessionName(d.humanizePlanTitle(proposal.title), 'auto');
   if (!current()) return;
   await this.session.withQueueDrainPaused(async () => {
    let dispatched = false;
    try {
     if (!current()) return;
     if ((await this.#read(proposal.planFilePath)) !== proposal.content) throw new Error('Plan artifact changed; review it again');
     if (!current()) return;
     await this.#leave(true, !compactionFailed);
     if (!current()) return;
     // Execution tools, with `read` forced on so the durable local:// plan stays reachable.
     if (previousTools) await this.#restoreTools(previousTools, true);
     if (!current()) return;
     if (executionModel && !compactionFailed) await this.#applyModel(executionModel);
     if (!current()) return;
     if ((await this.#read(proposal.planFilePath)) !== proposal.content) throw new Error('Plan artifact changed; review it again');
     if (!current()) return;
     this.session.markPlanReferenceSent();
     this.#publish();
     const text = prompt.render(d.planModeApprovedPrompt, { planFilePath: proposal.planFilePath, planContent: proposal.content, contextPreserved: command.action !== 'fresh', tools: this.session.getEnabledToolNames() });
     void this.session.prompt(text, { synthetic: true, streamingBehavior: 'followUp' }).catch(error => this.#report(error));
     dispatched = true;
    } finally {
     if (!dispatched && !this.state.enabled) {
      // Cancellation/error before execution never leaves a silent grant of workspace writes.
      this.session.setPlanModeState(planningState);
      this.#previousTools = previousTools;
      this.#previousModel = previousModel;
      this.#entered = true;
      this.#approvedPath = undefined;
      this.session.setPlanProposalHandler(title => this.#prepareProposal(title));
      this.#installReviewGate();
      await this.session.setActiveToolPresentation(planningTools.enabled, planningTools.mounted);
      if (planningModel) await this.#applyModel(planningModel);
      this.#persist();
      this.#publish();
     }
    }
   });
  }

  /**
   * Stop while the approved plan's compaction ran, as the TUI's #approvePlan: the approval stands (plan mode ends, the
   * execution tools and model come back, the plan is autosaved) but execution is not dispatched; the plan reference
   * stays unsent, so the session attaches it to the next submitted turn.
   */
  async #approvedWithoutExecution(proposal, executionModel) {
   if (this.#sessionId !== this.session.sessionId || !this.state.enabled) return;
   const previousTools = this.#previousTools;
   this.session.setPlanReferencePath(proposal.planFilePath); this.#approvedPath = proposal.planFilePath;
   await this.#leave(true, true);
   if (previousTools) await this.#restoreTools(previousTools, true);
   if (executionModel) await this.#applyModel(executionModel);
   await this.#autosave(proposal);
   this.#publish();
   this.session.emitNotice('warning', 'Plan approved, but compaction was cancelled — execution not dispatched. Submit a turn to continue.', 'plan-mode');
  }

  async #autosave(proposal) {
   try { await d.autosaveApprovedPlan({ settings: this.session.settings, cwd: this.session.sessionManager.getCwd(), title: proposal.title, planContent: proposal.content }); }
   catch (error) { this.session.emitNotice('warning', `Failed to autosave plan: ${String(error)}`, 'plan-mode'); }
  }

  #report(error) { this.session.emitNotice('error', error instanceof Error ? error.message : String(error), 'plan-mode'); }
 };
}

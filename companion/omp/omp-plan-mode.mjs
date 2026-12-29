// Plan mode of an OMP session: turning it on and off, reviewing the plan and carrying it out.
import { plain, message } from '../core/util.mjs';

export class OmpPlanMode {
 #session;
 constructor(session) { this.#session = session; }

 idle() { if (this.#session.plan?.busy) throw new Error('Plan approval is being prepared'); }

 #need() { if (!this.#session.plan) throw new Error('This OMP build has no plan-mode host.'); return this.#session.plan; }
 // OMP's TUI asks before leaving plan mode with a draft plan (handlePlanModeCommand); No keeps planning.
 async confirmExit() {
  const plan = this.#session.plan;
  if (!plan.state.enabled || !(await plan.hasDraft?.())) return true;
  return this.#session.ui.confirm('Exit plan mode?', 'This exits plan mode without approving a plan.');
 }
 // No time limit: leaving plan mode with a draft waits for the user's answer.
 set(enabled, workflow) {
  return this.#session.serial('set_plan_mode', 0, async () => {
   const plan = this.#need();
   if (!enabled && !(await this.confirmExit())) return plain({ planMode: plan.state });
   return plain({ planMode: await plan.setMode(enabled, workflow) });
  });
 }
 review() { return this.#session.serial('review_plan', 30000, async () => plain({ proposal: await this.#need().review() })); }
 /** Errors keep OMP's code (stale_proposal). The approved plan then runs in the background. */
 approve(request) {
  return this.#session.serial('approve_plan', 30000, async () => {
   const run = await this.#need().acceptApproval({ type: 'approve_plan', ...request });
   if (request.action === 'save') {
    // "Save and quit": the plan is saved (OMP 19's TUI save keeps planning), then a fresh session starts, which leaves
    // plan mode (handleClearCommand).
    const { savedPath } = await run();
    const changed = await this.#session.changeNow(this.#session.accept('new_session', {}));
    const sessionChanged = changed?.cancelled !== true;
    return { proposalId: request.proposalId, action: request.action, savedPath, sessionChanged, note: sessionChanged ? `Saved plan to ${savedPath}.` : `Saved plan to ${savedPath}, but could not start a new session.` };
   }
   this.#run(run);
   return { proposalId: request.proposalId, action: request.action };
  });
 }
 #notice(level, text) { this.#session.emit({ type: 'notice', level, source: 'plan-mode', message: text }); }
 #run(run) { this.#session.track(new Promise(resolve => setImmediate(resolve)).then(run).catch(e => this.#notice('error', message(e)))); }
 /** An extension's answer to the open plan review. Its "Save" keeps the review open, unlike the dashboard's save and quit. */
 #answer(request) {
  return this.#session.serial('approve_plan', 0, async () => {
   const run = await this.#need().acceptApproval(request);
   if (request.action === 'save') this.#notice('info', `Saved plan to ${(await run()).savedPath}.`);
   else this.#run(run);
  }).catch(e => { this.#session.plan?.reopen?.(request.proposalId); if (this.#session.alive) this.#notice('error', message(e)); });
 }
 /** ctx.resolvePlanReview, getPendingPlanReview and openPlanReview; #plan exists only once the extensions have started,
  * and an SDK's own complete plan host may lack these calls. */
 reviewActions() {
  return {
   resolvePlanReview: (reviewId, choice, input) => {
    const request = this.#session.plan?.answer?.(reviewId, choice, input);
    if (request) this.#session.track(this.#answer(request));
    return !!request;
   },
   getPendingPlanReview: () => this.#session.plan?.pendingReview?.(),
   openPlanReview: async () => !!await this.#session.plan?.openReview?.(),
  };
 }
}

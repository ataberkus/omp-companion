// Reviewing a plan before OMP carries it out.
import { closeModal, md, modal } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { splitSel } from '../models/catalog.js';
import { modelLabel } from '../models/labels.js';
import { openPicker } from '../models/picker.js';
import { current } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

export async function togglePlan(id) {
  const s = S.store?.sessions.find(x => x.id === id);
  if (!s || s._planSupported === false || s.planMode?.available === false) return toast('Plan mode requires updated OMP RPC support.', 'err');
  if (S.planBusy.has(id)) return;
  S.planBusy.add(id); update();
  try { await api(`/sessions/${id}/command?lean=1`, { type: 'plan_mode', enabled: !s.planMode?.enabled }); await refresh(); }
  catch (e) { toast(e.message, 'err'); }
  finally { S.planBusy.delete(id); update(); }
}
export async function openPlanReview(id) {
  if (S.planBusy.has(id)) return;
  const s = S.store?.sessions.find(x => x.id === id);
  if (!s?.planMode?.available) return toast('Plan review requires updated OMP RPC support.', 'err');
  S.planBusy.add(id); update();
  try {
    let proposal = s._planReview;
    if (!proposal || S.planSubmitted.has(id + ':' + proposal.id)) proposal = (await api(`/sessions/${id}/command`, { type: 'plan_review' })).proposal;
    if (!proposal) throw new Error('No plan is ready for review yet.');
    const owner = S.store?.sessions.find(x => x.id === id);
    if (owner) owner._planReview = proposal;
    if (current().kind !== 'session' || current().id !== id) return;
    const key = id + ':' + proposal.id;
    if (S.planSubmitted.has(key)) throw new Error('This proposal has already been submitted. Wait for the next plan.');
    const returnFocus = document.activeElement;
    modal(proposal.title || 'Review native plan', `<div class="plan-review-intro"><p>Read the plan before choosing how to continue. Closing this review does not approve or implement it.</p><p class="muted plan-review-path">${esc(proposal.planFilePath || '')}</p></div><article class="md plan-review-content" tabindex="0" aria-label="Proposed plan">${md(proposal.content || '')}</article><form data-plan-approval><fieldset><legend>Execution context</legend><label class="plan-context"><input type="radio" name="action" value="preserve" required><span><strong>Keep context</strong><small>Implement with the current conversation intact.</small></span></label><label class="plan-context"><input type="radio" name="action" value="fresh"><span><strong>Fresh context</strong><small>Start implementation in a fresh context with the plan.</small></span></label><label class="plan-context"><input type="radio" name="action" value="compact"><span><strong>Compact context</strong><small>Summarize the conversation before implementation.</small></span></label><label class="plan-context"><input type="radio" name="action" value="refine"><span><strong>Request refinement</strong><small>Stay in read-only planning and revise the plan using your feedback.</small></span></label><label class="plan-context"><input type="radio" name="action" value="save"><span><strong>Save and quit</strong><small>Save the plan to a project file without implementing it, leave plan mode and start a fresh session.</small></span></label></fieldset><label class="plan-feedback">Feedback <span class="muted">(required for refinement)</span><textarea name="feedback" rows="3" maxlength="20000" placeholder="What should change or guide implementation?"${spell()}></textarea></label><label class="plan-feedback">Save to <span class="muted">(Save and quit; path in the project folder)</span><input name="savePath" maxlength="1000" placeholder="Default: TITLE_PLAN.md"></label><div class="plan-model"><span>Execution model</span><button class="model-chip" type="button" data-plan-model>OMP default ▾</button></div><p class="plan-review-error" role="alert" hidden></p><div class="question-actions"><button class="btn" type="button" data-modal-close>Review later</button><button class="btn primary" type="submit">Confirm selected action</button></div></form>`);
    if ($('#modal')?._planOwner) return; // modal() refused: another plan review is still submitting
    const dialog = $('#modal'), form = dialog.querySelector('[data-plan-approval]');
    dialog.classList.add('plan-review-modal');
    dialog._planOwner = id; dialog._returnFocus = returnFocus;
    dialog.querySelector('.modal-body').scrollTop = 0;
    dialog.querySelector('.plan-review-content').focus({ preventScroll: true });
    let executionModel = '';
    dialog.querySelector('[data-plan-model]').onclick = () => openPicker({ model: splitSel(executionModel).sel, thinking: splitSel(executionModel).thinking, allowDefault: true, apply: (sel, th) => {
      if (!dialog.isConnected) return;
      executionModel = sel ? sel + (th ? ':' + th : '') : '';
      dialog.querySelector('[data-plan-model]').textContent = (sel ? modelLabel(sel, th) : 'OMP default') + ' ▾';
      dialog.querySelector('[data-plan-model]').focus();
    } });
    form.onsubmit = async e => {
      e.preventDefault();
      if (S.planBusy.has(id) || S.planSubmitted.has(key)) return;
      const action = form.elements.action.value, feedback = form.elements.feedback.value.trim();
      const error = form.querySelector('[role="alert"]');
      if (!action || action === 'refine' && !feedback) { error.hidden = false; error.textContent = !action ? 'Choose an execution context or request refinement.' : 'Add feedback describing the refinement.'; return; }
      if (action !== 'refine' && feedback) { error.hidden = false; error.textContent = 'Feedback is for Request refinement. Clear it to approve implementation.'; return; }
      const live = S.store?.sessions.find(x => x.id === id)?._planReview;
      if (!live || live.id !== proposal.id || live.content !== proposal.content) { error.hidden = false; error.textContent = 'This proposal is no longer current. Close this review and reopen the latest plan.'; return; }
      S.planBusy.add(id); error.hidden = true;
      dialog.querySelectorAll('button,input,textarea').forEach(x => x.disabled = true); update();
      try {
        const savePath = action === 'save' ? form.elements.savePath.value.trim() : '';
        await api(`/sessions/${id}/command?lean=1`, { type: 'plan_approve', proposalId: proposal.id, action, ...(feedback ? { feedback } : {}), ...(executionModel && action !== 'refine' && action !== 'save' ? { executionModel } : {}), ...(savePath ? { savePath } : {}) });
        S.planSubmitted.add(key);
        S.planBusy.delete(id);
        if ($('#modal') === dialog) closeModal();
        await refresh();
      } catch (err) { error.hidden = false; error.textContent = err.message; }
      finally { S.planBusy.delete(id); dialog.querySelectorAll('button,input,textarea').forEach(x => x.disabled = false); update(); }
    };
  } catch (e) { toast(e.message, 'err'); }
  finally { S.planBusy.delete(id); update(); }
}

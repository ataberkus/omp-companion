// A session's plan: phases, counts, editing tasks.
import { refresh } from '../app/sync.js';
import { phone } from '../core/device.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { sessionApi } from '../sessions/actions.js';
import { current } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

export function countTasks(s) {
  let total = 0, done = 0;
  for (const ph of s?.todos || []) for (const t of ph.tasks || []) { total++; if (t.status === 'completed') done++; }
  return { total, done };
}
export function planPhases(s, editable) {
  const icon = st => st === 'completed' ? '✓' : st === 'in_progress' ? '◉' : st === 'blocked' ? '⊘' : st === 'abandoned' ? '✕' : '○';
  const label = st => ({ pending: 'Pending', in_progress: 'In progress', completed: 'Done', blocked: 'Blocked', abandoned: 'Dropped' })[st] || st;
  return (s?.todos || []).map((ph, p) => `<div class="phase"><b>${esc(ph.name || 'Tasks')}</b>${(ph.tasks || []).map((t, i) => `<div class="task ${esc(t.status)}">${editable ? `<button type="button" class="todo-mark" data-todo="${p}:${i}" title="${esc(label(t.status))}. Click to change" aria-label="${esc(label(t.status))}: ${esc(t.content)}. Change status">${icon(t.status)}</button>` : `<i>${icon(t.status)}</i>`}<span${t.blocker ? ` title="${esc('Blocked: ' + t.blocker)}"` : ''}>${esc(t.content)}</span></div>`).join('')}</div>`).join('');
}
export function renderChatPlan(s) {
  const el = $('#chatPlan');
  const { total, done } = countTasks(s);
  const mode = s?.planMode, supported = mode?.available === true;
  const showPlan = s && (supported || s._planSupported === true && mode?.available !== false);
  el.hidden = !total && (phone() || !showPlan);
  if (el.hidden) return;
  const active = (s?.todos || []).flatMap(ph => ph.tasks || []).filter(t => t.status === 'in_progress');
  const busy = S.planBusy.has(s?.id) || ['running', 'queued'].includes(s?.status) || s?._task || s?._bash;
  const proposal = s?._planReview, pending = proposal && !S.planSubmitted.has(s.id + ':' + proposal.id);
  const task = active.map(t => t.content).join(' · ');
  const modeLabel = supported ? pending ? 'Awaiting approval · read-only' : mode.enabled ? 'On · read-only planning' : mode.paused ? 'Paused' : 'Off' : s?._planSupported === false ? 'Requires updated OMP RPC support' : mode?.available === false ? 'Disabled in OMP settings (plan.enabled)' : 'Enable read-only planning before your first prompt';
  const controls = !phone() && showPlan ? `<div class="native-plan">
      ${s._planSupported !== false && mode?.available !== false ? `<button class="btn sm ghost" data-plan-toggle="${esc(s.id)}" aria-pressed="${!!mode?.enabled}" title="${esc(modeLabel + (mode?.workflow ? ' · ' + mode.workflow : ''))} (Alt+Shift+P)" ${busy ? 'disabled' : ''}>Plan mode: ${mode?.enabled ? 'On' : mode?.paused ? 'Paused' : 'Off'}</button>` : ''}
      ${supported && mode.enabled && !pending ? `<button class="btn sm ghost" data-plan-review="${esc(s.id)}" ${busy ? 'disabled' : ''}>Reopen review</button>` : ''}
    </div>` : '';
  setIfChanged(el, controls + (total ? `<button class="chat-plan-link" type="button" data-act="openPlan" aria-label="Task plan: ${done} of ${total} done" title="${esc(task || 'Open task plan')}"><strong>Tasks <span>${done}/${total}</span></strong>${task ? `<span class="chat-plan-current">${esc(task)}</span>` : ''}</button>` : ''));
}
// Todo edits go straight to OMP (set_todos); clicking a task's marker advances its status.
export const NEXT_STATUS = { pending: 'in_progress', in_progress: 'completed', completed: 'pending', blocked: 'pending', abandoned: 'pending' };
export async function editTodos(fn) {
  const s = S.store?.sessions.find(x => x.id === current().id);
  if (!s) return;
  const phases = JSON.parse(JSON.stringify(s.todos || []));
  fn(phases);
  s.todos = phases; update();
  S.sx = null; // the summary just edited no longer matches any rev: the next poll fetches the whole list
  try { await sessionApi({ type: 'todos', phases }); await refresh(); }
  catch (e) { toast(e.message, 'err'); await refresh(); }
}

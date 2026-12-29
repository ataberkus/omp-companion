import { esc } from '../core/format.js';

const money = n => '$' + n.toFixed(2);
const when = t => t ? new Date(t).toLocaleString() : 'Webhook only';

export function createAutomationsUI({ S, api, modal, askConfirmation, toast, current, refresh }) {
  let previous = '';
  const button = () => S.role === 'read' ? '' : '<button class="btn sm" data-act="automations">Tasks &amp; budgets…</button>';
  function warn() {
    const b = S.store?.budget;
    const level = !b?.warning ? '' : b.unavailable ? 'unavailable' : b.blocked ? 'blocked' : 'warning';
    if (level && previous !== level) toast(b.unavailable ? 'Spend unavailable. Automatic work is paused.' :
      b.blocked ? 'Spending limit reached. Automatic work is paused.' : 'You have used 80% of a spending limit.', 'err',
      S.role === 'read' ? undefined : { label: 'View budget', run: open });
    previous = level;
  }
  function card(t, s) {
    const act = (action, label) => `<button class="btn sm" data-job="${action}">${label}</button>`;
    const key = t.hasKey ? act('rotate','Replace key') + act('revoke','Revoke key') : act('rotate','Create webhook key');
    return `<details class="turn" data-task="${esc(t.id)}"><summary>${esc(t.name)} · ${esc(t.engine)}${t.enabled ? '' : ' · Paused'}</summary>
      <p>${esc(s?.title)} · ${t.minutes ? 'Every ' + t.minutes + ' min · ' : ''}${esc(when(t.due))}</p>
      <p>${esc(t.prompt)}</p>
      ${t.result ? `<p>${esc(t.result)} · ${t.last ? esc(when(t.last)) : 'Not sent yet'}</p>` : ''}
      <div class="question-actions">${t.enabled ? act('pause','Pause')+act('run','Run now') : act('enable','Enable')}
      ${key}${act('delete','Delete task')}</div>
      <div data-secret></div></details>`;
  }
  async function open() {
    try {
      const [{ tasks }, b] = await Promise.all([api('/automations'), api('/budget')]);
      const sessions = S.store.sessions.filter(s => !s.hidden && !s.deleted && !s.worktreeRemoved && !s.draft);
      const field = (label,name,period) => `<label>${label} · ${money(period.spent)} spent
        <input type="number" name="${name}" value="${period.limit}" min="0" step="any" required></label>`;
      const dialog = modal('Tasks & budgets', `<form class="automation-form" data-budget>
        <h4>Spending limits in USD</h4>
        ${b.unavailable ? '<strong>Spend unavailable. Check the local ledger.</strong>' : b.blocked ? '<strong>Limit reached. Automatic work is paused.</strong>' : b.warning ? '<strong>80% of a spending limit reached.</strong>' : ''}
        ${field('Daily','daily',b.day)}${field('Monthly','monthly',b.month)}
        <small>Zero disables a limit. ${b.unknown.length ? 'Cost may be unavailable for ' + esc(b.unknown.join(', ')) + '.' : ''}</small>
        <button type="submit" class="btn">Save limits</button>
      </form>
      <h4>Scheduled tasks (${tasks.length})</h4>
      ${tasks.map(t => card(t, sessions.find(s => s.id === t.session))).join('')}
      ${sessions.length ? `<form class="automation-form" data-create>
        <h4>New task</h4>
        <label>Session<select name="sessionId" required>${sessions.map(s=>`<option value="${esc(s.id)}" ${current().id === s.id ? 'selected' : ''}>${esc(s.title)} · ${esc(s.engine || 'omp')}</option>`).join('')}</select></label>
        <label>Task name<input name="name" maxlength="120" required></label>
        <label>Saved prompt<textarea name="prompt" rows="3" required></textarea></label>
        <label>Repeat every (minutes)<input name="minutes" type="number" value="1440" min="0" max="525600" required></label>
        <label>First run (optional)<input name="first" type="datetime-local"></label>
        <small>Use 0 for webhook only. Missed runs are sent once when the companion returns. Only the saved prompt will run.</small>
        <button type="submit" class="btn primary">Create task</button>
      </form>` : '<p>Open a session to create a task.</p>'}`);
      if (!dialog) return;
      const reload = async () => { await refresh(); if (dialog.isConnected) await open(); };
      dialog.addEventListener('submit', async e => {
        e.preventDefault();
        const f = e.target, v = Object.fromEntries(new FormData(f)), submit = f.querySelector('[type=submit]');
        if (submit.disabled) return;
        submit.disabled = true;
        try {
          if (f.hasAttribute('data-budget')) await api('/budget',{daily:Number(v.daily),monthly:Number(v.monthly)});
          else await api('/automations',{ ...v, action:'create', minutes:Number(v.minutes), first:v.first ? +new Date(v.first) : null });
          await reload();
        } catch (err) { toast(err.message,'err'); }
        finally { submit.disabled = false; }
      });
      dialog.addEventListener('click', async e => {
        const btn = e.target.closest('[data-job]');
        if (!btn || btn.disabled) return;
        const box = btn.closest('[data-task]'), id = box.dataset.task, action = btn.dataset.job;
        if (['rotate','delete','revoke'].includes(action) && !await askConfirmation('Any existing webhook key for this task will stop working.',btn.textContent)) return;
        btn.disabled = true;
        try {
          const result = await api('/automations',{id,action});
          if (!result.key) return await reload();
          const area = box.querySelector('[data-secret]');
          area.innerHTML = `<p>Copy this key now. It is shown once. Send it only over HTTPS or loopback.</p>
            <code>POST ${esc(location.origin)}/api/hooks/${esc(id)}</code>
            <textarea rows="3" readonly aria-label="Webhook authorization header">Authorization: Bearer ${esc(result.key)}</textarea>
            <button type="button" class="btn" data-hide>Hide key</button>`;
          area.querySelector('[data-hide]').onclick = reload;
        } catch (err) { toast(err.message,'err'); }
        finally { btn.disabled = false; }
      });
    } catch (e) { toast(e.message,'err'); }
  }
  return { warn, open, button };
}

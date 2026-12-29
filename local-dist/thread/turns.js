import { esc } from '../core/format.js';

export async function turnHistory(id, { api, modal, askConfirmation, toast, refresh }) {
  const button = (undo, i, n = '') => `<button class="btn sm" type="button" data-turn="${i}" data-item="${n}" data-op="${undo ? 'undo' : 'redo'}">${undo ? 'Undo' : 'Redo'}${n === '' ? ' all' : ''}</button>`;
  function section(t, i) {
    const files = t.files.map((f, n) => `<div class="turn-file"><span>${esc(f.path)}${f.conflict ? ' <strong>Changed since this turn</strong>' : ''}</span>${button(!f.undone, i, n)}</div>`).join('');
    return `<details class="turn" ${i ? '' : 'open'}>
      <summary>${esc(new Date(t.at).toLocaleString())} · ${t.files.length} file${t.files.length === 1 ? '' : 's'}</summary>
      ${t.warning ? `<p class="err">${esc(t.warning)}</p>` : ''}
      ${files}
      ${t.excluded.length ? `<details><summary>Ignored or skipped (${t.excluded.length})</summary>${t.excluded.map(esc).join('<br>')}</details>` : ''}
      ${t.files.length > 1 ? '<div class="question-actions">' + (t.files.some(f => !f.undone) ? button(true, i) : '') + (t.files.some(f => f.undone) ? button(false, i) : '') + '</div>' : ''}
    </details>`;
  }
  try {
    const { turns } = await api('/turns?id=' + encodeURIComponent(id));
    const dialog = modal('Undo file changes', turns.length
      ? '<p>Undo or redo one file or a whole turn. Changes made by shell commands are included. The Git index stays untouched.</p>' + turns.map(section).join('')
      : '<p>No completed turns have snapshots yet.</p>');
    let saving = false;
    dialog?.addEventListener('click', async e => {
      const b = e.target.closest('[data-turn]');
      if (!b || saving) return;
      const { turn, item, op } = b.dataset, t = turns[turn], f = t.files[item];
      const body = { id, turn: t.id, action: op, ...(f ? { paths:[f.path] } : {}) };
      if (!await askConfirmation(`${op === 'undo' ? 'Undo' : 'Redo'} changes to ${f ? f.path : 'all applicable files in this turn'}?`)) return;
      saving = true;
      try {
        let r = await api('/turns', body);
        while (!r.ok && r.conflicts?.length && r.confirmation) {
          if (!await askConfirmation('These files may contain other changes. Replace them with the saved versions?\n\n' + r.conflicts.join('\n'), 'Replace files')) return;
          r = await api('/turns', { ...body, force:true, confirmation:r.confirmation });
        }
        if (!r.ok) throw new Error('The selection changed. Check turn history again.');
        toast(op === 'undo' ? 'Undid file changes' : 'Redid file changes');
        await refresh();
        if (dialog.isConnected) await turnHistory(id, { api, modal, askConfirmation, toast, refresh });
      } catch (err) { toast(err.message, 'err'); }
      finally { saving = false; }
    });
  } catch (err) { toast(err.message, 'err'); }
}

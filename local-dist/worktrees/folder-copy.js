// Finishing a folder copy: apply its changes, refresh it, delete it.
import { askConfirmation, closeModal } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { api } from '../core/api.js';
import { $, base, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { toast } from '../ui/toast.js';
import { worktreeAct } from './finish.js';

// A folder copy (isolation 'copy') has no branch in the project folder: worktree_status lists the files that differ
// from what was copied, each create/modify/delete, and a conflict when the folder changed that file too since. The
// dialog keeps the reader's choices on its box (_sel): unticked files, and conflicts set to write the copy's version.
const COPY_LIST = 500;
const copyCounts = st => { const c = st.counts || {}, mod = c.modify || 0; return [mod + ' changed', (c.create || 0) + ' new', (c.delete || 0) + ' deleted', c.conflict ? `${c.conflict} ${c.conflict === 1 ? 'conflict' : 'conflicts'}` : ''].filter(Boolean).join(', '); };
const copyOps = { create: ['new', '+'], modify: ['changed', '~'], delete: ['deleted', '−'] };
export function copyBody(s, st, sel = { off: new Set(), write: new Set() }) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`, ch = st.changed || [], shown = ch.slice(0, COPY_LIST);
  const picked = ch.filter(c => !sel.off.has(c.path)), held = picked.filter(c => c.conflict && !sel.write.has(c.path)).length, go = picked.length - held;
  const busy = s.status === 'running' || s.status === 'queued', off = (ok, why) => ok ? '' : ` disabled title="${esc(why)}"`;
  const row = (c, i) => { const [word, mark] = copyOps[c.op] || [c.op, '·'], id = 'copyf' + i; return `<li class="copy-file${c.conflict ? ' conflict' : ''}">
        <label class="copy-pick" for="${id}"><input type="checkbox" id="${id}" data-copypath="${esc(c.path)}"${sel.off.has(c.path) ? '' : ' checked'}>
          <span class="copy-op op-${esc(c.op)}" aria-hidden="true">${mark}</span><span class="copy-path" title="${esc(c.path)}">${esc(c.path)}</span>
          <span class="sr-only">, ${word}${c.conflict ? ', also changed in the folder' : ''}</span></label>
        ${c.conflict ? `<select class="copy-way" data-copyway="${esc(c.path)}" aria-label="${esc('Conflict in ' + c.path)}"><option value="keep"${sel.write.has(c.path) ? '' : ' selected'}>Keep the folder’s</option><option value="write"${sel.write.has(c.path) ? ' selected' : ''}>Write the copy’s</option></select>` : `<span class="copy-word">${word}</span>`}</li>`; };
  return `<div class="copy-finish" data-wtsession="${esc(s.id)}" data-copy="1">
      <div class="copy-scroll">
        <dl class="wt-facts"><dt>Copy</dt><dd><code>${esc(st.cwd)}</code></dd><dt>Applies to</dt><dd><code>${esc(st.root)}</code></dd>
          <dt>Changes</dt><dd>${st.problem ? 'unknown' : ch.length ? esc(copyCounts(st)) : 'none: the copy matches the folder'}</dd>
          ${st.rootChanged ? `<dt>Folder</dt><dd>${n(st.rootChanged, 'file', 'files')} changed there since the copy; Refresh brings them in</dd>` : ''}</dl>
        ${st.problem ? `<p class="err">${esc(st.problem)}</p>` : ''}
        ${ch.length ? `<p class="muted copy-help">Ticked files are written to the folder; a deleted one is removed from it. A conflict is a file the folder changed too: choose which version it keeps. The folder’s files are backed up first, so the apply can be undone.</p>
        <ul class="copy-files" role="list" aria-label="Files to apply">${shown.map(row).join('')}</ul>
        ${ch.length > shown.length ? `<p class="muted">…and ${n(ch.length - shown.length, 'more file', 'more files')}, applied with the rest.</p>` : ''}` : ''}
      </div>
      <div class="copy-bar wt-acts">
        <span class="copy-sum" aria-live="polite">${ch.length ? `${n(go, 'file', 'files')} to apply${held ? `, ${n(held, 'conflict', 'conflicts')} kept as in the folder` : ''}` : ''}</span>
        <button class="btn sm primary" data-wtact="apply"${off(go && !busy && !st.problem, busy ? 'Wait for the session to finish' : 'Nothing ticked to apply')}>Apply ${go || ''}</button>
        <button class="btn sm" data-wtact="apply-delete"${off(!busy && !st.problem, busy ? 'Wait for the session to finish' : st.problem || '')}>${go ? 'Apply and delete copy' : 'Delete copy'}</button>
        <button class="btn sm" data-wtact="refresh"${off(!busy && !st.problem, busy ? 'Wait for the session to finish' : st.problem || '')} title="Bring the folder’s newer files into the copy; files you changed in the copy stay as they are">Refresh from folder</button>
        ${st.undo ? `<button class="btn sm" data-wtact="undo-apply"${off(!busy, 'Wait for the session to finish')}>Undo last apply</button>` : ''}
        <button class="btn sm ghost" data-wtact="reveal"${off(st.exists, 'The copy no longer exists')}>Open copy folder</button>
        <button class="btn sm danger" data-wtact="delete">Delete copy</button>
        <button class="btn sm ghost" data-modal-close>Cancel</button>
      </div></div>`;
}
// What deleting a folder copy loses: its changes not applied to the folder yet.
export const copyDeleteText = st => {
  const ch = st.changed || [], list = ch.slice(0, 8).map(c => '  ' + (copyOps[c.op]?.[1] || '·') + ' ' + c.path + (c.conflict ? ' (also changed in the folder)' : '')).join('\n');
  return `Delete the folder copy ${st.cwd || ''}?${ch.length ? `\n\n${copyCounts(st)} in the copy are not in ${st.root || 'the folder'} and will be lost:\n${list}${ch.length > 8 ? `\n  …and ${ch.length - 8} more` : ''}\n\nApply them first to keep them.` : ''}${st.problem ? `\n\n${st.problem}` : ''}\n\nThe project folder is not touched. The session leaves the panel; its transcript stays in history.`;
};
function renderCopyBody(box, s, st, sel) {
  const body = box.closest('.modal-body'); if (!body) return;
  const focus = document.activeElement, key = focus?.dataset?.copypath ?? focus?.dataset?.copyway, act = focus?.dataset?.wtact;
  body.innerHTML = copyBody(s, st, sel);
  const nb = body.querySelector('[data-wtsession]'); nb._st = st; nb._sel = sel;
  const back = key != null ? [...body.querySelectorAll(focus.dataset.copypath != null ? '[data-copypath]' : '[data-copyway]')].find(x => (x.dataset.copypath ?? x.dataset.copyway) === key) : act ? body.querySelector(`[data-wtact="${act}"]:not([disabled])`) : null;
  (back || body.querySelector('[data-copypath], button:not([disabled])'))?.focus();
}
// Ticks, conflict choices and the keys of the copy dialog: Enter applies, ↑/↓ move between files, Space ticks (the
// checkbox's own), Esc closes (the global handler).
export function wireCopyDialog(el) {
  el.addEventListener('change', e => {
    const box = e.target.closest('[data-copy]'); if (!box) return;
    const s = S.store?.sessions.find(x => x.id === box.dataset.wtsession), sel = box._sel;
    if (e.target.dataset.copypath != null) { if (e.target.checked) sel.off.delete(e.target.dataset.copypath); else sel.off.add(e.target.dataset.copypath); }
    else if (e.target.dataset.copyway != null) { if (e.target.value === 'write') sel.write.add(e.target.dataset.copyway); else sel.write.delete(e.target.dataset.copyway); }
    else return;
    if (s) renderCopyBody(box, s, box._st, sel);
  });
  el.addEventListener('keydown', e => {
    const box = el.querySelector('[data-copy]'); if (!box || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const rows = [...box.querySelectorAll('[data-copypath]')], i = rows.indexOf(e.target.closest('.copy-file')?.querySelector('[data-copypath]'));
      if (i < 0 || e.target.tagName === 'SELECT') return;
      e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    } else if (e.key === 'Enter' && !e.shiftKey && !e.target.closest('button, select, a')) {
      const b = box.querySelector('[data-wtact="apply"]:not([disabled])'); if (b) { e.preventDefault(); worktreeAct(b); }
    }
  });
}
export async function copyAct(btn, box, s, st) {
  const action = btn.dataset.wtact, sel = box._sel || { off: new Set(), write: new Set() };
  if (action === 'delete' && !await askConfirmation(copyDeleteText(st))) return;
  const ch = st.changed || [], picked = ch.filter(c => !sel.off.has(c.path));
  const go = picked.filter(c => !c.conflict || sel.write.has(c.path));
  if (action === 'apply-delete' && !await askConfirmation(go.length ? `Apply ${go.length} ${go.length === 1 ? 'file' : 'files'} to ${st.root}, then delete the copy?${ch.length > go.length ? `\n\n${ch.length - go.length} other ${ch.length - go.length === 1 ? 'change in the copy is' : 'changes in the copy are'} not applied and will be lost.` : ''}` : copyDeleteText(st))) return;
  const body = { type: 'worktree_finish', action };
  if (action === 'apply' || action === 'apply-delete') { if (picked.length < ch.length) body.paths = picked.map(c => c.path); body.overwrite = picked.filter(c => c.conflict && sel.write.has(c.path)).map(c => c.path); }
  box.querySelectorAll('button, input, select').forEach(b => { b.disabled = true; });
  const path = `/sessions/${encodeURIComponent(s.id)}/command`;
  try {
    const r = await api(path, body, { timeout: 300000 });
    if (action === 'reveal') { renderCopyBody(box, s, st, sel); return; }
    if (r.deleted) { closeModal(); toast(r.result?.applied ? `Applied ${r.result.applied} ${r.result.applied === 1 ? 'file' : 'files'} and deleted the copy` : 'Deleted the folder copy'); await refresh(); location.hash = '#/new'; return; }
    const res = r.result || {};
    if (action === 'apply' || action === 'apply-delete') {
      const msg = `Applied ${res.applied} ${res.applied === 1 ? 'file' : 'files'} to ${base(st.root)}` + (res.skipped?.length ? `; kept the folder’s ${res.skipped.length} ${res.skipped.length === 1 ? 'conflict' : 'conflicts'}` : '') + (res.failed?.length ? `; ${res.failed.length} could not be written (${res.failed[0].path}: ${res.failed[0].reason})` : '');
      toast(msg, res.failed?.length ? 'err' : '', res.applied ? { label: 'Undo', run: () => api(path, { type: 'worktree_finish', action: 'undo-apply' }, { timeout: 300000 }).then(u => { toast(`Undid the apply: ${u.result?.restored ?? 0} ${u.result?.restored === 1 ? 'file' : 'files'} put back`); const b2 = $('#modal')?.querySelector('[data-copy]'); if (b2) renderCopyBody(b2, s, u, { off: new Set(), write: new Set() }); refresh(); }, e => toast(e.message, 'err')) } : undefined);
    } else if (action === 'undo-apply') toast(`Undid the last apply: ${res.restored ?? 0} ${res.restored === 1 ? 'file' : 'files'} put back${res.failed?.length ? `, ${res.failed.length} could not be` : ''}`, res.failed?.length ? 'err' : '');
    else if (action === 'refresh') toast(`Refreshed from the folder: ${res.pulled ?? 0} pulled${res.conflicts?.length ? `, ${res.conflicts.length} kept as in the copy (changed on both sides)` : ''}`);
    renderCopyBody(box, s, r, { off: new Set(), write: new Set() });
    refresh();
  } catch (e) {
    toast(e.message, 'err');
    renderCopyBody(box, s, st, sel);
  }
}

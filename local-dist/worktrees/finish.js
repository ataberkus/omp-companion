// Finishing an isolated session's worktree: merge, commit, delete.
import { askConfirmation, closeModal, forgetDraft, modal, openTool, wtTools } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { isCopyS } from '../home/isolation.js';
import { sessionApi } from '../sessions/actions.js';
import { current, projectOf } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';
import { copyAct, copyBody, copyDeleteText, wireCopyDialog } from './folder-copy.js';

// Composer "Merge into <base>": like "Commit related changes", it sends OMP a prompt (or queues it as a follow-up while
// OMP is working) asking it to commit the worktree's changes on the omp-web/ branch and merge that into the branch
// checked out in the project folder, leaving it ready to push without pushing it. The base is that folder's branch as
// the store has it (the companion reads it again every 15 s), not a worktree_status run (7 git processes) per session;
// a detached HEAD or a folder outside git names none. The companion skips hidden workspaces' folders, so their sessions
// still ask git once per page.
S.wtBase = new Map();
export const pushBase = s => {
  const p = projectOf(s);
  if (p?.hidden) { if (!S.wtBase.has(s.id)) { S.wtBase.set(s.id, ''); api(`/sessions/${encodeURIComponent(s.id)}/command`, { type: 'worktree_status' }).then(st => { S.wtBase.set(s.id, st.base || ''); update(); }, () => {}); } return S.wtBase.get(s.id); }
  const b = p?.branch || ''; return b === 'detached' || b === 'workspace' ? '' : b;
};
export function mergeButton(s) {
  // A folder copy has no branch in the project folder to merge into, and asks git nothing here: its changes are applied
  // from Finish copy, which this opens.
  if (isCopyS(s)) return s.copying || s.copyFailed ? '' : `<button class="btn sm ghost" data-act="applyCopy" type="button" title="${esc('Review the changes in this folder copy and apply them to ' + (s.copyOf || 'the project folder'))}">Apply to folder</button>`;
  if (!s.isolated || !s.branch?.startsWith('omp-web/')) return '';
  const base = pushBase(s) || 'main';
  return `<button class="btn sm ghost" data-act="mergeMain" type="button" title="Ask OMP to commit this worktree's changes on ${esc(s.branch)} and merge it into ${esc(base)} (the branch checked out in the project folder), resolving any conflicts, leaving ${esc(base)} ready to push without pushing it${s.status === 'running' || s.status === 'queued' ? ' (queued until it finishes)' : ''}" ${S.sending.has('session:' + s.id) ? 'disabled' : ''}>Merge into ${esc(base)}</button>`;
}
function wtBody(s, st) {
  const off = (ok, why) => ok ? '' : ` disabled title="${esc(why)}"`, base = esc(st.base || 'its branch'), n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  return `<div class="wt-finish" data-wtsession="${esc(s.id)}">
      <dl class="wt-facts"><dt>Branch</dt><dd><code>${esc(st.branch)}</code>${st.upstream ? ` → <code>${esc(st.upstream)}</code>` : ''}</dd>
        <dt>Merges into</dt><dd>${st.base ? `<code>${esc(st.base)}</code>, checked out in ${esc(st.root)}` : st.rootDirty == null ? 'unknown' : `<span class="err">${esc(st.root)} is not on a branch</span>`}</dd>
        <dt>Commits</dt><dd>${st.ahead == null ? 'unknown' : `${st.ahead} ahead, ${st.behind} behind`}</dd>
        <dt>Worktree</dt><dd>${!st.exists ? 'folder already removed' : st.dirty == null ? 'unreadable' : st.dirty ? `${n(st.dirty, 'uncommitted change', 'uncommitted changes')}, not part of the branch yet` : 'clean'}</dd></dl>
      ${st.problem ? `<p class="err">${esc(st.problem)} Deleting still removes the folder.</p>` : ''}
      ${st.commits.length ? `<ul class="wt-commits">${st.commits.map(c => { const i = c.indexOf(' '); return `<li><code>${esc(c.slice(0, i))}</code> ${esc(c.slice(i + 1))}</li>`; }).join('')}</ul>` : ''}
      ${st.rootDirty ? `<p class="muted">${esc(st.root)} has ${n(st.rootDirty, 'uncommitted change', 'uncommitted changes')}; commit or stash them before merging.</p>` : ''}
      <div class="wt-acts">
        ${st.dirty ? '<button class="btn sm" data-wtact="commit">Commit worktree changes…</button>' : ''}
        <button class="btn sm primary" data-wtact="merge"${off(st.base && st.ahead && !st.rootDirty, 'Needs commits on the branch and a clean project folder')}>Merge into ${base}</button>
        <button class="btn sm" data-wtact="squash"${off(st.base && st.ahead && !st.rootDirty, 'Needs commits on the branch and a clean project folder')}>Squash-merge into ${base}</button>
        <button class="btn sm" data-wtact="rebase"${off(st.base && st.exists && st.dirty === 0, 'Needs a clean worktree')}>Rebase onto ${base}</button>
        <button class="btn sm" data-wtact="push"${off(st.remote, 'This repository has no remote')}>Push to ${esc(st.remote || 'remote')}</button>
        <button class="btn sm danger" data-wtact="delete">Delete worktree and branch</button>
      </div></div>`;
}
export async function openWorktree() {
  const s = S.store?.sessions.find(x => x.id === current().id);
  if (!s) return;
  let st;
  try { st = await sessionApi({ type: 'worktree_status' }, { timeout: 120000 }); } catch (e) { return toast(e.message, 'err'); }
  if (st.mode === 'copy') {
    const el = modal('Finish copy', copyBody(s, st)); if (!el) return;
    el.classList.add('copy-modal');
    const box = el.querySelector('[data-wtsession]'); box._st = st; box._sel = { off: new Set(), write: new Set() };
    wireCopyDialog(el); return;
  }
  modal('Finish worktree', wtBody(s, st));
  wtTools.pullRequest(s, st);
  const box = $('#modal')?.querySelector('[data-wtsession]'); if (box) box._st = st;
}
// What deleting an isolated session's worktree loses, from its worktree_status: unmerged commits and uncommitted changes.
// Unknown when git could not read them (st.problem), or when worktree_status failed (st has only the branch).
const wtDeleteText = st => `Delete the worktree folder and branch ${st.branch}?${st.ahead ? `\n\n${st.ahead} ${st.ahead === 1 ? 'commit is' : 'commits are'} not in ${st.base || 'the project branch'} and will be lost unless pushed.` : ''}${st.dirty ? `\n\n${st.dirty} uncommitted ${st.dirty === 1 ? 'change' : 'changes'} will be lost.` : ''}${st.problem || st.ahead === undefined ? `\n\n${st.problem || 'Git could not read the worktree.'} Any commits not in the project branch and any uncommitted changes in it will be lost.` : ''}\n\nThe session leaves the panel; its transcript stays in OMP history.`;
// Stops a folder copy still being made and removes its session (copy_cancel); the project folder is not touched.
export async function cancelCopy(id) {
  if (!await askConfirmation('Stop copying the folder? The partial copy and this session are removed; the project folder is not touched.')) return;
  try { await api(`/sessions/${encodeURIComponent(id)}/command`, { type: 'copy_cancel' }, { timeout: 60000 }); } catch (e) { return toast(e.message, 'err'); }
  toast('Stopped the folder copy');
  if (current().kind === 'session' && current().id === id) location.hash = '#/new';
  await refresh();
}
// Sidebar row menu's Delete worktree and branch (Delete folder copy): the same delete as Finish worktree › Delete,
// confirmed with what it would lose. The transcript stays in history.
export async function deleteRowWorktree(id) {
  const path = `/sessions/${encodeURIComponent(id)}/command`;
  const sess = S.store?.sessions.find(x => x.id === id), copy = isCopyS(sess);
  const st = await api(path, { type: 'worktree_status' }, { timeout: 120000 }).catch(() => ({ branch: sess?.branch || '', cwd: sess?.cwd, root: sess?.copyOf }));
  if (!await askConfirmation(copy || st.mode === 'copy' ? copyDeleteText(st) : wtDeleteText(st))) return;
  try { await api(path, { type: 'worktree_finish', action: 'delete' }, { timeout: 150000 }); } catch (e) { return toast(e.message, 'err'); }
  toast(copy || st.mode === 'copy' ? 'Deleted the folder copy' : `Deleted the worktree and ${st.branch}`);
  if (current().kind === 'session' && current().id === id) location.hash = '#/new';
  await refresh();
}
// Delete conversation (the sidebar row's trash button, its ⋯ menu and right-click menu): POST /sessions/delete, the
// iOS app's path too. The companion first says what it would remove and keep (preview), which the confirmation lists;
// nothing is deleted until that is confirmed. A running session is stopped first; one that does not stop is refused.
export async function deleteConversation(id) {
  let plan;
  try { plan = await api('/sessions/delete', { id, preview: true }, { timeout: 120000 }); } catch (e) { return toast(e.message, 'err'); }
  const list = a => a.map(x => '  • ' + x).join('\n');
  if (!await askConfirmation(`Delete the conversation “${plan.title}”?\n\nThis removes:\n${list(plan.removes)}${plan.warnings.length ? '\n\n' + plan.warnings.join('\n') : ''}${plan.keeps.length ? '\n\n' + plan.keeps.join('\n') : ''}\n\nThis can’t be undone.`)) return;
  let r;
  try { r = await api('/sessions/delete', { id }, { timeout: 150000 }); } catch (e) { return toast(e.message, 'err'); }
  // Its draft goes with it: nothing here may save it again, nor bring it back to New session (rescueDraft).
  const view = 'session:' + id;
  S.ownDrafts.delete(view); S.enhance.delete(view); S.enhanceFail.delete(view); S.enhanceUndo.delete(view);
  forgetDraft(view); S.attachments = S.attachments.filter(a => a.view !== view);
  toast(r.pending ? `Deleted “${plan.title}”. Windows still holds its folder; it is removed once Windows lets go of it.` : `Deleted “${plan.title}”`);
  // Its history row (the engine's transcript, now erased) leaves at once, and the history list is read again.
  S.native = (S.native || []).filter(n => n.managedId !== id); S.nativeAt = 0;
  if (current().kind === 'session' && current().id === id) location.hash = '#/new';
  await refresh();
}
export async function worktreeAct(btn) {
  const box = btn.closest('[data-wtsession]'), st = box._st, action = btn.dataset.wtact, s = S.store?.sessions.find(x => x.id === box.dataset.wtsession);
  if (!s || !st) return;
  if (box.dataset.copy) return copyAct(btn, box, s, st);
  if (action === 'commit' && !s.setup) { closeModal(); openTool('commit', 'run', { dryRun: true }, s.cwd); return; }
  if (action === 'commit' && !await askConfirmation('Commit changes in the worktree, excluding copied private files?', 'Commit')) return;
  if (action === 'delete' && !await askConfirmation(wtDeleteText(st))) return;
  box.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try {
    const r = await api(`/sessions/${encodeURIComponent(s.id)}/command`, { type: 'worktree_finish', action }, { timeout: 150000 });
    if (r.deleted) { closeModal(); toast(`Deleted the worktree and ${st.branch}`); await refresh(); location.hash = '#/new'; return; }
    toast({ commit: 'Committed worktree changes', merge: `Merged ${st.branch} into ${st.base}`, squash: `Squash-merged ${st.branch} into ${st.base}`, rebase: `Rebased onto ${st.base}`, push: `Pushed ${st.branch}` }[action]);
    const body = box.closest('.modal-body');
    if (body) { body.innerHTML = wtBody(s, r); body.querySelector('[data-wtsession]')._st = r; wtTools.pullRequest(s, r); body.querySelector('button:not([disabled])')?.focus(); }
    refresh();
  } catch (e) {
    toast(e.message, 'err');
    const body = box.closest('.modal-body');
    if (body) { body.innerHTML = wtBody(s, st); body.querySelector('[data-wtsession]')._st = st; wtTools.pullRequest(s, st); }
  }
}

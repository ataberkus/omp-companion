// Branches of a conversation: the tree, switching and compacting.
import { closeModal, drafts, modal, saveDraft } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { renderAttachments } from '../composer/attachment-preview.js';
import { attachImage } from '../composer/images.js';
import { autosize } from '../composer/layout.js';
import { $, ago, esc, norm } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { modelLabel, sessionModel } from '../models/labels.js';
import { sessionApi } from './actions.js';
import { current } from './model.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

export async function openBranch() {
  try {
    const r = await sessionApi({ type: 'branch_messages' });
    if (!r.messages.length) return toast('There are no earlier messages to branch from.');
    const label = m => { const t = m.text || 'Image attached'; return t.length > 160 ? t.slice(0, 160) + '…' : t; };
    modal('Branch from an earlier message', `<p class="muted">OMP starts a new session with everything before the message you pick. That message goes back into the composer so you can change it.</p><div class="modal-list">${r.messages.map(m => `<button data-branch="${esc(m.entryId)}" title="${esc(m.text || '')}">${esc(label(m))}</button>`).join('')}</div>`);
  } catch (e) { toast(e.message, 'err'); }
}
// Puts a message OMP branched back to into the composer: its text, and its images as fresh attachments (replacing the draft).
export async function restoreComposer(r) {
  const input = $('#input'), view = S.view;
  if (input) { input.value = r.text || ''; if (r.text) drafts.set(view, r.text); else drafts.delete(view); autosize(input); input.focus(); }
  S.attachments = S.attachments.filter(a => a.view !== view); saveDraft(view);
  for (const [i, img] of (r.images || []).entries()) {
    const bytes = Uint8Array.from(atob(img.data), ch => ch.charCodeAt(0));
    await attachImage(new File([bytes], `message-image-${i + 1}.${img.mimeType.split('/')[1] || 'png'}`, { type: img.mimeType }));
  }
  update(); renderAttachments();
}
export async function doBranch(entryId) {
  const buttons = document.querySelectorAll('#modal [data-branch]');
  if ([...buttons].some(b => b.disabled)) return;
  buttons.forEach(b => { b.disabled = true; });
  try {
    const r = await sessionApi({ type: 'branch', entryId });
    closeModal();
    await refresh(); S.lastSig = '';
    await restoreComposer(r);
    toast('Branched into a new session');
  } catch (e) { toast(e.message, 'err'); buttons.forEach(b => { b.disabled = false; }); }
}
// Moves the session itself to another entry of its tree. The companion carries on in the background (a branch summary
// takes a model call) and puts the message gone back to in the composer behind any draft (_editorText).
export async function treeGo(entryId, summarize) {
  const buttons = document.querySelectorAll('#modal .tree-actions button');
  if ([...buttons].some(b => b.disabled)) return;
  buttons.forEach(b => { b.disabled = true; });
  try { await sessionApi({ type: 'navigate_tree', entryId, ...(summarize ? { summarize: true } : {}) }, { timeout: 70000 }); closeModal(); await refresh(); S.lastSig = ''; }
  catch (e) { toast(e.message, 'err'); buttons.forEach(b => { b.disabled = false; }); }
}
// The actions of one tree entry open below it; one entry at a time.
export function treeMenu(btn) {
  const node = btn.closest('.tree-node'), open = node.nextElementSibling?.matches('.tree-actions');
  document.querySelectorAll('#modal .tree-actions').forEach(x => x.remove());
  document.querySelectorAll('#modal [data-treemenu]').forEach(x => x.setAttribute('aria-expanded', 'false'));
  if (open) return;
  btn.setAttribute('aria-expanded', 'true');
  const id = esc(btn.dataset.treemenu), user = node.classList.contains('user');
  node.insertAdjacentHTML('afterend', `<div class="tree-actions"><button type="button" class="btn sm" data-treego="${id}" title="${user ? 'Go back to before this message and put it in the composer' : 'Continue the conversation from here'}">${user ? 'Edit from here' : 'Continue here'}</button><button type="button" class="btn sm" data-treego="${id}" data-summarize title="The model summarises what you leave behind, and the summary joins the conversation">${user ? 'Edit' : 'Continue'} with a summary</button>${user ? `<button type="button" class="btn sm" data-branch="${id}" title="Start a new session from this message">New session</button>` : ''}<form data-treelabel="${id}"><input name="label" maxlength="80" value="${esc(node.querySelector('.tag')?.textContent || '')}" placeholder="Label" aria-label="Label for this entry"><button class="btn sm" type="submit">Save label</button></form></div>`);
}
export async function treeLabel(form) {
  const b = form.querySelector('button'), list = $('#modal .tree-list'), top = list?.scrollTop || 0;
  b.disabled = true;
  try { showTree(await sessionApi({ type: 'set_label', entryId: form.dataset.treelabel, label: form.elements.label.value.trim() })); const next = $('#modal .tree-list'); if (next) next.scrollTop = top; }
  catch (e) { toast(e.message, 'err'); b.disabled = false; }
}

export const openCompact = () => modal('Compact context', `<form data-compact><p class="muted">OMP summarises the conversation so far and continues from the summary, freeing context space.</p><textarea name="instructions" rows="3" maxlength="5000" placeholder="Optional: what the summary should keep or focus on"${spell()}></textarea><div class="question-actions"><button class="btn sm primary" type="submit">Compact now</button></div></form>`);
const TREE_ICON = { user: '›', assistant: '◆', compaction: '⇣', branch: '⑂' };
function showTree(r) {
  const forks = r.nodes.filter(n => n.forks).length;
  modal('Session tree', `<p class="muted">Every message OMP recorded, including earlier branches. The highlighted path is the conversation the session continues from${forks ? ` · ${forks} ${forks === 1 ? 'fork' : 'forks'}` : ''}. <b>Actions</b> moves this session to any entry (the branch you leave stays in the tree), starts a new session from one of your messages, or labels an entry.</p><div class="tree-list">${r.nodes.map(n => `<div class="tree-node ${n.onPath ? 'on' : ''} ${esc(n.kind)}" style="--d:${Math.min(n.depth, 12)}"><i aria-hidden="true">${TREE_ICON[n.kind] || '·'}</i><span class="tree-text" title="${esc(n.text)}">${n.label ? `<b class="tag">${esc(n.label)}</b> ` : ''}${esc(n.text || '(empty)')}</span>${n.forks ? `<small class="muted">${n.forks} branches</small>` : ''}<button type="button" class="btn sm ghost" data-treemenu="${esc(n.id)}" aria-expanded="false">Actions</button></div>`).join('')}${r.truncated ? '<div class="history-note">Showing the first 3,000 entries.</div>' : ''}</div>`);
  $('#modal')?.classList.add('wide-modal');
}
export async function openTree() {
  try {
    const r = await sessionApi({ type: 'tree' });
    if (!r.nodes.length) return toast('This session has no messages yet.');
    showTree(r);
  } catch (e) { toast(e.message, 'err'); }
}
export async function openSwitch() {
  const s = S.store?.sessions.find(x => x.id === current().id);
  if (!s) return;
  if (!S.native.length) { S.nativeAt = 0; await refresh(); }
  const list = S.native.filter(n => norm(n.cwd) === norm(s.cwd) && (!s.sessionFile || norm(n.file) !== norm(s.sessionFile))).slice(0, 60);
  modal('Switch to another saved session', list.length
    ? `<p class="muted">OMP loads the chosen session into this panel entry. The current conversation stays in its own session file.</p><div class="modal-list">${list.map(n => `<button data-switch="${esc(n.file)}" title="${esc(n.preview || n.title)}">${esc(n.title)} <span class="muted">· ${esc(ago(n.updatedAt))}</span></button>`).join('')}</div>`
    : '<p class="muted">There are no other saved OMP sessions for this folder.</p>');
}
export async function cycle(type) {
  try {
    const s = await sessionApi({ type });
    await refresh();
    toast(type === 'cycle_model' ? `Model: ${modelLabel(sessionModel(s), s.thinking) || 'OMP default'}` : `Thinking: ${s.thinking || 'off'}`);
  } catch (e) { toast(e.message, 'err'); }
}

// What a session's menu does: edit, regenerate, hand off, export, accounts.
import { askConfirmation, closeModal, modal } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { attached } from '../composer/images.js';
import { api } from '../core/api.js';
import { $, esc, fmtTokens } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { restoreComposer } from './branching.js';
import { current } from './model.js';
import { update } from '../thread/view.js';
import { copy } from '../ui/clipboard.js';
import { toast } from '../ui/toast.js';

// ?lean=1 (here and on the other session commands whose reply is the session): the reply leaves out the transcript and
// /btw answers, which the poll that follows brings as changes; callers read only the session's other fields, if any.
// Replies that are not the session (branch_messages, stats, tree, ...) are the same either way.
export const sessionApi = (body, opts) => api(`/sessions/${current().id}/command?lean=1`, body, opts);
export const COMMIT_RELATED = 'Commit only the changes related to your work in this session. Leave unrelated changes in this folder uncommitted. Use a clear commit message and report the commit.';
export const MERGE_INTO_BASE = (branch, base) => `Commit this worktree’s changes on ${branch} with a clear message, then merge ${branch} into ${base} in the project folder found via \`git worktree list\`. Fetch and merge any new remote ${base} commits. Do not push. For each merge, resolve conflicts by reviewing both sides and preserving each side’s intent. Run existing checks where practical and complete each merge. Ask only if a conflict needs my decision. Report commits, merges and conflict resolutions. Confirm ${base} is ready to push and remains unpushed.`;
// Sends a prompt to session `id`, or queues it as a follow-up while OMP is working.
export function sendOrQueue(id, message) {
  const s = S.store?.sessions.find(x => x.id === id), view = 'session:' + id;
  if (S.sending.has(view)) return;
  const queue = s?.status === 'running' || s?.status === 'queued';
  S.sending.set(view, {}); update();
  api(`/sessions/${encodeURIComponent(id)}/command?lean=1`, { type: queue ? 'follow_up' : 'prompt', message })
    .then(r => { if (queue) toast((r.queuedMessages?.length || 0) > (s.queuedMessages?.length || 0) ? 'Queued. Sends when OMP finishes' : 'OMP was already done, so this was sent now'); return refresh(); }, e => toast(e.message, 'err'))
    .finally(() => { S.sending.delete(view); update(); });
}
// OMP's RPC branch is the only rewind it offers: a new session file holding everything before the last prompt.
export async function editLast() {
  if (($('#input')?.value.trim() || attached().length) && !await askConfirmation('Replace the draft in the composer with your last message?')) return;
  try {
    const r = await sessionApi({ type: 'edit_last' });
    await refresh(); S.lastSig = '';
    await restoreComposer(r);
    toast('Back to before your last message: edit it and send');
  } catch (e) { toast(e.message, 'err'); }
}
export const regenerate = () => sessionAction({ type: 'regenerate' }, { timeout: 70000 }).then(ok => { if (ok) { S.lastSig = ''; toast('Sent your last message again'); } });
export const openHandoff = () => modal('Hand off to a fresh session', `<form data-handoff><p class="muted">OMP writes a summary of this session, then continues in a fresh context that starts from that summary.</p><textarea name="instructions" rows="3" maxlength="5000" placeholder="Optional: what the handoff should focus on"${spell()}></textarea><div class="question-actions"><button class="btn sm primary" type="submit">Hand off</button></div></form>`);
export async function exportHtml() {
  try {
    toast('Exporting…');
    const r = await sessionApi({ type: 'export' }, { timeout: 130000 });
    const url = URL.createObjectURL(new Blob([r.html], { type: 'text/html' }));
    const a = document.createElement('a'); a.href = url; a.download = r.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) { toast(e.message, 'err'); }
}
export async function showStats() {
  try {
    const { stats: x } = await sessionApi({ type: 'stats' });
    const t = x.tokens || {};
    const rows = [
      ['Messages', `${x.userMessages} from you · ${x.assistantMessages} from OMP · ${x.totalMessages} total`],
      ['Tool calls', x.toolCalls],
      ['Tokens', `${fmtTokens(t.total)} total · ${fmtTokens(t.input)} in · ${fmtTokens(t.output)} out`],
      ['Cache', `${fmtTokens(t.cacheRead)} read · ${fmtTokens(t.cacheWrite)} written`],
      ...(t.reasoning ? [['Reasoning', fmtTokens(t.reasoning) + ' tokens']] : []),
      ['Cost', '$' + (x.cost || 0).toFixed(4)],
      ...(x.premiumRequests ? [['Premium requests', x.premiumRequests]] : []),
      ...(x.contextUsage?.tokens ? [['Context', `${fmtTokens(x.contextUsage.tokens)} of ${fmtTokens(x.contextUsage.contextWindow)}`]] : []),
      ...Object.entries(x.routedModels || {}).map(([m, n]) => [m, `${n} ${n === 1 ? 'turn' : 'turns'}`]),
    ];
    modal('Session stats', `<dl class="stats">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(String(v ?? ''))}</dd>`).join('')}</dl>`);
  } catch (e) { toast(e.message, 'err'); }
}
// The provider picker: the ⋯ menu's "Log in to a provider…" and /login typed in an OMP session. The list (each provider's
// logged-in state read now) opens at once; the login itself is /login's flow, shown above the composer on every device.
export async function openLogin() {
  const title = 'Log in to a provider';
  if (!modal(title, '<p class="muted" role="status"><span class="spinner" aria-hidden="true"></span> Reading OMP’s providers…</p>')) return;
  const dialog = $('#modal');
  try {
    const { providers } = await sessionApi({ type: 'login_providers' });
    if ($('#modal') !== dialog) return;
    const state = p => !p.available ? 'Not available with this OMP build' : p.authenticated ? '✓ Logged in · adds another account' : esc(p.id);
    dialog.querySelector('.modal-body').innerHTML = providers.length
      ? `<div class="modal-list login-list">${providers.map(p => `<button data-login="${esc(p.id)}"${p.available ? '' : ' disabled'}${p.authenticated ? ' class="logged-in"' : ''}><span>${esc(p.name)}</span><small>${state(p)}</small></button>`).join('')}</div><p class="muted">The sign-in link appears above the composer, on every device connected to this companion: open it here, or copy it to sign in elsewhere.${providers.some(p => p.authenticated) ? ' Several accounts of one provider? Choose which one sessions use in <button type="button" class="linkish" data-act="accounts">Choose provider accounts…</button>' : ''}</p>`
      : '<p class="muted">OMP has no providers to log in to.</p>';
    dialog.querySelector('.modal-body button:not([disabled])')?.focus();
  } catch (e) { if ($('#modal') === dialog) closeModal(); toast(e.message, 'err'); }
}
// Providers with several logged-in OAuth accounts; the choice applies to every session's next message.
// The dialog opens at once; the list is normally cached by the companion, and only the first read after startup or a login waits on OMP.
export async function openAccounts() {
  modal('Provider accounts', '<p class="muted" role="status">Reading logged-in accounts…</p>');
  const dialog = $('#modal');
  if (dialog?.getAttribute('aria-label') !== 'Provider accounts') return; // another dialog is still busy
  try {
    const { providers } = await api('/accounts', undefined, { timeout: 120000 });
    if ($('#modal') !== dialog) return;
    const many = providers.filter(p => p.accounts.length > 1);
    dialog.querySelector('.modal-body').innerHTML = many.length
      ? many.map(p => `<h4>${esc(p.name)}</h4><div class="modal-list">${p.accounts.map(a => `<button data-account="${esc(a)}" data-provider="${esc(p.id)}" aria-pressed="${a === p.selected}">${esc(a)}${a === p.selected ? ' <small>✓ in use</small>' : ''}</button>`).join('')}</div>${p.selected && !p.accounts.includes(p.selected) ? `<p class="muted">${esc(p.selected)} is no longer logged in. Pick another account.</p>` : p.selected ? '' : '<p class="muted">No choice yet: OMP picks between these accounts itself.</p>'}`).join('') + '<p class="muted">Each session switches to the chosen account before its next message.</p>'
      : '<p class="muted">No provider has more than one logged-in account. Log in again with another account to choose between them.</p>';
    dialog.querySelector('.modal-body button')?.focus();
  } catch (e) { if ($('#modal') === dialog) closeModal(); toast(e.message, 'err'); }
}
export async function chooseAccount(provider, account) {
  try { await api('/accounts', { provider, account }); closeModal(); await refresh(); toast(`Using ${account} for ${provider}`); }
  catch (e) { toast(e.message, 'err'); }
}
export async function sessionAction(body, opts) {
  try { await sessionApi(body, opts); await refresh(); return true; }
  catch (e) { toast(e.message, 'err'); return false; }
}
export async function copyLastReply() {
  // Copy from the loaded messages while the click still counts as a user gesture (plain-HTTP LAN pages and Safari need one).
  const s = S.store?.sessions.find(x => x.id === current().id), last = [...(s?.messages || [])].reverse().find(m => m.role === 'assistant' && !m.adv && m.text?.trim());
  if (last) return copy(last.text, 'Last reply copied');
  try { const { text } = await sessionApi({ type: 'last_reply' }); text ? copy(text, 'Last reply copied') : toast('OMP has not replied yet.'); }
  catch (e) { toast(e.message, 'err'); }
}
// /copy code, cmd, link, local: what OMP picks from its last reply. A browser that no longer lets this click reach the
// clipboard (the text came over the network) gets it in a dialog with its own Copy button.
export async function copyCommand(what) {
  let r;
  try { r = await sessionApi({ type: 'copy_text', what }); } catch (e) { toast(e.message, 'err'); return false; }
  const manual = () => { modal('Copy', `<textarea rows="8" readonly aria-label="Text to copy">${esc(r.text)}</textarea><div class="question-actions"><button type="button" class="btn sm primary" data-copytext>Copy</button></div>`); $('#modal textarea')?.select(); };
  if (navigator.clipboard) navigator.clipboard.writeText(r.text).then(() => toast('Copied'), manual); else manual();
  return true;
}

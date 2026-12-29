// Reading, editing and reordering queued messages in a dialog.
import { askConfirmation, closeModal, md, modal } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { pdfChips } from './pdf.js';
import {
  MOD_KEY, QUEUE_MAX, Q_EDIT, Q_NEXT, Q_PREV, Q_SEND, qCount, qStats, qWhen, queuedAction, queuedImages,
} from './queue.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { keyIs } from '../core/hotkeys.js';
import { S, spell } from '../core/state.js';
import { current } from '../sessions/model.js';
import { copy } from '../ui/clipboard.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

// A queued message read in full (formatted as in the chat, or its raw text) and edited in a large editor: a dialog
// over the composer, a full-screen sheet on a phone, so the queue box above the composer stays one row or a short
// list. Its state is the dialog's _qv; every poll renders it again (renderQueue → syncQueueView) without touching the
// editor, so a message sent, removed or changed elsewhere meanwhile keeps what the user typed and says what happened.
const qvItems = qv => S.store?.sessions.find(x => x.id === qv.sid)?.queuedMessages || [];
const qvDraft = dialog => dialog.querySelector('[data-qvinput]')?.value;
const qvFocus = dialog => (dialog.querySelector('[data-qvinput]') || dialog.querySelector('.qv-read'))?.focus({ preventScroll: true });
const QV_DISCARD = 'Discard your unsaved changes to this queued message?';
function qvDirty(dialog) {
  const qv = dialog._qv, draft = qvDraft(dialog);
  if (qv?.mode !== 'edit' || draft == null) return false;
  return qvItems(qv).some(q => q.id === qv.id) ? draft !== qv.base : !!draft.trim();
}
export function syncQueueView() { const d = $('#modal'); if (d?._qv) renderQueueView(d); }
export function openQueueView(id, edit) {
  const c = current();
  if (c.kind !== 'session') return;
  const q = S.store?.sessions.find(x => x.id === c.id)?.queuedMessages?.find(x => x.id === id);
  if (!q) return;
  const dialog = modal('Queued message', '<div class="qv"><div class="qv-bar"></div><div class="qv-note" role="status" aria-live="polite" hidden></div><div class="qv-main"></div><div class="qv-foot"></div></div>');
  if (!dialog) return;
  dialog.classList.add('queue-modal');
  // raw: null follows the message (a very long one starts as plain text, which renders at once); busy: the request
  // in flight ('save', 'send', 'remove', 'requeue'); md: the last formatted text, so polls don't parse it again.
  dialog._qv = { sid: c.id, id, last: q, mode: 'read', raw: null, base: '', busy: '', md: { key: null, html: '' } };
  dialog._beforeClose = () => {
    if (!qvDirty(dialog)) return true;
    askConfirmation(QV_DISCARD, 'Discard').then(ok => {
      if (ok && dialog.isConnected) { delete dialog._beforeClose; closeModal(); }
    });
    return false;
  };
  if (edit) qvEdit(dialog);
  else { renderQueueView(dialog); qvFocus(dialog); }
}
function renderQueueView(dialog) {
  const qv = dialog._qv, s = S.store?.sessions.find(x => x.id === qv.sid), items = s?.queuedMessages || [];
  const i = items.findIndex(q => q.id === qv.id), gone = i < 0, q = gone ? qv.last : items[i];
  qv.last = q;
  const [bar, note, main, foot] = dialog.querySelector('.qv').children;
  const editing = qv.mode === 'edit', text = q.text || '', draft = editing ? qvDraft(dialog) ?? text : text;
  const n = items.length, waiting = !['running', 'queued'].includes(s?.status), busy = qv.busy ? ' disabled aria-busy="true"' : '';
  const raw = qv.raw ?? text.length > 100000;
  dialog.classList.toggle('qv-editing', editing);
  // Where it stands in the queue; ← → (and the arrows here) go through the queue, wrapping at its ends.
  const pos = gone ? (n ? `– / ${n}` : '') : n > 1 ? `${i + 1} / ${n}` : '';
  const nav = !editing && (gone ? n > 0 : n > 1)
    ? `<div class="qv-nav" role="group" aria-label="Queued messages"><button type="button" class="btn ghost" data-qvnav="-1" aria-label="Previous queued message" title="Previous (←)">${Q_PREV}</button><span class="qv-pos" aria-live="polite">${pos}</span><button type="button" class="btn ghost" data-qvnav="1" aria-label="Next queued message" title="Next (→)">${Q_NEXT}</button></div>`
    : pos ? `<span class="qv-pos">${pos}</span>` : '';
  const { lines, chars } = qStats(draft), over = chars > QUEUE_MAX;
  const size = draft ? `<span class="${over ? 'qv-over' : ''}">${qCount(lines, 'line', 'lines')} · ${qCount(chars, 'character', 'characters')}${over ? ` · limit ${QUEUE_MAX.toLocaleString('en-US')}` : ''}</span>` : '';
  const meta = `<span class="qv-meta">${size}${gone ? '' : `<span>${esc(qWhen(s))}</span>`}</span>`;
  const seg = !editing && text ? `<div class="qv-seg" role="group" aria-label="Show the message as"><button type="button" class="btn sm${raw ? ' ghost' : ''}" data-qvraw="0" aria-pressed="${!raw}">Formatted</button><button type="button" class="btn sm${raw ? '' : ' ghost'}" data-qvraw="1" aria-pressed="${raw}">Raw</button></div>` : '';
  setIfChanged(bar, nav + meta + seg);
  // What happened to the message meanwhile (never while this dialog's own request settles).
  let msg = '', reload = false;
  if (qv.busy) msg = '';
  else if (gone) msg = editing ? 'This message left the queue while you were editing: it was sent or removed. Your text is still here, to send as a new message or copy.' : n ? 'This message is no longer queued: it was sent or removed.' : 'The queue is empty: this message was sent or removed.';
  else if (editing && text !== qv.base) { msg = 'This message was changed elsewhere while you were editing. Saving replaces that version with yours.'; reload = true; }
  setIfChanged(note, msg ? `<p>${esc(msg)}</p>${reload ? '<button type="button" class="btn sm" data-qvreload>Load that version</button>' : ''}` : '');
  note.hidden = !msg;
  if (editing) { const ta = main.querySelector('[data-qvinput]'); if (ta) ta.readOnly = !!qv.busy; }
  else {
    let body;
    if (!text) body = `<p class="qv-empty">No text: this message sends only its ${q.hasImage && q.pdfs?.length ? 'attachments' : q.hasImage ? 'image' : 'PDF'}.</p>`;
    else if (raw) body = `<pre class="qv-raw">${esc(text)}</pre>`;
    else { if (qv.md.key !== text) qv.md = { key: text, html: md(text, true) }; body = `<div class="md qv-md">${qv.md.html}</div>`; }
    setIfChanged(main, `<div class="qv-read" tabindex="0" role="document" aria-label="Message text">${body}${queuedImages(q, true)}${pdfChips(q.pdfs, true)}</div>`);
  }
  const keys = `<span class="qv-keys"><kbd>${MOD_KEY}</kbd> <kbd>Enter</kbd> save · <kbd>Esc</kbd> cancel</span>`;
  setIfChanged(foot, editing
    ? keys + (gone
      ? `<button type="button" class="btn ghost" data-qvcancel${busy}>Discard</button><button type="button" class="btn" data-qvcopy>Copy</button><button type="button" class="btn primary" data-qvrequeue${busy}>${qv.busy === 'requeue' ? 'Sending…' : waiting ? 'Send as new message' : 'Queue as new message'}</button>`
      : `<button type="button" class="btn ghost" data-qvcancel${busy}>Cancel</button><button type="button" class="btn primary" data-qvsave${busy}>${qv.busy === 'save' ? 'Saving…' : 'Save'}</button>`)
    : gone
      ? `<button type="button" class="btn" data-qvcopy>Copy</button><button type="button" class="btn primary" data-modal-close>Close</button>`
      : `<button type="button" class="btn ghost danger qv-remove" data-qvremove${busy}>${qv.busy === 'remove' ? 'Removing…' : 'Remove'}</button><button type="button" class="btn" data-qvcopy>Copy</button><button type="button" class="btn" data-qvedit title="Edit (E)"${busy}>${Q_EDIT}Edit</button><button type="button" class="btn primary" data-qvsend${busy} title="${waiting ? 'Send it now' : 'Steer now: redirect the current work with this message'}">${Q_SEND}${qv.busy === 'send' ? 'Sending…' : waiting ? 'Send now' : 'Steer now'}</button>`);
}
function qvEdit(dialog) {
  const qv = dialog._qv, q = qvItems(qv).find(x => x.id === qv.id);
  if (!q) { renderQueueView(dialog); return; }
  const attach = q.hasImage || q.pdfs?.length;
  qv.mode = 'edit'; qv.base = q.text || '';
  const main = dialog.querySelector('.qv-main');
  main._html = null;
  setIfChanged(main, `<textarea class="qv-input" data-qvinput${spell()} aria-label="Edit queued message" placeholder="${attach ? 'No text: only the attachments are sent' : 'Write the message'}">${esc(qv.base)}</textarea>${attach ? `<div class="qv-attach"><span>Attachments stay as they are</span>${queuedImages(q, true)}${pdfChips(q.pdfs, true)}</div>` : ''}`);
  const ta = main.querySelector('[data-qvinput]');
  let frame = 0;
  ta.addEventListener('input', () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (dialog.isConnected) renderQueueView(dialog); }); });
  renderQueueView(dialog);
  ta.focus({ preventScroll: true }); ta.setSelectionRange(0, 0); ta.scrollTop = 0;
}
async function qvCancel(dialog) {
  if (dialog._qv.busy || (qvDirty(dialog) && !await askConfirmation(QV_DISCARD))) return;
  dialog._qv.mode = 'read';
  renderQueueView(dialog); qvFocus(dialog);
}
async function qvReload(dialog) {
  if (qvDirty(dialog) && !await askConfirmation('Replace your text with the version changed elsewhere?')) return;
  qvEdit(dialog);
}
function qvStep(dialog, d) {
  const qv = dialog._qv, items = qvItems(qv);
  if (qv.mode === 'edit' || !items.length) return;
  const i = items.findIndex(q => q.id === qv.id);
  if (i >= 0 && items.length < 2) return;
  // The rendering replaces the text (and the position between the arrows): focus stays on the arrow used, else the text.
  const was = document.activeElement?.dataset?.qvnav;
  qv.id = items[i < 0 ? (d > 0 ? 0 : items.length - 1) : (i + d + items.length) % items.length].id;
  renderQueueView(dialog);
  const r = dialog.querySelector('.qv-read'); if (r) r.scrollTop = 0;
  (was ? dialog.querySelector(`[data-qvnav="${was}"]`) : r)?.focus({ preventScroll: true });
}
async function qvSave(dialog) {
  const qv = dialog._qv, draft = qvDraft(dialog), q = qvItems(qv).find(x => x.id === qv.id);
  if (draft == null || qv.busy) return;
  if (!q) { toast('This message is no longer queued. Send it as a new message, or copy it.', 'err'); return; }
  if (!draft.trim() && !(q.hasImage || q.pdfs?.length)) { toast('Write a message, or remove it from the queue instead.', 'err'); return; }
  if (draft.length > QUEUE_MAX) { toast(`Shorten the message to ${QUEUE_MAX.toLocaleString('en-US')} characters or fewer.`, 'err'); return; }
  if (draft === (q.text || '')) { qv.mode = 'read'; renderQueueView(dialog); qvFocus(dialog); return; }
  qv.busy = 'save'; renderQueueView(dialog);
  const ok = await queuedAction('edit_follow_up', qv.id, draft, qv.sid);
  qv.busy = '';
  if (!dialog.isConnected) return;
  if (ok) { qv.mode = 'read'; toast('Saved'); }
  renderQueueView(dialog); qvFocus(dialog);
}
async function qvSend(dialog) {
  const qv = dialog._qv;
  if (qv.busy) return;
  qv.busy = 'send'; renderQueueView(dialog);
  const ok = await queuedAction('send_follow_up', qv.id, undefined, qv.sid);
  qv.busy = '';
  if (!dialog.isConnected) return;
  if (ok) closeModal(); else renderQueueView(dialog);
}
async function qvRemove(dialog) {
  const qv = dialog._qv;
  if (qv.busy || !await askConfirmation('Remove this queued message? It has not been sent to OMP.')) return;
  const at = qvItems(qv).findIndex(q => q.id === qv.id);
  qv.busy = 'remove'; renderQueueView(dialog);
  const ok = await queuedAction('cancel_follow_up', qv.id, undefined, qv.sid);
  qv.busy = '';
  if (!dialog.isConnected) return;
  const rest = qvItems(qv);
  if (ok && !rest.length) { closeModal(); toast('Removed from the queue'); return; }
  if (ok) { qv.id = rest[Math.max(0, Math.min(at, rest.length - 1))].id; toast('Removed from the queue'); }
  renderQueueView(dialog); qvFocus(dialog);
}
// The edited message left the queue meanwhile: its text goes again as a new message (queued while OMP works).
async function qvRequeue(dialog) {
  const qv = dialog._qv, draft = qvDraft(dialog) ?? '';
  if (qv.busy) return;
  if (!draft.trim()) { toast('There is no text to send.', 'err'); return; }
  if (draft.length > QUEUE_MAX) { toast(`Shorten the message to ${QUEUE_MAX.toLocaleString('en-US')} characters or fewer.`, 'err'); return; }
  const s = S.store?.sessions.find(x => x.id === qv.sid), live = ['running', 'queued'].includes(s?.status);
  qv.busy = 'requeue'; renderQueueView(dialog);
  try {
    await api(`/sessions/${encodeURIComponent(qv.sid)}/command?lean=1`, { type: 'follow_up', message: draft });
    qv.busy = ''; qv.mode = 'read';
    if (dialog.isConnected) closeModal();
    toast(live ? 'Queued again. Sends when OMP finishes' : 'Sent');
  } catch (e) {
    qv.busy = ''; toast(e.message, 'err');
    if (dialog.isConnected) renderQueueView(dialog);
  }
  refresh();
}
export function queueViewClick(b) {
  const dialog = b.closest('#modal'), d = b.dataset;
  if (!dialog?._qv || b.disabled) return;
  if (d.qvnav) qvStep(dialog, +d.qvnav);
  else if (d.qvraw) { dialog._qv.raw = d.qvraw === '1'; renderQueueView(dialog); dialog.querySelector(`[data-qvraw="${d.qvraw}"]`)?.focus(); }
  else if ('qvedit' in d) qvEdit(dialog);
  else if ('qvsend' in d) qvSend(dialog);
  else if ('qvremove' in d) qvRemove(dialog);
  else if ('qvcopy' in d) copy(qvDraft(dialog) ?? dialog._qv.last.text ?? '', 'Message copied');
  else if ('qvsave' in d) qvSave(dialog);
  else if ('qvcancel' in d) qvCancel(dialog);
  else if ('qvrequeue' in d) qvRequeue(dialog);
  else if ('qvreload' in d) qvReload(dialog);
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initQueueViewer() {
  // Keys while it is open: in the editor Ctrl/⌘+Enter (or +S) saves and Esc cancels; reading, Esc closes, ← → go
  // through the queue and E edits. Ahead of the app's own keys (a capture listener), which a dialog keeps off anyway.
  document.addEventListener('keydown', e => {
    const dialog = $('#modal'), qv = dialog?._qv;
    if (!qv || e.isComposing || e.keyCode === 229 || $('#lightbox') || S.picker) return;
    const mod = e.ctrlKey || e.metaKey;
    if (qv.mode === 'edit') {
      if ((mod && e.key === 'Enter') || (mod && !e.shiftKey && !e.altKey && keyIs(e, 's'))) qvSave(dialog);
      else if (e.key === 'Escape') qvCancel(dialog);
      else return;
    } else if (e.key === 'Escape') closeModal();
    else if (mod || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '')) return;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') qvStep(dialog, e.key === 'ArrowLeft' ? -1 : 1);
    else if (keyIs(e, 'e') && !e.shiftKey && qvItems(qv).some(q => q.id === qv.id)) qvEdit(dialog);
    else return;
    e.preventDefault(); e.stopPropagation();
  }, true);
  // Leaving the page with an unsaved edit asks first, as closing the dialog does.
  addEventListener('beforeunload', e => { const d = $('#modal'); if (d?._qv && qvDirty(d)) { e.preventDefault(); e.returnValue = ''; } });
}

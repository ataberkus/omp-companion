// Queued messages above the composer.
import { refresh } from '../app/sync.js';
import { fullAttrs } from './images.js';
import { pdfChips } from './pdf.js';
import { syncQueueView } from './queue-viewer.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { current } from '../sessions/model.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

// A queued message's size, counted without splitting a huge prompt into an array of lines.
export function qStats(text = '') {
  let lines = text ? 1 : 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++;
  return { lines, chars: text.length };
}
export const qCount = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const qWhen = s => ['running', 'queued'].includes(s?.status) ? 'Sends when OMP finishes' : 'Sends after your next message';
const qAttachText = q => q.hasImage && q.pdfs?.length ? 'Image and PDF attached' : q.hasImage ? 'Image attached' : q.pdfs?.length ? 'PDF attached' : '';
// The companion's limit for a queued message's text (edit_follow_up / follow_up in companion/sessions/session-command.mjs).
export const QUEUE_MAX = 200000;
export const MOD_KEY = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') ? '⌘' : 'Ctrl';
const qIcon = d => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const composerIcons = {
  model: qIcon('<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>'),
  down: qIcon('<path d="m6 9 6 6 6-6"/>'),
  flag: qIcon('<path d="M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0"/>'),
  check: qIcon('<path d="m5 12 4 4L19 6"/>'),
  enter: qIcon('<path d="M20 5v10H4m5-5-5 5 5 5"/>'),
  close: qIcon('<path d="m6 6 12 12M6 18 18 6"/>'),
  enhance: qIcon('<path d="M10 3c0 6-2 9-8 9 6 0 8 3 8 9 0-6 2-9 8-9-6 0-8-3-8-9ZM19 2v6m-3-3h6"/>'),
  think: qIcon('<path d="M9 17v-1a7 7 0 1 1 6 0v1zM10 21h4"/>'),
  fast: qIcon('<path d="M14 2 4 14h7l-1 8 10-12h-7z"/>'),
  shield: qIcon('<path d="m12 2 8 3v6q0 7-8 11-8-4-8-11V5z"/>'),
  stop: qIcon('<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/>'),
};
export const engineModelChip = (title, label) => `<button class="model-chip" data-act="model" title="Choose the ${title}" aria-haspopup="dialog">${composerIcons.model} <span>${esc(label)}</span> ${composerIcons.down}</button>`;
export const Q_SEND = qIcon('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>'), Q_EDIT = qIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>');
export const Q_PREV = qIcon('<path d="m15 18-6-6 6-6"/>'), Q_NEXT = qIcon('<path d="m9 18 6-6-6-6"/>');
// A queued message's images: each opens in the lightbox with the others (the .queued-image group).
export const queuedImages = (q, big) => q.hasImage && q.imagePreview?.length ? `<div class="queued-image${big ? ' qv-images' : ''}">${[].concat(q.imagePreview).map((src, i, all) => `<button type="button" class="btn-reset" data-lightbox aria-label="View queued image${all.length > 1 ? ' ' + (i + 1) : ''} full size"${fullAttrs(q.images?.[i])}><img src="${esc(src)}" decoding="async" alt="Queued image${all.length > 1 ? ' ' + (i + 1) : ''}"></button>`).join('')}</div>` : '';
export const saveQueueOpen = () => { try { sessionStorage.setItem('omp-queue-open', JSON.stringify([...S.queueOpen])); } catch {} };

export function renderQueue(s) {
  const el = $('#queued'), items = s?.queuedMessages || [];
  syncQueueView();
  el.hidden = !items.length;
  if (!items.length) { setIfChanged(el, ''); return; }
  const waiting = !['running', 'queued'].includes(s.status);
  const when = qWhen(s);
  const open = S.queueOpen.has(S.view) && items.length > 1;
  const count = `${items.length} ${items.length === 1 ? 'message' : 'messages'} queued`;
  const toggle = items.length > 1 ? `<button class="btn sm ghost queued-toggle" data-qtoggle aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Show all'} queued messages" title="${open ? 'Collapse' : 'Show all'}">${qIcon(`<path d="${open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'}"/>`)}</button>` : '';
  // Collapsed: one row like a chat app's queue: the count, the next message to go out, and its actions. The preview
  // opens the message in full; a message of several lines says how long it is, so the cut-off is visible.
  if (!open) {
    const q = items[0], { lines } = qStats(q.text);
    const first = (q.text || '').slice(0, 300).replace(/\s+/g, ' ').trim();
    el.classList.add('compact');
    setIfChanged(el, `<div class="queued-row" title="${esc(when)}"><strong>${count}</strong><button type="button" class="btn-reset queued-preview" data-qview="${esc(q.id)}" aria-label="Read the queued message in full${lines > 1 ? `, ${qCount(lines, 'line', 'lines')}` : ''}" title="Read the full message">${q.hasImage ? '<span class="queued-tag">[Image]</span>' : ''}${q.pdfs?.length ? '<span class="queued-tag">[PDF]</span>' : ''}<span class="queued-first${first ? '' : ' muted'}">${esc(first || qAttachText(q))}</span>${lines > 1 ? `<span class="queued-lines">${qCount(lines, 'line', 'lines')}</span>` : ''}</button>${queuedActions(q, waiting)}${toggle}</div>`);
    return;
  }
  el.classList.remove('compact');
  setIfChanged(el, `<div class="queued-head"><strong>${count}</strong><span>${when}</span>${toggle}</div>`
    + items.map((q, i) => {
      const { lines, chars } = qStats(q.text), clipped = lines > 3 || chars > 280;
      return `<div class="queued-item"><span class="queued-number">${i + 1}</span><div class="queued-content">
          <button type="button" class="btn-reset queued-text" data-qview="${esc(q.id)}" aria-label="Read queued message ${i + 1} in full${clipped ? `, ${qCount(lines, 'line', 'lines')}` : ''}" title="Read the full message"><span class="queued-clip${q.text ? '' : ' muted'}">${esc(q.text ? q.text.slice(0, 1200) : qAttachText(q))}</span>${clipped ? `<span class="queued-more">Read all · ${qCount(lines, 'line', 'lines')}</span>` : ''}</button>
          ${queuedImages(q)}${pdfChips(q.pdfs, true)}</div>
          ${queuedActions(q, waiting)}</div>`;
    }).join(''));
}
function queuedActions(q, waiting) {
  return `<div class="queued-actions"><button class="btn sm ghost" data-qsend="${esc(q.id)}" aria-label="${waiting ? 'Send now' : 'Steer now'}" title="${waiting ? 'Send now' : 'Steer now: redirect the current work with this message'}">${Q_SEND}</button><button class="btn sm ghost" data-qedit="${esc(q.id)}" aria-label="Edit queued message" title="Edit queued message">${Q_EDIT}</button><button class="btn sm ghost" data-qremove="${esc(q.id)}" aria-label="Remove queued message" title="Remove queued message">✕</button></div>`;
}
export async function steerCommand(type, id, message) {
  const c = current();
  if (c.kind !== 'session') return;
  try { await api(`/sessions/${c.id}/command?lean=1`, { type, id, ...(message ? { message } : {}) }); }
  catch (e) { toast(e.message, 'err'); }
  S.editSteer = null; S.lastSig = ''; await refresh();
}
export function saveSteer(btn) {
  const message = $('#thread [data-steerinput]')?.value || '';
  if (!message.trim()) return;
  btn.disabled = true;
  steerCommand('edit_steer', S.editSteer.id, message);
}
// A queue command for session `sid` (the current one by default); true when the companion took it.
export async function queuedAction(type, id, message, sid = current().kind === 'session' ? current().id : '') {
  if (!sid) return false;
  let ok = true;
  try { await api(`/sessions/${encodeURIComponent(sid)}/command?lean=1`, { type, id, ...(type === 'edit_follow_up' ? { message } : {}) }); }
  catch (e) { ok = false; toast(e.message, 'err'); }
  await refresh();
  return ok;
}

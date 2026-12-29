// Videos and other files, and dropping files on the window.
import { drafts, fmtSize } from '../app/services.js';
import { renderAttachments } from './attachment-preview.js';
import { autosize } from './layout.js';
import { attachFile, pdfName } from './pdf.js';
import { $ } from '../core/format.js';
import { clientHeaders } from '../core/protocol.js';
import { S } from '../core/state.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

// A video, or any file the composer cannot send as an image or PDF, goes up on its own as soon as it is attached (raw
// bytes, see companion/media/videos.mjs: POST /api/video checks it is a video, POST /api/upload takes any file): the companion
// stores it and answers its path, and the composer gets a line naming it, so the agent opens it with its own tools when
// it can. Its chip shows the upload's progress; Send waits for it, and ✕ cancels it (no line is added then).
const VIDEO_MAX = 1024 * 1024 * 1024;
export const isVideo = f => /^video\//.test(f?.type || '') || /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(f?.name || '');
// Adds a line at the end of a view's draft, whether or not that view is still the one shown. New session (home:…) keeps
// its prompt in S.home.prompt; a chat's draft is in drafts, which saves it.
function appendDraftLine(view, line) {
  const join = t => [String(t || '').trimEnd(), line].filter(Boolean).join('\n');
  const input = S.view === view && ($('#homePrompt') || $('#input'));
  if (view.startsWith('home:')) S.home.prompt = join(S.home.prompt);
  else drafts.set(view, join(drafts.get(view)));
  if (input) { input.value = view.startsWith('home:') ? S.home.prompt : drafts.get(view); autosize(input); update(); }
}
export const attachVideo = file => uploadRaw(file, '/api/video', 'video.mp4', { video: true });
export const attachUpload = file => uploadRaw(file, '/api/upload', 'file', { file: true });
function uploadRaw(file, endpoint, fallback, kind) {
  if (!file) return;
  const label = file.name || fallback, view = S.view;
  if (file.size > VIDEO_MAX) return toast(`${label} is ${fmtSize(file.size)}; the limit is 1 GB.`, 'err');
  const base = pdfName(label).slice(0, 200) || fallback, taken = new Set(S.attachments.filter(a => a.view === view).map(a => a.name)), dot = base.lastIndexOf('.');
  let name = base;
  for (let n = 2; taken.has(name); n++) name = dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`;
  const item = { view, loading: true, upload: true, ...kind, name, bytes: file.size, sent: 0 };
  S.attachments.push(item);
  update(); renderAttachments();
  const finish = () => { S.attachments = S.attachments.filter(a => a !== item); update(); renderAttachments(); };
  const xhr = new XMLHttpRequest();
  xhr.open('POST', endpoint + '?name=' + encodeURIComponent(label));
  for (const [name, value] of Object.entries(clientHeaders)) xhr.setRequestHeader(name, value);
  xhr.setRequestHeader('Authorization', 'Bearer ' + S.token);
  xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
  xhr.upload.onprogress = e => { if (!S.attachments.includes(item)) { xhr.abort(); return; } item.sent = e.loaded; renderAttachments(); };
  xhr.onload = () => {
    const kept = S.attachments.includes(item);
    let r = {}; try { r = JSON.parse(xhr.responseText); } catch {}
    finish();
    if (xhr.status !== 200 || !r.ref) toast(r.error ? `Could not upload ${label}: ${r.error}` : `Could not upload ${label} (HTTP ${xhr.status}).`, 'err');
    else if (kept) appendDraftLine(view, r.ref);
  };
  xhr.onerror = () => { finish(); toast(`Could not upload ${label}: the companion is not reachable.`, 'err'); };
  xhr.onabort = finish;
  xhr.send(file);
}
// Dropped images and PDFs attach to the composer; no file drop may navigate away from the dashboard. While files are
// dragged over the window, composers show where to drop them.
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
const dropReady = on => document.querySelectorAll('.composer').forEach(n => n.classList.toggle('drop-ready', on));

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initUploads() {
  document.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); dropReady(true); } });
  document.addEventListener('dragleave', e => { if (hasFiles(e) && !e.relatedTarget) dropReady(false); });
  document.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dropReady(false);
    if (e.target.closest?.('.composer')) [...e.dataTransfer.files].forEach(attachFile);
  });
}

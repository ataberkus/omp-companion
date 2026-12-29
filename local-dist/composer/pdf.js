// PDFs attached to a message.
import { fmtSize, saveDraft } from '../app/services.js';
import { renderAttachments } from './attachment-preview.js';
import { UPLOAD_MAX, attachImage, attached, contextLeft, isSendableImage } from './images.js';
import { attachUpload, attachVideo, isVideo } from './uploads.js';
import { $, esc, fmtTokens } from '../core/format.js';
import { S } from '../core/state.js';
import { starting } from '../home/start-composer.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

// A PDF goes up whole (base64) with the message; the companion stores it and adds a line naming its path, which OMP's
// read tool opens. Same limits and estimates as companion/media/pdfs.mjs: 20 MB a file, ~1,500 tokens a page.
const PDF_MAX = 20 * 1024 * 1024;
const isPdf = f => f?.type === 'application/pdf' || /\.pdf$/i.test(f?.name || '');
// Anything the composer cannot send as an image, PDF or video goes up as a plain file (attachUpload) and is named by its path.
export const attachFile = f => isVideo(f) ? attachVideo(f) : isPdf(f) ? attachPdf(f) : isSendableImage(f) ? attachImage(f) : attachUpload(f);
export const attachBytes = a => a.image ? a.image.data.length + a.preview.length : a.pdf ? a.pdf.data.length : 0;
export const attachLoading = list => list.some(a => a.loading);
export const pdfName = n => String(n || '').replace(/[\\/\u0000-\u001f\u007f]+/g, '_').trim();
const pdfPages = n => n > 0 ? `${n} ${n === 1 ? 'page' : 'pages'}` : '';
const pdfEstimate = (pages, bytes) => pages > 0 ? pages * 1500 : Math.ceil(bytes / 16);
// Keeps both ends of a long name, the extension included: "Quarterly report for…ance 2024.pdf".
export const midTrunc = (s, n = 36) => s.length <= n ? s : s.slice(0, Math.ceil((n - 1) * .6)) + '…' + s.slice(s.length - Math.floor((n - 1) * .4));
export const PDF_ICON = '<svg class="pdf-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V8h4.5L13 3.5zM7.5 13v4h1v-1.3h.7a1.35 1.35 0 0 0 0-2.7H7.5zm1 1h.7a.35.35 0 0 1 0 .7h-.7V14zm3-1v4h1.2a2 2 0 0 0 0-4H11.5zm1 1h.2a1 1 0 0 1 0 2h-.2v-2zm3-1v4h1v-1.5h1.3v-1h-1.3V14h1.5v-1H15.5z"/></svg>';
export const pdfMeta = p => p.upload ? `Uploading ${Math.round(100 * (p.sent || 0) / Math.max(1, p.bytes))}% of ${fmtSize(p.bytes)}` : [p.loading ? 'Reading…' : p.bytes ? fmtSize(p.bytes) : '', p.loading ? '' : pdfPages(p.pages)].filter(Boolean).join(' · ');
// The line the companion adds for each stored PDF (pdfRef in companion/media/pdfs.mjs): a retry rebuilds it from the
// message's stored details so the resend points at the same file.
export const pdfRefLine = p => `Attached PDF: ${p.name} (${p.pages > 0 ? pdfPages(p.pages) : p.bytes >= 1048576 ? (p.bytes / 1048576).toFixed(p.bytes >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round((p.bytes || 0) / 1024)) + ' KB'}) — ${p.path}`;
// Chips for a sent or queued message's PDFs; open: each one with a stored ID opens the file in a new tab.
export const pdfChips = (list, open) => list?.length ? `<div class="pdf-chips">${list.map(p => {
  const meta = pdfMeta(p), tip = p.title ? `${p.name}\n${p.title}` : p.name;
  const inner = `${PDF_ICON}<span class="pdf-chip-text"><span class="pdf-chip-name">${esc(midTrunc(p.name))}</span>${meta ? `<span class="pdf-chip-meta">${esc(meta)}</span>` : ''}</span>`;
  return open && /^[0-9a-f]{64}$/.test(p.id || '')
    ? `<button type="button" class="pdf-chip" data-pdf-open="${esc(p.id)}" data-name="${esc(p.name)}" title="${esc(tip)}" aria-label="${esc(`Open ${p.name}${meta ? ', ' + meta : ''}`)}">${inner}</button>`
    : `<span class="pdf-chip" title="${esc(tip)}">${inner}</span>`;
}).join('')}</div>` : '';
// A new tab sends no Authorization header, so the token goes as a cookie only /api/attachment accepts, set right before
// the tab opens: window.open must run in the click itself, or popup blockers stop it.
export function openPdf(id, name) {
  document.cookie = `omp_attach=${encodeURIComponent(S.token || '')}; path=/api/attachment; SameSite=Strict${location.protocol === 'https:' ? '; Secure' : ''}`;
  if (!window.open(`/api/attachment?id=${id}&name=${encodeURIComponent(name || 'attachment.pdf')}`, '_blank')) toast('Allow pop-ups for this page to open PDFs.', 'err');
}
// Page count and title from the PDF's own bytes, without a PDF library: the page tree's root /Count (the largest
// one in a /Type /Pages object) and the trailer's /Info dictionary's /Title. Scans bytes in place, never decoding the
// whole file into a string; an unusual file (object streams, encryption) just shows no count or title.
function pdfInfo(b) {
  const at = (i, s) => { for (let k = 0; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) return false; return true; };
  const find = (s, from) => { const c = s.charCodeAt(1); for (let i = b.indexOf(c, from + 1); i > 0; i = b.indexOf(c, i + 1)) if (at(i - 1, s)) return i - 1; return -1; };
  const findLast = s => { const c = s.charCodeAt(1); for (let i = b.lastIndexOf(c); i > 0; i = b.lastIndexOf(c, i - 1)) if (at(i - 1, s)) return i - 1; return -1; };
  const text = (a, z) => { a = Math.max(0, a); z = Math.min(b.length, z); let s = ''; for (let i = a; i < z; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(z, i + 8192))); return s; };
  let pages = null, title = '';
  for (let i = find('/Pages', -1); i >= 0; i = find('/Pages', i + 1)) {
    if (/[A-Za-z0-9]/.test(String.fromCharCode(b[i + 6] || 32)) || !/\/Type\s*$/.test(text(i - 16, i))) continue;
    // The object holding this /Type /Pages: from its "obj" to its "endobj", within a few KB either way.
    const before = text(i - 4096, i), start = before.lastIndexOf('obj'), after = text(i, i + 4096), end = after.indexOf('endobj');
    const m = /\/Count\s+(\d+)/.exec((start >= 0 ? before.slice(start) : before) + (end >= 0 ? after.slice(0, end) : after));
    if (m) { const n = Number(m[1]); if (n > 0 && n < 1e6 && n > (pages || 0)) pages = n; }
  }
  if (findLast('/Encrypt') < 0) {
    const info = findLast('/Info'), ref = info >= 0 && /^\/Info\s+(\d+)\s+(\d+)\s+R/.exec(text(info, info + 40));
    if (ref) {
      const head = `${ref[1]} ${ref[2]} obj`;
      let obj = -1;
      for (let i = find(head, -1); i >= 0; i = find(head, i + 1)) if (i === 0 || !/[0-9]/.test(String.fromCharCode(b[i - 1]))) obj = i;
      const dict = obj >= 0 ? text(obj, obj + 8192) : '', t = dict.indexOf('/Title');
      if (t >= 0) title = pdfString(dict.slice(t + 6, (dict.indexOf('endobj') + 1 || dict.length + 1) - 1));
    }
  }
  return { pages, title: title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) };
}
// One PDF string (literal "(…)" or hex "<…>") at the start of s, as text: UTF-16BE or UTF-8 with a byte-order mark,
// otherwise one character per byte.
function pdfString(s) {
  s = s.trimStart();
  let raw = '';
  if (s[0] === '<' && s[1] !== '<') { const hex = s.slice(1, s.indexOf('>') >>> 0).replace(/[^0-9a-f]/gi, ''); for (let i = 0; i < hex.length; i += 2) raw += String.fromCharCode(parseInt(hex.slice(i, i + 2).padEnd(2, '0'), 16)); }
  else if (s[0] === '(') {
    const esc1 = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
    for (let i = 1, depth = 1; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') { const n = s[++i]; if (n === undefined) break; if (esc1[n]) raw += esc1[n]; else if (/[0-7]/.test(n)) { const o = /^[0-7]{1,3}/.exec(s.slice(i))[0]; raw += String.fromCharCode(parseInt(o, 8) & 255); i += o.length - 1; } else if (n === '\r' || n === '\n') { if (n === '\r' && s[i + 1] === '\n') i++; } else raw += n; continue; }
      if (ch === '(') depth++;
      else if (ch === ')' && !--depth) break;
      raw += ch;
    }
  } else return '';
  const bytes = Uint8Array.from(raw, ch => ch.charCodeAt(0) & 255);
  try {
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  } catch { return ''; }
  return raw;
}
const readBase64 = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(new Error('Could not read this file.'));
  reader.readAsDataURL(blob);
});
// Context the attachments (and the draft) would take, against what the viewed chat has left: why another does not
// fit, or '' when it does (or the window is unknown).
export function contextProblem(what, list, extra) {
  const room = contextLeft();
  if (!room) return '';
  const draft = (starting() ? S.home.prompt : $('#input')?.value) || '';
  const imgs = list.filter(a => a.image).concat(extra.image ? [extra] : []), docs = list.filter(a => a.pdf || (a.loading && !a.upload)).concat(extra.image ? [] : [extra]);
  const img = imgs.reduce((n, a) => n + (a.tokens || 0), 0), doc = docs.reduce((n, a) => n + (a.tokens || 0), 0), txt = Math.ceil(draft.length / 4);
  if (img + doc + txt <= room.left) return '';
  const parts = [imgs.length ? `${imgs.length} ${imgs.length > 1 ? 'images' : 'image'} ≈ ${fmtTokens(img)}` : '', docs.length ? `${docs.length} ${docs.length > 1 ? 'PDFs' : 'PDF'} ≈ ${fmtTokens(doc)}` : '', `text ≈ ${fmtTokens(txt)}`].filter(Boolean).join(', ');
  return `Not enough context left for another ${what}: this message would need about ${fmtTokens(img + doc + txt)} tokens (${parts}), but only ${fmtTokens(room.left)} of ${fmtTokens(room.win)} remain. Send what you have, or run /compact or start a new session.`;
}
async function attachPdf(file) {
  if (!file) return;
  const label = file.name || 'document.pdf', view = S.view;
  const base = pdfName(label).slice(0, 200) || 'document.pdf';
  if (file.size > PDF_MAX) return toast(`${label} is ${fmtSize(file.size)}; the limit is ${PDF_MAX / 1048576} MB.`, 'err');
  if (S.attachments.some(a => a.view === view && (a.pdf || a.loading) && a.bytes === file.size && (a.name === base || a.orig === label))) return toast(`${label} is already attached.`);
  // Distinct names within the composer: drafts and removal tell attachments apart by name.
  const taken = new Set(S.attachments.filter(a => a.view === view).map(a => a.name)), dot = base.lastIndexOf('.');
  let name = base;
  for (let n = 2; taken.has(name); n++) name = dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`;
  // Shown at once as a "Reading…" chip; Send waits until it is ready.
  const item = { view, loading: true, name, orig: label, bytes: file.size, pages: null, title: '', tokens: 0 };
  S.attachments.push(item);
  const drop = () => { S.attachments = S.attachments.filter(a => a !== item); };
  update(); renderAttachments();
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (!(buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d)) throw new Error(`${label} is not a valid PDF.`);
    const info = pdfInfo(buf);
    // crypto.subtle exists only in secure contexts (https, localhost); elsewhere the name and size guard alone apply.
    const subtle = globalThis.crypto?.subtle, hash = subtle?.digest ? [...new Uint8Array(await subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('') : '';
    const data = await readBase64(file);
    // Removed while it was read (its chip's ✕), or the view changed: nothing to attach it to here.
    if (!S.attachments.includes(item)) return;
    if (S.view !== view) { drop(); toast(`${label} was not attached: you left the chat while it was read.`); return; }
    const others = attached().filter(a => a !== item);
    if (hash && others.some(a => a.hash === hash)) { drop(); toast(`${label} is already attached.`); return; }
    const room = contextLeft(), tokens = Math.min(pdfEstimate(info.pages, file.size), room ? room.left : Infinity);
    const problem = contextProblem('PDF', others, { tokens });
    if (problem) throw new Error(problem);
    const bytes = others.reduce((n, a) => n + attachBytes(a), data.length);
    if (bytes > UPLOAD_MAX) throw new Error(`Too many large attachments for one message: they add up to ${(bytes / 1048576).toFixed(0)} MB, over the ${UPLOAD_MAX / 1048576} MB upload limit. Send these first, then attach the rest.`);
    Object.assign(item, { loading: false, pdf: { type: 'pdf', mimeType: 'application/pdf', data }, pages: info.pages, title: info.title, hash, tokens });
    update(); renderAttachments(); saveDraft(view);
  } catch (e) { drop(); update(); renderAttachments(); toast(e.message || `Could not read ${label}.`, 'err'); }
}

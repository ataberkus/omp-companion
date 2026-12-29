// Images attached to a message.
import { saveDraft } from '../app/services.js';
import { renderAttachments } from './attachment-preview.js';
import { attachBytes, contextProblem } from './pdf.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { starting } from '../home/start-composer.js';
import { modelInfo, sessionModel } from '../models/labels.js';
import { current } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

// Message previews: one data URL (older saved messages) or a list.
export const safeImg = src => /^(data:image\/|blob:|https?:|\/)/i.test(String(src || ''));
// Off-screen thread images are decoded only as they scroll near (loading="lazy"), and off the main thread (decoding).
// refs: the stored images themselves ({id,w,h,size}, matched to the previews by index), which the lightbox opens at full
// size. A transcript's prompt has only those: each is its own thumbnail, fetched like a tool image.
export const images = (list, refs) => {
  const previews = [].concat(list || []), stored = Array.isArray(refs) ? refs.filter(r => r?.id) : [];
  const n = previews.length || stored.length, label = i => n > 1 ? `View attached image ${i + 1} of ${n} full size` : 'View attached image full size';
  if (!previews.length) return stored.map((r, i) => `<button type="button" class="msg-image-btn" aria-label="${label(i)}"${fullAttrs(r)}><img class="msg-image" data-tool-image="${esc(r.id)}" decoding="async" alt="Attached image"></button>`).join('');
  return previews.map((src, i) => safeImg(src) ? `<button type="button" class="msg-image-btn" aria-label="${label(i)}"${fullAttrs(refs?.[i])}><img class="msg-image" src="${esc(src)}" loading="lazy" decoding="async" alt="Attached image"></button>` : '').join('');
};
// The stored image a preview stands for, for the lightbox (see lbItem).
export const fullAttrs = r => r?.id ? ` data-full="${esc(r.id)}"${r.w > 0 && r.h > 0 ? ` data-w="${+r.w}" data-h="${+r.h}"` : ''}${r.size > 0 ? ` data-size="${+r.size}"` : ''}` : '';
export const attached = () => S.attachments.filter(a => a.view === S.view);
// Images as images and previews, PDFs as {data,name}; a list without one kind sends none of its keys.
export const imagePayload = list => {
  const imgs = list.filter(a => a.image), docs = list.filter(a => a.pdf);
  return { ...(imgs.length ? { images: imgs.map(a => a.image), preview: imgs.map(a => a.preview) } : {}), ...(docs.length ? { pdfs: docs.map(a => ({ data: a.pdf.data, name: a.name })) } : {}) };
};
// Same estimates as the companion's imageTokens/textTokens: ~4 characters per token; images (w×h)/750 after
// Anthropic's 1568px / 1.15 MP downscale. The companion checks again on send.
const imageTokens = (w, h) => { const k = Math.min(1, 1568 / Math.max(w, h), Math.sqrt(1.15e6 / (w * h))); return Math.ceil(w * h * k * k / 750); };
// Context left in the viewed chat, or null when its window is unknown (OMP default model, models not loaded): then only the upload size limits images.
export function contextLeft() {
  const c = current();
  let win, used = 0;
  if (c.kind === 'session') { const s = S.store?.sessions.find(x => x.id === c.id); win = s && (s.contextWindow || modelInfo(sessionModel(s))?.contextWindow); used = s?.contextTokens || 0; }
  else if (c.kind === 'native') { const pv = S.previews.get(c.file), n = S.native.find(x => x.file === c.file); win = modelInfo(S.nativeChoice.get(c.file)?.model || n?.model || pv?.model)?.contextWindow; used = pv?.contextTokens || 0; }
  else if (starting(c)) win = modelInfo(S.home.model)?.contextWindow;
  return win > 0 ? { left: Math.max(0, win - used), win } : null;
}
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], IMAGE_MAX = 25 * 1024 * 1024;
export const isSendableImage = f => IMAGE_TYPES.includes(f?.type) && f.size <= IMAGE_MAX;
export const UPLOAD_MAX = 45 * 1024 * 1024; // the companion accepts 48 MB per chat request; the rest is text and JSON
export async function attachImage(file) {
  if (!file) return;
  if (!isSendableImage(file)) return toast('Choose a PNG, JPEG, WebP or GIF under 25 MB.', 'err');
  const view = S.view;
  try {
    const bitmap = await createImageBitmap(file);
    let blob = file, mimeType = file.type, preview, width = bitmap.width, height = bitmap.height, pw, ph;
    try {
      const canvas = document.createElement('canvas');
      const draw = max => {
        const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      };
      // Models see at most ~1568px, so larger images are scaled down here: fewer bytes to upload, same tokens.
      // PNGs (mostly screenshots) stay lossless so small text stays sharp; JPEG only when the PNG is still over 5 MB.
      if (file.size > 5 * 1024 * 1024 || Math.max(width, height) > 1568) {
        draw(1568);
        const encode = (type, q) => new Promise(resolve => canvas.toBlob(resolve, type, q));
        blob = file.type === 'image/png' ? await encode('image/png') : null;
        mimeType = 'image/png';
        if (!blob || blob.size > 5 * 1024 * 1024) { blob = await encode('image/jpeg', .82); mimeType = 'image/jpeg'; }
        if (!blob) throw new Error('Could not resize this image.');
        width = canvas.width; height = canvas.height;
      }
      draw(1024);
      preview = canvas.toDataURL('image/jpeg', .8);
      pw = canvas.width; ph = canvas.height; // the strip reserves this box before the <img> decodes (see attachPreviewHtml)
    } finally { bitmap.close(); }
    if (blob.size > 5 * 1024 * 1024 || preview.length > 1024 * 1024) throw new Error('Image is too large to send.');
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(new Error('Could not read this image.'));
      reader.readAsDataURL(blob);
    });
    if (S.view !== view) return;
    // Checked after the last await, so images read in parallel are each measured against everything already attached.
    const list = attached(), tokens = imageTokens(width, height);
    const problem = contextProblem('image', list, { image: true, tokens });
    if (problem) throw new Error(problem);
    const bytes = list.reduce((n, a) => n + attachBytes(a), data.length + preview.length);
    if (bytes > UPLOAD_MAX) throw new Error(`Too many large ${list.some(a => a.pdf) ? 'attachments' : 'images'} for one message: they add up to ${(bytes / 1048576).toFixed(0)} MB, over the ${UPLOAD_MAX / 1048576} MB upload limit. Send these first, then attach the rest.`);
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[mimeType];
    const stem = (file.name || 'pasted-image').replace(/\.[A-Za-z0-9]+$/, '') || 'pasted-image';
    const name = `${stem}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    S.attachments.push({ view, image: { type: 'image', mimeType, data }, preview, pw, ph, name, tokens });
    update(); renderAttachments(); saveDraft(view);
  } catch (e) { toast(e.message || 'Could not attach this image.', 'err'); }
}

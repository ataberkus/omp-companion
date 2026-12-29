// Images in tool results and messages, loaded with the access token.
import { baseName, plural } from './format.js';
import { openLink } from '../changes/diff.js';
import { esc, trim } from '../core/format.js';
import { clientHeaders } from '../core/protocol.js';
import { S } from '../core/state.js';

// A card's images (an image read, or any tool whose output carried images; the companion stores them by ID): each with
// its name, pixel size and file size, full size in the lightbox on click, and for a read an Open file action. A card whose
// image can't be shown (too large, an SVG, the file gone) says why instead (t.imageIssue).
const fmtBytes = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
export const imageMeta = (w, h, size) => [w && h ? `${w} × ${h}` : '', size ? fmtBytes(size) : ''].filter(Boolean).join(' · ');
// The file a read named, without read's line-range suffix: what Open file opens.
const readFile = (t, a) => { const p = t.name === 'read' && a && (a.path || a.file_path || a.file || a.filePath); return typeof p === 'string' && p && !/^[a-z][\w+.-]+:\/\//i.test(p) ? p.replace(/(?<=[^\\/]):\d+(?:-\d*)?$/, '') : ''; };
const IMAGE_ICON = '<svg class="ti-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor"/><circle cx="5.5" cy="6.5" r="1.3" fill="currentColor"/><path d="M2 12l4-4 3 3 2-2 3 3" fill="none" stroke="currentColor" stroke-linejoin="round"/></svg>';
export function toolImagesHtml(t, a) {
  const file = readFile(t, a), open = file ? openLink(file, '', 'Open file', 'ti-open-file') : '';
  if (!t.images?.length) return `<div class="tool-image-issue" role="note">${IMAGE_ICON}<span class="ti-why">${esc(t.imageIssue)}</span>${open}</div>`;
  const many = t.images.length > 1;
  return `<div class="tool-images${many ? ' many' : ''}" role="group" aria-label="${many ? `${t.images.length} images` : 'Image'} from ${esc(t.name || 'tool')} output">${t.images.map((img, i) => {
    const name = img.name || (!many && file ? baseName(file) : `Image ${i + 1}`);
    const w = +img.w || 0, h = +img.h || 0, dims = w && h ? ` width="${w}" height="${h}"` : '';
    return `<figure class="tool-image"><button type="button" class="btn-reset ti-view" data-lightbox aria-label="View ${esc(name)} full size"><img data-tool-image="${esc(img.id)}"${dims} loading="lazy" decoding="async" alt="${esc(name)}"></button>`
      + `<figcaption><span class="ti-name" title="${esc(name)}">${esc(name)}</span><span class="ti-meta" data-ti-meta>${esc(imageMeta(w, h, +img.size || 0))}</span>${many ? '' : open}</figcaption></figure>`;
  }).join('')}${many && open ? `<div class="ti-actions">${open}</div>` : ''}</div>`;
}
// The collapsed card's header shows its first three images small, so they are seen without opening it.
export const toolThumbs = t => t.images?.length
  ? `<span class="ti-thumbs" aria-hidden="true">${t.images.slice(0, 3).map(img => `<img data-tool-image="${esc(img.id)}" alt="" decoding="async">`).join('')}${t.images.length > 3 ? `<span class="ti-more">+${t.images.length - 3}</span>` : ''}</span><span class="sr-only">, ${plural(t.images.length, '1 image', 'images')}</span>`
  : t.imageIssue ? `<span class="ti-thumbs ti-none" title="${esc(t.imageIssue)}">${IMAGE_ICON}<span class="sr-only">, image not shown</span></span>` : '';
// Tool-result images come from /api/tool-image, which needs the Authorization header, so the <img> gets an object URL.
// Only images in open rows (or a row's header) load; the 40 most recently shown stay cached. A transient failure offers a
// retry; one the companion no longer stores ('gone') says so.
export const toolImageUrls = new Map(), toolImageBytes = new Map();
export function toolImageUrl(id) {
  let p = toolImageUrls.get(id);
  if (p) { toolImageUrls.delete(id); toolImageUrls.set(id, p); return p; }
  p = fetch('/api/tool-image?id=' + encodeURIComponent(id), { headers: { ...clientHeaders, Authorization: 'Bearer ' + S.token } })
    .then(async r => { if (!r.ok) return r.status === 404 ? 'gone' : null; const b = await r.blob(); toolImageBytes.set(id, b.size); trim(toolImageBytes, 200); return URL.createObjectURL(b); }, () => null);
  p.then(u => { if (!u && toolImageUrls.get(id) === p) toolImageUrls.delete(id); });
  toolImageUrls.set(id, p);
  for (const [k, old] of toolImageUrls) { if (toolImageUrls.size <= 40) break; toolImageUrls.delete(k); old.then(u => u?.startsWith('blob:') && URL.revokeObjectURL(u)); }
  return p;
}
// Hidden: inside a closed <details> other than in that details' own header.
export const imageHidden = img => { for (let d = img.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) if (img.closest('summary')?.parentElement !== d) return true; return false; };
// Header thumbnails load once they come near the view: a long transcript's closed cards don't all fetch at once.
const thumbsSeen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { thumbsSeen.unobserve(e.target); e.target.dataset.seen = '1'; showToolImage(e.target); } }, { rootMargin: '300px 0px' }) : null;
// A failed image is fetched again on the next render (or the user's Retry, force), keeping its failed state until it loads.
export function showToolImage(img, force) {
  if (!img.isConnected || imageHidden(img)) return;
  if (!img.dataset.seen && img.parentElement?.classList.contains('ti-thumbs')) { thumbsSeen?.observe(img); return; }
  const btn = img.closest('.ti-view');
  if (btn && !img.dataset.state && !img.getAttribute('src')) img.dataset.state = 'loading';
  if (force && img.dataset.state === 'failed') { img.dataset.state = 'loading'; btn?.querySelector('.ti-state')?.remove(); }
  toolImageUrl(img.dataset.toolImage).then(u => {
    if (!img.isConnected) return;
    delete img.dataset.state;
    if (u === 'gone') {
      const fig = img.closest('.tool-image'), note = document.createElement('div');
      note.className = 'ti-gone'; note.setAttribute('role', 'note'); note.textContent = 'This image is no longer stored on the companion.';
      const shot = img.closest('.msg-image-btn');
      if (shot) { note.className = 'msg-image-label'; note.textContent = 'Image attached (no longer stored on the companion)'; shot.replaceWith(note); }
      else if (fig) fig.querySelector('.ti-view')?.replaceWith(note);
      else img.remove();
    } else if (!u) {
      if (!btn) return;
      img.dataset.state = 'failed';
      btn.dataset.label ??= btn.getAttribute('aria-label') || '';
      btn.setAttribute('aria-label', 'Couldn’t load the image. Retry');
      if (!btn.querySelector('.ti-state')) { const s = document.createElement('span'); s.className = 'ti-state'; s.setAttribute('aria-hidden', 'true'); s.textContent = 'Couldn’t load the image. Retry'; btn.appendChild(s); }
    } else if (img.getAttribute('src') !== u) {
      btn?.querySelector('.ti-state')?.remove();
      if (btn?.dataset.label !== undefined) { btn.setAttribute('aria-label', btn.dataset.label); delete btn.dataset.label; }
      const meta = img.closest('.tool-image')?.querySelector('[data-ti-meta]');
      if (meta && !meta.textContent) img.addEventListener('load', () => { if (!meta.textContent) meta.textContent = imageMeta(img.naturalWidth, img.naturalHeight, toolImageBytes.get(img.dataset.toolImage)); }, { once: true });
      img.src = u;
    }
  });
}
export function showToolImages(root) { for (const img of root?.querySelectorAll?.('img[data-tool-image]') || []) showToolImage(img); }
// The thread's images are listed per part element and markup: a poll keeps most parts' elements, so it visits every image
// in document order, as a scan would, without walking the whole thread (tens of thousands of nodes) to find them.
const partImages = new WeakMap();
export function showThreadImages(el) {
  if (!el._nodes) return showToolImages(el);
  el._nodes.forEach((n, i) => {
    const h = el._parts[i][1];
    let c = partImages.get(n);
    if (c?.h !== h) partImages.set(n, c = { h, imgs: [...(n.querySelectorAll?.('img[data-tool-image]') || [])] });
    for (const img of c.imgs) showToolImage(img);
  });
}

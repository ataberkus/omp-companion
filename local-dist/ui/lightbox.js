// The image viewer.
import { imageHidden, imageMeta, showToolImage, toolImageBytes, toolImageUrl } from '../activity/images.js';
import { safeImg } from '../composer/images.js';
import { keyIs } from '../core/hotkeys.js';
import { S } from '../core/state.js';
import { openFile } from '../sessions/open-file.js';
import { toast } from './toast.js';

// Any chat, tool, queued or not-yet-sent image opens over the whole window, as large as fits and never enlarged past its
// own pixels. What the thread shows (a message's small preview) appears at once; the image itself replaces it once decoded:
// the stored copy the model got (a message's or queued message's ref, a tool image: /api/tool-image) or the composer's
// attachment. The <img> is laid out at its displayed size and only translated, never a scaled bitmap, so text stays sharp
// at every zoom; zoomed in to 4 screen pixels per image pixel and more it is drawn pixelated, each pixel crisp.
// Zoom: wheel or trackpad pinch toward the pointer, two-finger pinch and double tap/click toward the point, − % + (the %
// switches between fit and 1:1), keys + − 0 1 (with or without Ctrl/⌘). Zoomed, it pans by drag, one finger (with momentum),
// a trackpad's two-finger scroll or Shift+wheel, and the arrow keys; its edges stay inside the view. The images of one
// message, tool card, queued message or the composer strip page with ‹ ›, ←/→ (unzoomed), Home/End or a sideways swipe.
// Esc, a click or tap beside the image and (unzoomed) a downward swipe close it; a tap on the image hides the bars.
let lb = null;
const LB_MAX = 8, LB_STEP = 1.5;
const lbSvg = d => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const LB_ICON = {
  close: lbSvg('<path d="M6 6l12 12M18 6L6 18"/>'), prev: lbSvg('<path d="M15 5l-7 7 7 7"/>'), next: lbSvg('<path d="M9 5l7 7-7 7"/>'),
  out: lbSvg('<path d="M5 12h14"/>'), in: lbSvg('<path d="M5 12h14M12 5v14"/>'),
  copy: lbSvg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  download: lbSvg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'), open: lbSvg('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
};
const lbReduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const lbCanCopy = () => !!(navigator.clipboard?.write && window.ClipboardItem);
// The images opened together: those of the clicked one's message, tool card, queued message or composer strip that show.
function lbGallery(img) {
  const root = img.closest('.bubble, .tool-images, .queued-image, #imagePreview, .attach-preview');
  let list = root ? [...root.querySelectorAll('.msg-image-btn img, [data-lightbox] img')].filter(i => i.getAttribute('src')) : [];
  if (!list.includes(img)) list = [img];
  return { items: list.map(lbItem), index: list.indexOf(img) };
}
// One image: thumb (the element it opened from), src (shown first), and where its full-size copy comes from: fullId (a
// stored image), attach (a composer attachment's data) or src itself (a tool image's object URL); with the pixel size,
// byte size and name when known, and file (a tool image's source file, for Open file).
function lbItem(img) {
  const btn = img.closest('.msg-image-btn, [data-lightbox]'), d = btn?.dataset || {}, tool = img.dataset.toolImage;
  const attach = img.closest('#imagePreview, .attach-preview') ? S.attachments.find(a => a.view === S.view && a.image && a.name === img.alt) : null;
  return {
    thumb: img, src: img.currentSrc || img.src, fullId: d.full || '', attach: attach?.image || null,
    w: +d.w || (tool && +img.getAttribute('width')) || 0, h: +d.h || (tool && +img.getAttribute('height')) || 0,
    size: +d.size || (tool && toolImageBytes.get(tool)) || (attach ? Math.floor(attach.image.data.length * 3 / 4) : 0),
    name: tool || attach ? img.alt : '', mime: attach?.image.mimeType || '',
    file: img.closest('.tool-images')?.querySelector('[data-open-file]')?.dataset.openFile || '',
  };
}
function openLightbox(img) {
  if (!img || !safeImg(img.currentSrc || img.src)) return;
  const { items, index } = lbGallery(img), many = items.length > 1;
  const returnFocus = lb ? lb.returnFocus : document.activeElement;
  closeLightbox(true);
  const el = document.createElement('div');
  el.id = 'lightbox'; el.className = 'lightbox'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Image viewer');
  const lbBtn = (act, label, icon, text = '') => `<button type="button" class="lb-btn${text ? ' lb-has-label' : ''}" data-lb="${act}" aria-label="${label}" title="${label}">${icon}${text ? `<span class="lb-label">${text}</span>` : ''}</button>`;
  el.innerHTML = `<div class="lb-stage"><img class="lb-img" alt="" draggable="false"></div>`
    + `<div class="lb-top">${many ? '<span class="lb-count"></span>' : ''}<div class="lb-title"><span class="lb-name"></span><span class="lb-meta"></span></div>${lbBtn('close', 'Close (Esc)', LB_ICON.close)}</div>`
    + (many ? lbBtn('prev', 'Previous image (←)', LB_ICON.prev).replace('lb-btn', 'lb-btn lb-nav lb-prev') + lbBtn('next', 'Next image (→)', LB_ICON.next).replace('lb-btn', 'lb-btn lb-nav lb-next') : '')
    + `<div class="lb-bar"><div class="lb-group" role="group" aria-label="Zoom">${lbBtn('out', 'Zoom out (−)', LB_ICON.out)}<button type="button" class="lb-btn lb-pct" data-lb="toggle"></button>${lbBtn('in', 'Zoom in (+)', LB_ICON.in)}</div>`
    + `<div class="lb-group">${lbCanCopy() ? lbBtn('copy', 'Copy image', LB_ICON.copy, 'Copy') : ''}<a class="lb-btn lb-has-label" data-lb="download" aria-label="Download" title="Download">${LB_ICON.download}<span class="lb-label">Download</span></a>${lbBtn('open', 'Open file in editor', LB_ICON.open, 'Open file')}</div></div>`
    + '<p class="sr-only" aria-live="polite" data-lb-live></p>';
  document.body.appendChild(el);
  document.documentElement.classList.add('lb-open');
  const L = lb = { el, stage: el.querySelector('.lb-stage'), img: el.querySelector('.lb-img'), items, i: index, returnFocus, owned: [], ptrs: new Map(), s: 1, x: 0, y: 0, dx: 0, dy: 0, natW: 1, natH: 1, fit: 1, fill: 1, max: LB_MAX, v: null, anim: 0 };
  L.stage.addEventListener('pointerdown', lbDown);
  L.stage.addEventListener('pointermove', lbPtrMove);
  L.stage.addEventListener('pointerup', lbUp);
  L.stage.addEventListener('pointercancel', lbUp);
  L.stage.addEventListener('wheel', lbWheel, { passive: false });
  el.addEventListener('click', lbClick);
  el.addEventListener('gesturestart', e => e.preventDefault()); // iOS Safari: no page zoom under the viewer
  el.addEventListener('contextmenu', e => { if (e.target !== L.img) e.preventDefault(); });
  lbShow(index, 0, true);
  el.querySelector('[data-lb="close"]').focus({ preventScroll: true });
}
// The area the image fits in and stays within: the window less the bars (unless hidden) and, beside several images, the ‹ ›.
function lbView(L) {
  const r = L.stage.getBoundingClientRect(), bare = L.el.classList.contains('lb-bare');
  const pad = r.width < 600 ? 4 : 16, side = !bare && L.items.length > 1 && r.width >= 600 ? 72 : pad;
  const top = bare ? 0 : Math.max(0, L.el.querySelector('.lb-top').getBoundingClientRect().bottom - r.top);
  const bottom = bare ? 0 : Math.max(0, r.bottom - L.el.querySelector('.lb-bar').getBoundingClientRect().top);
  return { l: side, t: top + pad, w: Math.max(1, r.width - side * 2), h: Math.max(1, r.height - top - bottom - pad * 2), left: r.left, top: r.top, W: r.width, H: r.height };
}
function lbFit(L) {
  const v = L.v = lbView(L);
  L.fit = Math.min(v.w / L.natW, v.h / L.natH, 1);
  // Double tap/click target: fill the view's other side (a tall screenshot fills the width), at least twice the fit.
  L.max = Math.max(LB_MAX, L.fit);
  L.fill = Math.min(L.max, Math.max(L.fit * 2, Math.max(v.w / L.natW, v.h / L.natH)));
}
// Where the image's edge goes on one axis: centred while it fits, else kept covering the view (soft: overscroll at a third).
const lbAxis = (p, size, lo, len, soft) => {
  if (size <= len) return lo + (len - size) / 2;
  const min = lo + len - size;
  return p > lo ? (soft ? lo + (p - lo) / 3 : lo) : p < min ? (soft ? min - (min - p) / 3 : min) : p;
};
const lbCentered = (L, s) => ({ s, x: lbAxis(0, L.natW * s, L.v.l, L.v.w), y: lbAxis(0, L.natH * s, L.v.t, L.v.h) });
const lbZoomed = L => L.s > L.fit * 1.01;
function lbRender(L) {
  const dpr = window.devicePixelRatio || 1, px = n => Math.round(n * dpr) / dpr, st = L.img.style;
  st.width = L.natW * L.s + 'px'; st.height = L.natH * L.s + 'px';
  st.transform = `translate3d(${px(L.x + L.dx)}px,${px(L.y + L.dy)}px,0)`;
  L.el.classList.toggle('lb-zoomed', lbZoomed(L));
  L.el.classList.toggle('lb-pixels', L.s * dpr >= 4 && lbZoomed(L));
  const pct = Math.round(L.s * 100) + '%', b = L.el.querySelector('.lb-pct');
  if (b.textContent !== pct) b.textContent = pct;
  // The % button: from 1:1 back to fit (or, when 1:1 is the fit, to 200%); from anywhere else to 1:1.
  const label = `Zoom ${pct}: ${Math.abs(L.s - 1) >= .01 ? 'show actual size, 1:1 (1)' : L.fit >= .99 ? 'zoom to 200%' : 'fit to screen (0)'}`;
  if (b.getAttribute('aria-label') !== label) { b.setAttribute('aria-label', label); b.title = label; }
}
// Move (and zoom) to `to`, animated unless reduced motion is asked for; a full-size image that loaded meanwhile swaps in after.
function lbMoveTo(L, to, animate, done) {
  cancelAnimationFrame(L.anim);
  const target = { dx: 0, dy: 0, ...to };
  const finish = () => { L.anim = 0; done?.(); const p = L.pending; if (p && !L.ptrs.size) { L.pending = null; p(); } };
  if (!animate || lbReduced()) { Object.assign(L, target); lbRender(L); finish(); return; }
  const from = {}, t0 = performance.now(), ms = 220;
  for (const k in target) from[k] = L[k];
  const step = now => {
    if (lb !== L) return;
    const p = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - p, 3);
    for (const k in target) L[k] = from[k] + (target[k] - from[k]) * e;
    lbRender(L);
    if (p < 1) L.anim = requestAnimationFrame(step); else finish();
  };
  L.anim = requestAnimationFrame(step);
}
// Zoom to scale s keeping the point (cx, cy) of the view (default its centre) where it is, edges kept in view.
function lbZoom(L, s, cx, cy, animate) {
  s = Math.min(L.max, Math.max(L.fit, s));
  cx ??= L.v.l + L.v.w / 2; cy ??= L.v.t + L.v.h / 2;
  const k = s / L.s;
  lbMoveTo(L, { s, x: lbAxis(cx - (cx - L.x) * k, L.natW * s, L.v.l, L.v.w), y: lbAxis(cy - (cy - L.y) * k, L.natH * s, L.v.t, L.v.h) }, animate);
}
const lbToggleZoom = (L, cx, cy) => lbZoomed(L) ? lbZoom(L, L.fit, cx, cy, true) : lbZoom(L, L.fill, cx, cy, true);
function lbPan(L, dx, dy, animate) { lbMoveTo(L, { x: lbAxis(L.x + dx, L.natW * L.s, L.v.l, L.v.w), y: lbAxis(L.y + dy, L.natH * L.s, L.v.t, L.v.h) }, animate); }
const lbName = (L, it) => it.name || (L.items.length > 1 ? `Image ${L.items.indexOf(it) + 1}` : 'Image');
function lbFileName(L, it) {
  if (it.name && /\.\w{2,5}$/.test(it.name)) return it.name;
  const mime = it.mime || /^data:(image\/[\w+.-]+)/.exec(it.best || it.src)?.[1] || '', ext = it.fullId.split('.').pop() || IMAGE_EXT_OF[mime] || 'png';
  return `${(it.name || 'image').replace(/[\\/:*?"<>|]+/g, '-')}${L.items.length > 1 ? '-' + (L.items.indexOf(it) + 1) : ''}.${ext}`;
}
const IMAGE_EXT_OF = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
function lbMeta(L) {
  const it = L.items[L.i], w = it.pw || it.w || it.thumb.naturalWidth, h = it.ph || it.h || it.thumb.naturalHeight;
  const state = it.state === 'loading' ? 'Loading full size…' : it.state === 'gone' ? 'Preview only: the full image is no longer stored' : it.state === 'failed' ? 'Preview only: the full image could not load' : '';
  L.el.querySelector('.lb-name').textContent = lbName(L, it);
  L.el.querySelector('.lb-meta').textContent = [imageMeta(w, h, it.size), state].filter(Boolean).join(' · ');
  const count = L.el.querySelector('.lb-count'); if (count) count.textContent = `${L.i + 1} / ${L.items.length}`;
  const a = L.el.querySelector('[data-lb="download"]'); a.href = it.best || it.src; a.download = lbFileName(L, it);
  const open = L.el.querySelector('[data-lb="open"]'); open.hidden = !it.file; if (it.file) open.title = `Open ${it.file} in editor`;
}
// Show image i: fit, from the thumbnail it opened from (opening), else sliding in from dir; then its full size loads.
function lbShow(i, dir, opening) {
  const L = lb; if (!L) return;
  L.i = (i + L.items.length) % L.items.length;
  const it = L.items[L.i];
  cancelAnimationFrame(L.anim);
  L.img.src = it.best || it.src; L.img.alt = lbName(L, it);
  L.natW = it.pw || it.w || it.thumb.naturalWidth || 1; L.natH = it.ph || it.h || it.thumb.naturalHeight || 1;
  L.dx = L.dy = 0; L.el.style.removeProperty('--lb-fade');
  lbFit(L);
  const end = lbCentered(L, L.fit), r = opening && it.thumb.isConnected ? it.thumb.getBoundingClientRect() : null;
  if (r?.width && !lbReduced()) {
    const s0 = Math.min(r.width / L.natW, r.height / L.natH);
    Object.assign(L, { s: s0, x: r.left - L.v.left + (r.width - L.natW * s0) / 2, y: r.top - L.v.top + (r.height - L.natH * s0) / 2 });
    lbRender(L); lbMoveTo(L, end, true);
  } else if (dir && !lbReduced()) {
    Object.assign(L, end, { x: end.x + dir * 48 });
    L.img.classList.remove('lb-in'); void L.img.offsetWidth; L.img.classList.add('lb-in');
    lbRender(L); lbMoveTo(L, end, true);
  } else { Object.assign(L, end); lbRender(L); }
  lbMeta(L);
  if (!opening) { const live = L.el.querySelector('[data-lb-live]'); if (live) live.textContent = `${lbName(L, it)}, ${L.i + 1} of ${L.items.length}`; }
  lbLoadFull(L, it);
}
const lbNav = d => { const L = lb; if (L && !L.closing && L.items.length > 1) lbShow(L.i + d, d); };
// A copy of an object URL the lightbox owns (revoked on close): the thread's cache may revoke its own meanwhile.
async function lbOwn(L, blob) { const u = URL.createObjectURL(blob); L.owned.push(u); return u; }
async function lbLoadFull(L, it) {
  if (it.best || it.state === 'loading' || it.state === 'gone') return;
  let blob = null;
  if (it.fullId || it.attach || /^blob:/.test(it.src)) {
    it.state = 'loading'; lbMeta(L);
    try {
      if (it.attach) blob = await (await fetch(`data:${it.attach.mimeType};base64,${it.attach.data}`)).blob();
      else {
        const u = it.fullId ? await toolImageUrl(it.fullId) : it.src;
        if (u === 'gone') it.state = 'gone';
        else if (u) blob = await (await fetch(u)).blob();
      }
    } catch { blob = null; }
  }
  if (lb !== L) return;
  if (!blob) { if (it.state === 'loading') it.state = it.fullId ? 'failed' : ''; if (L.items[L.i] === it) lbMeta(L); return; }
  const url = await lbOwn(L, blob), probe = new Image();
  probe.src = url;
  try { await probe.decode(); } catch { }
  if (lb !== L) return;
  if (!probe.naturalWidth) { it.state = it.fullId ? 'failed' : ''; if (L.items[L.i] === it) lbMeta(L); return; }
  Object.assign(it, { best: url, state: '', pw: probe.naturalWidth, ph: probe.naturalHeight, size: blob.size, mime: blob.type || it.mime });
  if (L.items[L.i] !== it) return;
  const swap = () => {
    if (lb !== L || L.closing || L.items[L.i] !== it) return;
    // Same place and displayed size, now at the image's own resolution; at fit it fits again (the fit may grow).
    const wasFit = !lbZoomed(L), k = L.natW / it.pw;
    L.natW = it.pw; L.natH = it.ph; L.img.src = url; L.s *= k;
    lbFit(L);
    if (wasFit) Object.assign(L, lbCentered(L, L.fit));
    else Object.assign(L, { x: lbAxis(L.x, L.natW * L.s, L.v.l, L.v.w), y: lbAxis(L.y, L.natH * L.s, L.v.t, L.v.h) });
    lbRender(L); lbMeta(L);
  };
  if (L.ptrs.size || L.anim) L.pending = swap; else swap();
}
export function closeLightbox(instant) {
  const L = lb; if (!L || L.closing) { if (instant && L) lbRemove(L); return; }
  L.closing = true;
  cancelAnimationFrame(L.anim); clearTimeout(L.tapTimer);
  if (L.returnFocus?.isConnected) L.returnFocus.focus({ preventScroll: true });
  const it = L.items[L.i], r = it.thumb.isConnected ? it.thumb.getBoundingClientRect() : null;
  if (instant || lbReduced()) { lbRemove(L); return; }
  L.el.classList.add('lb-closing');
  const seen = r && r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && !imageHidden(it.thumb);
  if (seen) {
    const s = Math.min(r.width / L.natW, r.height / L.natH);
    lbMoveTo(L, { s, x: r.left - L.v.left + (r.width - L.natW * s) / 2, y: r.top - L.v.top + (r.height - L.natH * s) / 2 }, true, () => lbRemove(L));
  } else L.el.classList.add('lb-fadeout');
  setTimeout(() => lbRemove(L), 260);
}
function lbRemove(L) {
  if (L.removed) return;
  L.removed = true; cancelAnimationFrame(L.anim); clearTimeout(L.tapTimer);
  L.el.remove();
  for (const u of L.owned) URL.revokeObjectURL(u);
  if (lb === L) { lb = null; document.documentElement.classList.remove('lb-open'); }
}
function lbCopy(L) {
  const img = L.img, png = new Promise((resolve, reject) => {
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    c.toBlob(b => b ? resolve(b) : reject(new Error('the image could not be encoded')), 'image/png');
  });
  // The item holds a promise, so the write starts inside the click as Safari requires.
  navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => toast('Image copied'), e => toast(`Could not copy the image${e?.message ? ': ' + e.message : ''}.`, 'err'));
}
function lbClick(e) {
  const L = lb, act = e.target.closest?.('[data-lb]')?.dataset.lb;
  if (!L || L.closing || !act) return;
  if (act === 'download') return; // the link downloads; its href is the full image once loaded
  e.preventDefault();
  const it = L.items[L.i];
  if (act === 'close') closeLightbox();
  else if (act === 'prev') lbNav(-1);
  else if (act === 'next') lbNav(1);
  else if (act === 'in') lbZoom(L, L.s * LB_STEP, undefined, undefined, true);
  else if (act === 'out') lbZoom(L, L.s / LB_STEP, undefined, undefined, true);
  else if (act === 'toggle') lbZoom(L, Math.abs(L.s - 1) < .01 ? (L.fit >= .99 ? 2 : L.fit) : 1, undefined, undefined, true);
  else if (act === 'copy') lbCopy(L);
  else if (act === 'open' && it.file) { closeLightbox(); openFile(it.file, 0); }
}
function lbWheel(e) {
  const L = lb; if (!L || L.closing) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? L.v.h : 1, dx = e.deltaX * unit, dy = e.deltaY * unit;
  // A trackpad's two-finger scroll (sideways movement or fractional steps) or Shift+wheel pans; a mouse wheel, Ctrl/⌘+wheel
  // and a trackpad pinch (which browsers send as Ctrl+wheel) zoom toward the pointer.
  const scroll = !e.ctrlKey && !e.metaKey && (e.shiftKey || dx !== 0 || (e.deltaMode === 0 && dy % 1 !== 0));
  if (scroll) { if (lbZoomed(L)) lbPan(L, -(e.shiftKey && !dx ? dy : dx), e.shiftKey && !dx ? 0 : -dy); return; }
  const k = e.ctrlKey && Math.abs(dy) < 50 ? .01 : .002;
  lbZoom(L, L.s * Math.exp(-Math.max(-60, Math.min(60, dy)) * k), e.clientX - L.v.left, e.clientY - L.v.top);
}
function lbGesture(L, e) {
  const p = [...L.ptrs.values()];
  if (p.length >= 2) {
    const [a, b] = p;
    L.g = { mode: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - L.v.left, my: (a.y + b.y) / 2 - L.v.top, s0: L.s, x0: L.x, y0: L.y };
    L.g.cx = L.g.mx; L.g.cy = L.g.my;
  } else if (p.length) {
    L.g = { mode: '', x0: p[0].x, y0: p[0].y, ix: L.x, iy: L.y, t: performance.now(), type: e.pointerType, onImg: e.target === L.img, vx: 0, vy: 0, lt: performance.now(), lx: p[0].x, ly: p[0].y };
  }
}
function lbDown(e) {
  const L = lb; if (!L || L.closing || (e.pointerType === 'mouse' && e.button !== 0)) return;
  try { L.stage.setPointerCapture(e.pointerId); } catch { }
  L.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (L.anim) { cancelAnimationFrame(L.anim); L.anim = 0; }
  if (L.ptrs.size > 2) return;
  lbGesture(L, e);
}
function lbPtrMove(e) {
  const L = lb; if (!L?.g || L.closing || !L.ptrs.has(e.pointerId)) return;
  L.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const g = L.g, p = [...L.ptrs.values()];
  if (g.mode === 'pinch') {
    if (p.length < 2) return;
    const [a, b] = p, mx = (a.x + b.x) / 2 - L.v.left, my = (a.y + b.y) / 2 - L.v.top;
    let s = g.s0 * Math.hypot(a.x - b.x, a.y - b.y) / g.d0;
    if (s < L.fit) s = L.fit * Math.pow(s / L.fit, .4); else if (s > L.max) s = L.max * Math.pow(s / L.max, .4);
    Object.assign(L, { s, x: mx - (g.mx - g.x0) * s / g.s0, y: my - (g.my - g.y0) * s / g.s0 });
    g.cx = mx; g.cy = my;
    lbRender(L); return;
  }
  const dx = e.clientX - g.x0, dy = e.clientY - g.y0, now = performance.now();
  if (!g.mode) {
    if (Math.hypot(dx, dy) < 8) return;
    clearTimeout(L.tapTimer);
    g.mode = lbZoomed(L) ? 'pan' : g.type === 'mouse' ? 'none' : Math.abs(dx) > Math.abs(dy) ? (L.items.length > 1 ? 'swipe' : 'none') : dy > 0 ? 'dismiss' : 'none';
  }
  if (now > g.lt) { const k = 1 / Math.max(16, now - g.lt); g.vx = .7 * (e.clientX - g.lx) * k + .3 * g.vx; g.vy = .7 * (e.clientY - g.ly) * k + .3 * g.vy; }
  g.lt = now; g.lx = e.clientX; g.ly = e.clientY;
  if (g.mode === 'pan') { L.x = lbAxis(g.ix + dx, L.natW * L.s, L.v.l, L.v.w, true); L.y = lbAxis(g.iy + dy, L.natH * L.s, L.v.t, L.v.h, true); lbRender(L); }
  else if (g.mode === 'swipe') { L.dx = dx; lbRender(L); }
  else if (g.mode === 'dismiss') { L.dy = Math.max(0, dy); L.el.style.setProperty('--lb-fade', String(Math.max(.2, 1 - L.dy / 400))); lbRender(L); }
}
function lbUp(e) {
  const L = lb; if (!L || !L.ptrs.has(e.pointerId)) return;
  L.ptrs.delete(e.pointerId);
  const g = L.g;
  // One finger lifted from a pinch: the other pans on from where it is.
  if (L.ptrs.size) { if (g?.mode === 'pinch') { lbGesture(L, e); if (L.g) L.g.mode = 'pan'; } return; }
  L.g = null;
  if (!g || L.closing) return;
  const dx = e.clientX - g.x0, dy = e.clientY - g.y0, dt = performance.now() - g.t;
  if (e.type === 'pointercancel' || g.mode === 'pinch' || g.mode === 'none') lbZoom(L, L.s, g.cx, g.cy, true);
  else if (!g.mode) lbTap(L, e, g, dt);
  else if (g.mode === 'swipe') {
    if (Math.abs(dx) > Math.min(120, L.v.W / 4) || (Math.abs(g.vx) > .5 && Math.abs(dx) > 30)) lbNav(dx < 0 ? 1 : -1);
    else lbMoveTo(L, {}, true);
  } else if (g.mode === 'dismiss') {
    if (dy > 110 || (g.vy > .6 && dy > 40)) closeLightbox();
    else { L.el.style.removeProperty('--lb-fade'); lbMoveTo(L, {}, true); }
  } else if (g.mode === 'pan') {
    // A flick carries on for a moment, then stops at the edge.
    const fling = Math.hypot(g.vx, g.vy) > .3 && performance.now() - g.lt < 80 && !lbReduced() ? 220 : 0;
    lbMoveTo(L, { x: lbAxis(L.x + g.vx * fling, L.natW * L.s, L.v.l, L.v.w), y: lbAxis(L.y + g.vy * fling, L.natH * L.s, L.v.t, L.v.h) }, true);
  }
  // A full-size image that loaded during the gesture swaps in once nothing moves (lbMoveTo runs it when its animation ends).
  if (lb === L && !L.anim && !L.closing && L.pending) { const p = L.pending; L.pending = null; p(); }
}
// Double tap or double click: zoom in toward the point (or back to fit). A single tap or click beside the image closes;
// a single tap on it (touch) shows or hides the bars.
function lbTap(L, e, g, dt) {
  if (dt > 500) return;
  const now = performance.now(), last = L.lastTap, x = e.clientX - L.v.left, y = e.clientY - L.v.top;
  if (last && now - last.t < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
    L.lastTap = null; clearTimeout(L.tapTimer); lbToggleZoom(L, x, y); return;
  }
  L.lastTap = { t: now, x: e.clientX, y: e.clientY };
  // Closed after this tap's click event, so that click can't land on what lies under the viewer.
  if (!g.onImg) { setTimeout(() => { if (lb === L) closeLightbox(); }); return; }
  if (g.type !== 'mouse') L.tapTimer = setTimeout(() => { if (lb === L && !L.closing) { L.el.classList.toggle('lb-bare'); lbRelayout(L); } }, 320);
}
// After a resize or the bars showing/hiding: refit, keeping a zoomed image where it is.
function lbRelayout(L) {
  const fit = !lbZoomed(L);
  lbFit(L);
  if (fit) Object.assign(L, lbCentered(L, L.fit));
  else Object.assign(L, { s: Math.max(L.s, L.fit), x: lbAxis(L.x, L.natW * L.s, L.v.l, L.v.w), y: lbAxis(L.y, L.natH * L.s, L.v.t, L.v.h) });
  lbRender(L);
}
// Keys while it is open: true when one was handled.
function lbKey(e) {
  const L = lb; if (!L || L.closing || e.isComposing) return false;
  const mod = e.ctrlKey || e.metaKey, k = e.key, step = e.shiftKey ? 240 : 80;
  if (k === 'Escape') { closeLightbox(); return true; }
  if (mod && keyIs(e, 'c') && !String(getSelection?.() || '') && lbCanCopy()) { lbCopy(L); return true; }
  if (e.altKey || (mod && !['+', '=', '-', '_', '0'].includes(k))) return false;
  if (k === '+' || k === '=') lbZoom(L, L.s * LB_STEP, undefined, undefined, true);
  else if (k === '-' || k === '_') lbZoom(L, L.s / LB_STEP, undefined, undefined, true);
  else if (k === '0') lbZoom(L, L.fit, undefined, undefined, true);
  else if (k === '1') lbZoom(L, 1, undefined, undefined, true);
  else if (k === 'ArrowLeft' || k === 'ArrowRight') { if (lbZoomed(L)) lbPan(L, k === 'ArrowLeft' ? step : -step, 0, true); else lbNav(k === 'ArrowLeft' ? -1 : 1); }
  else if (k === 'ArrowUp' || k === 'ArrowDown') { if (!lbZoomed(L)) return false; lbPan(L, 0, k === 'ArrowUp' ? step : -step, true); }
  else if (k === 'PageUp' || k === 'PageDown') { if (lbZoomed(L)) lbPan(L, 0, (k === 'PageUp' ? 1 : -1) * L.v.h * .9, true); else lbNav(k === 'PageUp' ? -1 : 1); }
  else if ((k === 'Home' || k === 'End') && L.items.length > 1) lbShow(k === 'Home' ? 0 : L.items.length - 1, k === 'Home' ? -1 : 1);
  else return false;
  return true;
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initLightbox() {
  addEventListener('resize', () => { if (lb && !lb.closing) lbRelayout(lb); });
  document.addEventListener('click', e => {
    if (e.target.closest?.('#lightbox')) return; // its own controls (lbClick)
    const img = e.target.closest?.('.msg-image-btn, [data-lightbox]')?.querySelector('img') || e.target.closest?.('img.msg-image');
    if (!img) return;
    e.preventDefault(); e.stopPropagation();
    // A tool image still loading does nothing yet; one that failed to load is fetched again.
    if (img.dataset.toolImage && !img.getAttribute('src')) { if (img.dataset.state === 'failed') showToolImage(img, true); return; }
    openLightbox(img);
  }, true);
  // While it is open the app's own shortcuts stay off: keys it doesn't use go no further, except Tab (kept inside it below).
  document.addEventListener('keydown', e => {
    if (!lb) return;
    if (lbKey(e)) { e.preventDefault(); e.stopPropagation(); } else if (e.key !== 'Tab') e.stopPropagation();
  }, true);
}

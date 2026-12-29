// Other pointer events, context menus and folded groups.
import { showToolImages } from '../activity/images.js';
import { fillLazy, groupOpen, rowOpen } from '../activity/rows.js';
import { closeCtx, contextMenu, showContextMenu } from '../app/services.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { openTakeover } from '../engines/live.js';
import { pickerHi } from '../models/picker.js';
import { openItemTab } from '../sessions/model.js';
import { touched } from '../ui/dom-patch.js';

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initPointer() {
  // The read-only bar: Enter on it opens Take over, as its button does.
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.target?.closest?.('[data-clibar]')) { e.preventDefault(); openTakeover(); } });
  // The takeover dialog: Enter takes over when done (the only choice, if there is one), Shift+Enter now; Esc closes it as
  // any dialog. A focused button keeps its own Enter.
  document.addEventListener('keydown', e => {
    const m = $('#modal'); if (e.key !== 'Enter' || e.isComposing || !m?._takeover) return;
    if (e.target?.closest?.('button,textarea,input,select') && !(e.shiftKey && e.target.closest('[data-takeover-keys]'))) return;
    const keys = m.querySelector('[data-takeover-keys]'); if (!keys) return;
    const go = keys.querySelector(e.shiftKey ? '[data-act="takeoverGo"][data-when="now"]' : '[data-act="takeoverGo"]');
    if (go) { e.preventDefault(); go.click(); }
  });
  document.addEventListener('auxclick', e => {
    const item = e.button === 1 && e.target.closest('.item[data-key]');
    if (item && !e.target.closest('[data-archive],[data-pin],[data-wtdelete],[data-convdelete],[data-copycancel]')) { e.preventDefault(); openItemTab(item.dataset.key); }
  });
  document.addEventListener('contextmenu', e => {
    closeCtx();
    const item = e.target.closest('.item[data-key]');
    if (!item) return;
    e.preventDefault();
    const m = contextMenu(item, 'Conversation');
    const cd = item.closest('.item-row')?.querySelector('[data-convdelete]');
    m.innerHTML = `<button data-newtab="${esc(item.dataset.key)}">Open in new tab</button>` + (cd ? `<button class="danger" data-convdelete="${esc(cd.dataset.convdelete)}">Delete conversation…</button>` : '');
    showContextMenu(m, e.clientX || e.clientY ? { left: e.clientX, top: e.clientY } : item.getBoundingClientRect());
  });
  addEventListener('blur', closeCtx);
  addEventListener('resize', closeCtx);
  document.addEventListener('scroll', closeCtx, true);
  document.addEventListener('toggle', e => {
    const d = e.target;
    const remember = (map, key) => { if (!key) return; if (d.open === (d.dataset.def === '1')) map.delete(key); else map.set(key, d.open); };
    if (d.classList?.contains('activity')) remember(groupOpen, d.dataset.gid);
    else if (d.classList?.contains('row')) remember(rowOpen, d.dataset.rid);
    else if (d.classList?.contains('disk-group')) remember(S.disk.open, d.dataset.key);
    else if (d.hasAttribute?.('data-finished')) S.finishedOpen = d.open;
    else if (d.dataset?.remember) remember(rowOpen, d.dataset.remember);
    else if (d.tagName === 'DETAILS') { touched.add(d); const p = d.open && d.matches('.job-thought') && d.querySelector('pre'); if (p && !touched.has(p)) p.scrollTop = p.scrollHeight; }
    // After the open state is remembered: a lazy body whose builder is gone renders the view again, which must keep it open.
    if (d.open) { fillLazy(d); showToolImages(d); }
  }, true);
  // A resting pointer gets synthetic mouseovers when the list scrolls under it; only real pointer movement takes the highlight back.
  document.addEventListener('mousemove', e => { if (S.picker && (e.movementX || e.movementY)) S.picker.kbd = false; });
  document.addEventListener('mouseover', e => {
    const row = e.target.closest?.('#picker [data-pi]');
    // Touch browsers send a synthetic mouseover with each tap; there the tap itself moves the selection.
    if (!row || !S.picker || S.picker.kbd || S.picker.touch || +row.dataset.pi === S.picker.hi) return;
    pickerHi(+row.dataset.pi);
  });
}

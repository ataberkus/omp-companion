// Swiping a row on touch screens.
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { setArchived, setPinned } from '../sessions/marks.js';
import { items } from '../sessions/model.js';
import { hideLater } from './organize.js';

export let swipeEnd = 0;
// Touch swipe on a session row: right pins (or unpins), left archives (or restores); a long left swipe on a panel
// session removes it from the panel. Each has Undo in its toast. Vertical moves stay the list's scroll (pan-y), and
// the row slides over a label without changing the list's layout.
let swipe = null;
const SWIPE_ARM = 72;
const swipeReset = () => { if (!swipe) return; const { row } = swipe; row.classList.remove('swiping', 'left', 'armed', 'danger'); row.style.removeProperty('--sx'); row.removeAttribute('data-swipe'); swipe = null; };
const swipeDone = e => {
  if (!swipe) return;
  const { on, dx, key, action, it } = swipe;
  swipeReset();
  if (!on) return;
  swipeEnd = Date.now();
  if (e.type === 'pointercancel' || Math.abs(dx) < SWIPE_ARM || !action || !it) return;
  try { globalThis.navigator?.vibrate?.(8); } catch {}
  if (action === 'pin') setPinned(key, !it.pinned);
  else if (action === 'archive') setArchived(key, !it.archived);
  else hideLater(key);
};

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initSwipe() {
  $('#list')?.addEventListener?.('pointerdown', e => {
    if (e.pointerType !== 'touch' || S.groupDrag) return;
    const row = e.target.closest?.('.item-row'), item = row?.querySelector('.item[data-key]');
    if (!item || !e.target.closest('.item')) return;
    swipe = { row, key: item.dataset.key, x: e.clientX, y: e.clientY, dx: 0, on: false, w: row.offsetWidth || 300, action: '' };
  }, { passive: true });
  $('#list')?.addEventListener?.('pointermove', e => {
    if (!swipe || e.pointerType !== 'touch') return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; } // a scroll
      if (Math.abs(dx) < 12) return;
      swipe.on = true; swipe.row.classList.add('swiping');
      swipe.it = items().find(x => x.key === swipe.key);
    }
    const it = swipe.it, live = it && (it.status === 'running' || it.status === 'queued');
    const max = swipe.w * 0.85, x = Math.max(-max, Math.min(max * 0.6, dx));
    const far = x < 0 && -x > swipe.w * 0.6 && swipe.key.startsWith('s:') && !live;
    swipe.dx = x;
    swipe.action = x > 0 ? 'pin' : far ? 'hide' : live ? '' : 'archive';
    swipe.row.style.setProperty('--sx', Math.round(x) + 'px');
    swipe.row.dataset.swipe = x > 0 ? (it?.pinned ? 'Unpin' : 'Pin') : far ? 'Remove from panel' : live ? 'Running' : it?.archived ? 'Restore' : 'Archive';
    swipe.row.classList.toggle('left', x < 0);
    swipe.row.classList.toggle('armed', Math.abs(x) >= SWIPE_ARM && !!swipe.action);
    swipe.row.classList.toggle('danger', far);
  }, { passive: true });
  $('#list')?.addEventListener?.('pointerup', swipeDone);
  $('#list')?.addEventListener?.('pointercancel', swipeDone);
}

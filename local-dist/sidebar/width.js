// The sidebar's width, folding and drag handle.
import { main } from '../app/router.js';
import { $ } from '../core/format.js';

// Desktop: the sidebar folds away and comes back with its button in the top bar or the palette. Remembered on this device.
export const sideCollapsed = () => !!document.documentElement?.classList?.contains('side-collapsed');
export function setSideCollapsed(on) {
  document.documentElement?.classList?.toggle('side-collapsed', on);
  try { localStorage.setItem('omp-side-collapsed', on ? '1' : '0'); } catch {}
  document.querySelectorAll('[data-act="nav"]').forEach(b => b.setAttribute('aria-expanded', String(!on)));
  if (on) main()?.querySelector('[data-act="nav"]')?.focus(); else $('#search')?.focus();
}
// Sidebar width: drag the right edge (or focus it and press ←/→); double-click resets. Saved in this browser.
const SIDE_MIN = 220, SIDE_MAX = 520, SIDE_DEFAULT = 300;
function setSideWidth(w, save) {
  w = Math.round(Math.max(SIDE_MIN, Math.min(SIDE_MAX, w)));
  document.documentElement?.style?.setProperty('--side-w', w + 'px');
  $('#sideResize')?.setAttribute('aria-valuenow', String(w));
  if (save) try { localStorage.setItem('omp-side-w', String(w)); } catch {}
  return w;
}
const sideWidth = () => $('#sidebar')?.getBoundingClientRect?.().width || SIDE_DEFAULT;

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initWidth() {
  {
    const h = $('#sideResize');
    h?.setAttribute?.('aria-valuenow', String(Math.round(sideWidth())));
    h?.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault(); h.setPointerCapture(e.pointerId); h.classList.add('dragging');
      const left = $('#sidebar').getBoundingClientRect().left;
      const move = ev => setSideWidth(ev.clientX - left);
      const up = ev => { h.releasePointerCapture(ev.pointerId); h.classList.remove('dragging'); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); setSideWidth(ev.clientX - left, true); };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
    });
    h?.addEventListener('dblclick', () => setSideWidth(SIDE_DEFAULT, true));
    h?.addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setSideWidth(sideWidth() + (e.key === 'ArrowRight' ? 16 : -16), true); } });
  }
}

// Panels extensions draw like a terminal: ANSI output, keys and paste.
import { refresh } from '../app/sync.js';
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { current } from '../sessions/model.js';
import { toast } from '../ui/toast.js';

// The panel shows the component's terminal rows; focused, it takes keys as OMP's TUI would (legacy xterm encoding). The
// buttons and the text field send keys from touch screens.
export const PANEL_KEYS = { Esc: '\x1b', '↑': '\x1b[A', '↓': '\x1b[B', '←': '\x1b[D', '→': '\x1b[C', Tab: '\t', Enter: '\r', 'Ctrl+C': '\x03' };
export const customPanel = q => `<pre class="custom-panel" tabindex="0" data-uicustom="${esc(q.id)}" aria-label="Interactive panel: focus it and type to send keys">${sgrHtml(q.lines || [])}</pre>
      <div class="question-actions custom-keys">${Object.keys(PANEL_KEYS).map(k => `<button type="button" class="btn sm" data-uikeys="${esc(q.id)}" data-key="${esc(k)}">${esc(k)}</button>`).join('')}</div>
      <form class="custom-text" data-uitext="${esc(q.id)}"><input name="text" maxlength="5000" autocomplete="off" placeholder="Text to type into the panel" aria-label="Text to type into the panel"><button class="btn sm" type="submit">Type</button></form>`;
const XTERM16 = ['#1e1e1e', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];
function xterm256(n) {
  if (n < 16) return XTERM16[n];
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  const c = x => x ? 55 + x * 40 : 0; n -= 16;
  return `rgb(${c(Math.floor(n / 36))},${c(Math.floor(n / 6) % 6)},${c(n % 6)})`;
}
function sgrState(st, params) {
  const p = (params || '0').split(/[;:]/).map(Number); st = { ...st };
  for (let i = 0; i < p.length; i++) {
    const n = p[i];
    if (n === 0) st = {};
    else if (n === 1) st.b = 1; else if (n === 2) st.d = 1; else if (n === 3) st.i = 1; else if (n === 4) st.u = 1; else if (n === 7) st.inv = 1; else if (n === 9) st.s = 1;
    else if (n === 22) { delete st.b; delete st.d; } else if (n === 23) delete st.i; else if (n === 24) delete st.u; else if (n === 27) delete st.inv; else if (n === 29) delete st.s;
    else if (n >= 30 && n <= 37) st.fg = XTERM16[n - 30]; else if (n >= 90 && n <= 97) st.fg = XTERM16[n - 82]; else if (n === 39) delete st.fg;
    else if (n >= 40 && n <= 47) st.bg = XTERM16[n - 40]; else if (n >= 100 && n <= 107) st.bg = XTERM16[n - 92]; else if (n === 49) delete st.bg;
    else if (n === 38 || n === 48) {
      const k = n === 38 ? 'fg' : 'bg';
      if (p[i + 1] === 5) { st[k] = xterm256(p[i + 2] || 0); i += 2; }
      else if (p[i + 1] === 2) { st[k] = `rgb(${p[i + 2] || 0},${p[i + 3] || 0},${p[i + 4] || 0})`; i += 4; }
    }
  }
  return st;
}
function sgrCss(st) {
  let fg = st.fg, bg = st.bg;
  if (st.inv) [fg, bg] = [bg || 'var(--bg)', fg || 'var(--fg)'];
  return [fg && `color:${fg}`, bg && `background:${bg}`, st.b && 'font-weight:700', st.d && 'opacity:.6', st.i && 'font-style:italic', (st.u || st.s) && `text-decoration:${[st.u && 'underline', st.s && 'line-through'].filter(Boolean).join(' ')}`].filter(Boolean).join(';');
}
function sgrHtml(lines) {
  return lines.map(line => {
    const parts = String(line).split(/\x1b\[([0-9;:]*)m/);
    let st = {}, out = '';
    parts.forEach((part, i) => {
      if (i % 2) { st = sgrState(st, part); return; }
      if (!part) return;
      const css = sgrCss(st);
      out += css ? `<span style="${css}">${esc(part)}</span>` : esc(part);
    });
    return out;
  }).join('\n');
}
const CSI_KEYS = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
const SS3_KEYS = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' };
const TILDE_KEYS = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
// A browser key as the bytes a terminal sends for it; null leaves the key to the browser.
function termKey(e) {
  const mod = 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0), alt = e.altKey ? '\x1b' : '';
  if (CSI_KEYS[e.key]) return mod > 1 ? `\x1b[1;${mod}${CSI_KEYS[e.key]}` : `\x1b[${CSI_KEYS[e.key]}`;
  if (SS3_KEYS[e.key]) return mod > 1 ? `\x1b[1;${mod}${SS3_KEYS[e.key]}` : `\x1bO${SS3_KEYS[e.key]}`;
  if (TILDE_KEYS[e.key]) return mod > 1 ? `\x1b[${TILDE_KEYS[e.key]};${mod}~` : `\x1b[${TILDE_KEYS[e.key]}~`;
  if (e.key === 'Enter') return alt + '\r';
  if (e.key === 'Tab') return e.shiftKey ? '\x1b[Z' : alt + '\t';
  if (e.key === 'Backspace') return alt + (e.ctrlKey ? '\x08' : '\x7f');
  if (e.key === 'Escape') return '\x1b';
  if ([...e.key].length !== 1) return null;
  if (e.getModifierState?.('AltGraph')) return e.key; // AltGr reports Ctrl+Alt on Windows: it types a character
  if (e.ctrlKey) {
    const k = e.key.toLowerCase();
    if (k === 'v') return null; // the browser pastes; the paste handler sends it bracketed
    if (k === ' ' || k === '@' || k === '2') return alt + '\x00';
    return /^[a-z[\\\]^_]$/.test(k) ? alt + String.fromCharCode(k.charCodeAt(0) & 31) : null;
  }
  return alt + e.key;
}
// Keys go out in order; keys typed while one request is in flight follow together in the next.
const panelKeys = { id: null, keys: [], busy: false };
export function panelInput(id, ...keys) {
  if (panelKeys.id !== id) { panelKeys.id = id; panelKeys.keys = []; }
  panelKeys.keys.push(...keys.filter(Boolean));
  if (!panelKeys.busy) void flushPanel();
}
async function flushPanel() {
  panelKeys.busy = true;
  try {
    while (panelKeys.keys.length) {
      const c = current(), id = panelKeys.id, input = panelKeys.keys.splice(0, 500);
      if (c.kind !== 'session') { panelKeys.keys = []; break; }
      try { await api(`/sessions/${c.id}/command?lean=1`, { type: 'answer', id, input }); }
      catch (e) { toast(e.message, 'err'); panelKeys.keys = []; }
    }
  } finally { panelKeys.busy = false; }
  await refresh();
}
// The panel's size in cells is the terminal the component draws on: the panel's width and the height it may grow to, over
// the cell of its monospace font. Sent when a panel opens and once the window settles after a resize (the bridge clamps it).
export const panelSent = new Map(); // panel id → size last sent
let cellCanvas;
function panelCells(pre) {
  const cs = getComputedStyle(pre), ctx = (cellCanvas ??= document.createElement('canvas')).getContext('2d');
  ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
  const cellW = ctx.measureText('M'.repeat(20)).width / 20, cellH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.35;
  const maxH = parseFloat(cs.maxHeight), padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  if (!cellW || !cellH || !pre.clientWidth) return null;
  return { columns: Math.floor((pre.clientWidth - padX) / cellW), rows: Math.floor(((Number.isFinite(maxH) ? maxH : 460) - padY) / cellH) };
}
export function sizePanels() {
  const c = current();
  if (c.kind !== 'session') return;
  for (const pre of document.querySelectorAll('[data-uicustom]')) {
    const id = pre.dataset.uicustom, size = panelCells(pre);
    if (!size || size.columns < 1 || size.rows < 1) continue;
    const key = `${size.columns}x${size.rows}`;
    if (panelSent.get(id) === key) continue;
    panelSent.set(id, key);
    api(`/sessions/${c.id}/command?lean=1`, { type: 'answer', id, resize: size }).then(() => refresh(), e => { panelSent.delete(id); if (!/no longer pending/.test(e.message)) toast(e.message, 'err'); });
  }
}
let panelResizeTimer;

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initCustomPanel() {
  window.addEventListener('resize', () => { clearTimeout(panelResizeTimer); panelResizeTimer = setTimeout(sizePanels, 200); });
  // A focused custom panel takes every key a terminal would get (no app shortcuts meanwhile); pastes go bracketed.
  document.addEventListener('keydown', e => {
    const panel = e.target.closest?.('[data-uicustom]');
    if (!panel || e.isComposing || e.metaKey) return;
    const key = termKey(e);
    if (key === null) return;
    e.preventDefault(); e.stopPropagation();
    panelInput(panel.dataset.uicustom, key);
  }, true);
  document.addEventListener('paste', e => {
    const panel = e.target.closest?.('[data-uicustom]'), text = e.clipboardData?.getData('text/plain');
    if (!panel || !text) return;
    e.preventDefault();
    panelInput(panel.dataset.uicustom, `\x1b[200~${text.slice(0, 19000)}\x1b[201~`);
  }, true);
}

// Settings › Keyboard shortcuts.
import { esc } from '../core/format.js';
import { HOTKEYS, hotkeys } from '../core/hotkeys.js';
import { S } from '../core/state.js';
import { renderSettings, settingsQuery } from './page.js';
import { toast } from '../ui/toast.js';

export function hotkeysSection() {
  const q = settingsQuery(), h = hotkeys();
  const rows = HOTKEYS.filter(([a, label, desc]) => !q.length || q.every(w => ('hotkeys keyboard shortcuts ' + label + ' ' + desc + ' ' + h[a]).toLowerCase().includes(w))).filter(([a, , , def]) => !S.set.changed || h[a] !== def);
  if (!rows.length) return '';
  return `<section class="set-group" id="sg-hotkeys"><h2>Hotkeys <small>composer, while OMP is working · saved in this browser</small></h2><p class="set-desc">Comma-separated, e.g. <code>Ctrl+Enter, Alt+Q</code>. Modifiers: Ctrl, Alt, Shift, Meta/Cmd. Keys: a letter, digit, Enter, Space, Tab, Up/Down/Left/Right, Esc or F1–F12. Leave empty to turn off. Plain Enter always steers. Some browsers keep Ctrl+Q or Cmd+Q for themselves.</p>`
    + rows.map(([a, label, desc, def]) => `<div class="set-row ${h[a] !== def ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="hk-${a}-name">${esc(label)}${h[a] !== def ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">${esc(desc)}</div>${h[a] !== def ? `<div class="set-def">Default: <code>${esc(def || 'none')}</code></div>` : ''}</div>
        <div class="set-ctl"><input data-hotkey="${a}" aria-labelledby="hk-${a}-name" value="${esc(h[a])}" placeholder="None" spellcheck="false" autocomplete="off">${h[a] !== def ? `<button class="btn sm ghost" data-hotkeyreset="${a}" aria-label="Reset ${esc(label)} hotkey">Reset</button>` : ''}</div></div>`).join('') + '</section>';
}
export function saveHotkey(action, value) {
  try { localStorage.setItem('omp-hotkeys', JSON.stringify({ ...hotkeys(), [action]: value })); } catch {}
  renderSettings(); toast('Saved hotkeys');
}

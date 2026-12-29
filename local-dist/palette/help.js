// The keyboard shortcuts sheet.
import { modal } from '../app/services.js';
import { $, esc } from '../core/format.js';
import { HOTKEYS, hotkeys } from '../core/hotkeys.js';
import { kbdHtml } from './palette.js';

// ?: every keyboard shortcut on one sheet, the composer's own (Settings › Hotkeys) included as they are set.
export function openHelp() {
  const h = hotkeys();
  const sec = (title, rows) => `<section class="keys-sec"><h4>${title}</h4><dl class="keys">${rows.filter(r => r[1]).map(([what, keys]) => `<dt>${esc(what)}</dt><dd>${kbdHtml(keys)}</dd>`).join('')}</dl></section>`;
  modal('Keyboard shortcuts', sec('Anywhere', [
    ['Search sessions', 'Ctrl+K, /'],
    ['Commands and workspaces, from the search', 'Ctrl+K'],
    ['New session', 'Alt+N'],
    ['Next / previous session that needs you', 'Alt+J, Alt+K'],
    ['Answer the question above the message box', '1, 2, 3'],
    ['Close a menu or dialog, clear the search', 'Esc'],
    ['This sheet', '?'],
  ]) + sec('In a session', [
    ['Previous / next prompt in the thread', 'Alt+↑, Alt+↓'],
    ['Plan mode on or off', 'Alt+Shift+P'],
    ['Start or end live voice on the companion computer', 'Alt+Shift+L'],
    ['Live controls focused: mute, microphone, speaker, end call', 'Space, I, O, Esc'],
  ]) + sec('Message box', [
    ['Send (steers a running turn)', 'Enter'],
    ['New line', 'Shift+Enter'],
    ...HOTKEYS.map(([a, label]) => [label, h[a]]),
    ['Next / previous model role', 'Ctrl+P, Ctrl+Shift+P'],
    ['Enhance the draft', 'Ctrl+Shift+E'],
    ['Take the suggested completion', 'Tab'],
    ['Claude Code permission mode', 'Shift+Tab'],
  ]) + `<p class="muted" style="margin:14px 0 0;font-size:12px">Change the message box keys in <a href="#/settings" data-modal-close>Settings › Hotkeys</a>.</p>`);
  $('#modal')?.classList.add('help-sheet');
}

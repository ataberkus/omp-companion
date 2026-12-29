// Keyboard shortcuts the user can change.

// Composer hotkeys while OMP works, saved in this browser. Values are comma-separated combos like "Ctrl+Enter, Alt+Q".
export const HOTKEYS = [['follow_up', 'Queue', 'Send after OMP finishes', 'Ctrl+Enter, Alt+Enter, Ctrl+Q'], ['interrupt', 'Stop & send', 'Stop the current turn and send this instead', '']];
export const hotkeys = () => { let saved = {}; try { saved = JSON.parse(localStorage.getItem('omp-hotkeys') || '{}'); } catch {} return Object.fromEntries(HOTKEYS.map(([a, , , def]) => [a, typeof saved[a] === 'string' ? saved[a] : def])); };
export const hotkeyList = a => hotkeys()[a].split(',').map(s => s.trim()).filter(Boolean);
// Unknown modifier names or combos without Ctrl/Alt/Meta are rejected, so a typo can't hijack Enter or plain typing.
const MODS = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', meta: 'meta', cmd: 'meta', command: 'meta', win: 'meta' };
// Key names: a letter, digit, F1–F12, punctuation or a named key; Space, Up, Down, Esc and friends map to the browser's names.
const KEY_ALIAS = { space: ' ', spacebar: ' ', up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', esc: 'escape', return: 'enter', del: 'delete', ins: 'insert', pgup: 'pageup', pgdn: 'pagedown' };
const NAMED_KEYS = new Set([' ', 'enter', 'tab', 'escape', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']);
const keyName = k => { k = KEY_ALIAS[k] || k; return /^[a-z0-9]$|^f([1-9]|1[0-2])$|^[-=[\]\\;',./`]$/.test(k) || NAMED_KEYS.has(k) ? k : null; };
export const normCombo = s => { const p = s.toLowerCase().split('+').map(x => x.trim()), key = keyName(p.pop() || ''); if (!key || p.some(x => !MODS[x])) return null; const m = new Set(p.map(x => MODS[x])); return m.has('ctrl') || m.has('alt') || m.has('meta') ? [...['ctrl', 'alt', 'shift', 'meta'].filter(x => m.has(x)), key].join('+') : null; };
// The dashboard's own shortcuts always win, so they can't be saved as composer hotkeys.
export const RESERVED_KEYS = new Set(['ctrl+p', 'ctrl+shift+p', 'meta+p', 'meta+shift+p', 'alt+shift+p', 'alt+shift+l', 'alt+arrowup', 'alt+arrowdown', 'alt+n', 'alt+shift+n', 'ctrl+shift+e', 'meta+shift+e', 'ctrl+k', 'meta+k', 'alt+j', 'alt+k']);
// The typed character wins when it is an ASCII letter or digit (AZERTY Ctrl+A stays select-all); otherwise fall back to
// the physical key, so Option+Q on a Mac ('œ'), Cyrillic layouts and Shift+1 ('!') still match.
const keyChar = e => { const k = e.key.toLowerCase(); return /^[a-z0-9]$/.test(k) ? k : /^(?:Key|Digit)(.)$/.exec(e.code || '')?.[1].toLowerCase() || k; };
export const hotkeyAction = e => {
  const c = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'meta', keyChar(e)].filter(Boolean).join('+');
  return HOTKEYS.map(h => h[0]).find(a => hotkeyList(a).some(s => normCombo(s) === c));
};
export const hotkeyHint = (a, verb) => { const k = hotkeyList(a); return k.length ? ` · ${k.join(', ')} ${verb}` : ''; };

export const keyIs = (e, k) => keyChar(e) === k;

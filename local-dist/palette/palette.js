// The command palette.
import { closeModal, modal } from '../app/services.js';
import { homeVoice, voiceAction, voiceSession } from '../composer/voice.js';
import { phone } from '../core/device.js';
import { $, ago, esc, norm } from '../core/format.js';
import { S } from '../core/state.js';
import { newSession } from '../home/new-session.js';
import { rowState } from '../inbox/inbox.js';
import { openHelp } from './help.js';
import { items, openItem } from '../sessions/model.js';
import { THEMES, density, setDensity, setTheme, theme } from '../settings/appearance.js';
import { stepAttention } from '../sidebar/attention.js';
import { setEngineFilter, setFilter, setGroupBy } from '../sidebar/organize.js';
import { setSideCollapsed, sideCollapsed } from '../sidebar/width.js';
import { midPath } from '../thread/context-meta.js';
import { ICON_PLUS, inboxIcons } from '../ui/icons.js';
import { toast } from '../ui/toast.js';

// Ctrl/⌘+K again: the command palette. Jump to a session, start one in a workspace, or run a command (filters, pages, theme,
// density, sidebar) by typing part of its name; a leading > lists commands only.
const ICON_CMD = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l4 4-4 4M12 16h7"/></svg>';
export const MOD = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') ? '⌘' : 'Ctrl';
function paletteActions() {
  const go = h => () => { location.hash = h; };
  const on = (cur, v) => cur === v ? 'current' : '';
  const voice = voiceSession();
  return [
    { label: 'New session', keywords: 'start create launch', kbd: 'Alt+N', run: () => newSession() },
    ...(voice ? [{ label: voice._live ? 'End live voice call' : 'Start live voice on the companion computer', keywords: '/live call microphone speaker', kbd: 'Alt+Shift+L', run: () => voiceAction(voice._live ? 'stop' : 'start') }] : []),
    ...(homeVoice() ? [{ label: 'Start live voice on the companion computer', keywords: '/live call microphone speaker', kbd: 'Alt+Shift+L', run: () => voiceAction('start') }] : []),
    ...(voice?._live ? [{ label: voice._live.muted ? 'Unmute live microphone' : 'Mute live microphone', keywords: '/live call audio', run: () => voiceAction(voice._live.muted ? 'unmute' : 'mute') }] : []),
    { label: 'Next session that needs you', keywords: 'attention waiting review jump', kbd: 'Alt+J', run: () => stepAttention(1) },
    { label: 'Open inbox', keywords: 'session activity needs you working review', run: go('#/inbox') },
    { label: 'Show all sessions', keywords: 'filter all', hint: on(S.filter, 'all'), run: () => setFilter('all') },
    { label: 'Show active sessions', keywords: 'filter active working review', hint: on(S.filter, 'active'), run: () => setFilter('active') },
    { label: 'Show sessions in the panel', keywords: 'filter panel', hint: on(S.filter, 'panel'), run: () => setFilter('panel') },
    { label: 'Show archived sessions', keywords: 'filter archived archive', hint: on(S.filter, 'archived'), run: () => setFilter('archived') },
    { label: 'Engine: all', keywords: 'filter engine omp claude code both', hint: on(S.engineFilter || 'all', 'all'), run: () => setEngineFilter('all') },
    { label: 'Engine: OMP only', keywords: 'filter engine omp', hint: on(S.engineFilter, 'omp'), run: () => setEngineFilter('omp') },
    { label: 'Engine: Claude Code only', keywords: 'filter engine claude code', hint: on(S.engineFilter, 'claude'), run: () => setEngineFilter('claude') },
    { label: 'Engine: Antigravity CLI only', keywords: 'filter engine agy antigravity', hint: on(S.engineFilter, 'agy'), run: () => setEngineFilter('agy') },
    { label: 'Engine: Codex CLI only', keywords: 'filter engine codex openai gpt', hint: on(S.engineFilter, 'codex'), run: () => setEngineFilter('codex') },
    { label: 'Group sessions by status', keywords: 'group by time status', hint: on(S.groupBy, 'time'), run: () => setGroupBy('time') },
    { label: 'Group sessions by project', keywords: 'group by project workspace folder', hint: on(S.groupBy, 'project'), run: () => setGroupBy('project') },
    { label: 'Open Settings', keywords: 'preferences config page', run: go('#/settings') },
    { label: 'Open Tools', keywords: 'commit worktree stats share skills plugins page', run: go('#/tools') },
    { label: 'Open Spend', keywords: 'cost money usage dollars page', run: go('#/spend') },
    { label: 'Open Screen', keywords: 'remote desktop control page', run: go('#/screen') },
    { label: `Density: ${density()}, switch to ${density() === 'compact' ? 'comfortable' : 'compact'}`, keywords: 'density compact comfortable spacing rows', run: () => setDensity(density() === 'compact' ? 'comfortable' : 'compact') },
    ...(phone() ? [] : [{ label: sideCollapsed() ? 'Show sidebar' : 'Hide sidebar', keywords: 'sidebar collapse expand toggle fold', run: () => setSideCollapsed(!sideCollapsed()) }]),
    { label: 'Keyboard shortcuts', keywords: 'help keys hotkeys', kbd: '?', run: openHelp },
    ...Object.entries(THEMES).map(([id, t]) => ({ label: `Theme: ${t.label}`, keywords: `theme appearance color ${t.scheme || 'device'}`, hint: on(theme, id), run: () => { setTheme(id); toast(`Theme: ${t.label}`); } })),
  ];
}
function switcherRows(query) {
  const cmdOnly = query.trimStart().startsWith('>'), words = query.replace(/^\s*>/, '').toLowerCase().split(/\s+/).filter(Boolean), hit = s => words.every(w => s.includes(w));
  const acts = paletteActions().filter(a => hit((a.label + ' ' + a.keywords).toLowerCase())).slice(0, words.length || cmdOnly ? 20 : 6).map(a => ({ a }));
  if (cmdOnly) return acts;
  const all = items(), ws = new Map();
  for (const p of S.store?.projects || []) if (!p.hidden) ws.set(norm(p.path), { cwd: p.path, folder: p.name, color: p.color });
  for (const it of all) if (!ws.has(norm(it.cwd)) && !it.hiddenWs) ws.set(norm(it.cwd), { cwd: it.cwd, folder: it.folder, color: it.color });
  const sessions = all.filter(it => (!(it.archived || it.hiddenWs) || it.needsReview || it.working) && hit(it.text + ' ' + it.folder.toLowerCase())).slice(0, words.length ? 12 : 8).map(it => ({ it }));
  const folders = [...ws.values()].filter(w => hit((w.folder + ' ' + w.cwd).toLowerCase())).slice(0, words.length ? 6 : 4).map(w => ({ w }));
  return words.length ? [...sessions, ...acts, ...folders] : [...sessions, ...folders, ...acts];
}
export function openSwitcher(prefix = '') {
  modal('Go to', `<input id="swInput" class="sw-input" placeholder="Search sessions, workspaces and commands…" aria-label="Search sessions, workspaces and commands" role="combobox" aria-controls="swList" aria-expanded="true" aria-autocomplete="list" autocomplete="off" spellcheck="false"><div id="swList" class="sw-list" role="listbox" aria-label="Results"></div><div class="sw-foot"><kbd>↑</kbd><kbd>↓</kbd> select, <kbd>Enter</kbd> open, <kbd>&gt;</kbd> commands only, <kbd>Esc</kbd> close</div>`);
  const m = $('#modal');
  if (!m) return;
  m.classList.add('switcher'); m._switcher = { hi: 0, rows: [] };
  const input = $('#swInput'); if (prefix) input.value = prefix;
  renderSwitcher();
  input.focus();
}
export const kbdHtml = combo => combo.split(/\s*,\s*/).map(c => c.split('+').map(k => `<kbd>${esc(k === 'Ctrl' ? MOD : k)}</kbd>`).join('')).join(' ');
export function renderSwitcher() {
  const m = $('#modal'), sw = m?._switcher, input = $('#swInput');
  if (!sw || !input) return;
  sw.rows = switcherRows(input.value); sw.hi = Math.max(0, Math.min(sw.hi, sw.rows.length - 1));
  let last = '';
  $('#swList').innerHTML = sw.rows.map((r, i) => {
    const kind = r.a ? 'Commands' : r.it ? 'Sessions' : 'New session in a workspace', head = kind !== last ? `<div class="sw-label" role="presentation">${kind}</div>` : '';
    last = kind;
    return head + `<button type="button" class="sw-row${i === sw.hi ? ' hi' : ''}" role="option" id="sw-${i}" aria-selected="${i === sw.hi}" data-swi="${i}" tabindex="-1">${r.a
      ? `<span class="sw-act" aria-hidden="true">${ICON_CMD}</span><span class="sw-t">${esc(r.a.label)}</span><span class="sw-hint">${r.a.hint ? esc(r.a.hint) : ''}</span><span>${r.a.kbd ? kbdHtml(r.a.kbd) : ''}</span>`
      : r.it
      ? `<span class="row-state ${rowState(r.it)}">${inboxIcons[rowState(r.it)]}</span><span class="sw-t">${esc(r.it.title)}</span><span class="sw-ws" style="--pc:${esc(r.it.color)}">${esc(r.it.folder)}</span><span class="sw-ago">${esc(ago(r.it.at))}</span>`
      : `<span class="sw-plus" aria-hidden="true">${ICON_PLUS}</span><span class="sw-t">New session in <b>${esc(r.w.folder)}</b></span><span class="sw-ws sw-path" style="--pc:${esc(r.w.color)}" title="${esc(r.w.cwd)}">${esc(midPath(r.w.cwd))}</span><span></span>`}</button>`;
  }).join('') || '<div class="sw-empty">No session, workspace or command matches.</div>';
  input.setAttribute('aria-activedescendant', sw.rows.length ? 'sw-' + sw.hi : '');
  $('#sw-' + sw.hi)?.scrollIntoView({ block: 'nearest' });
}
export function pickSwitcher(i) {
  const r = $('#modal')?._switcher?.rows[i];
  if (!r) return;
  closeModal();
  if (r.a) r.a.run(); else if (r.it) openItem(r.it.key); else newSession(r.w.cwd);
}

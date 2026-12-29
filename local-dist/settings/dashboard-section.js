// Settings › Dashboard.
import { isDesktop } from '../app/attention.js';
import { pushSettings, tasksUI } from '../app/services.js';
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { current } from '../sessions/model.js';
import { THEMES, THEME_GROUPS, density, theme } from './appearance.js';
import { renderSettings, rowShown } from './page.js';
import { toast } from '../ui/toast.js';

// Notifications (this browser's permission) and the editor "Open in editor" uses (saved by the companion).
const EDITOR_LABELS = [['auto', 'Automatic (first found: VS Code, Cursor, Windsurf)'], ['vscode', 'VS Code'], ['vscode-insiders', 'VS Code Insiders'], ['cursor', 'Cursor'], ['windsurf', 'Windsurf'], ['reveal', 'Show in folder']];
export function dashboardSection() {
  const ed = S.store?.editor || 'auto';
  const perm = isDesktop ? 'desktop' : typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
  const state = { desktop: 'The desktop app shows Windows notifications while its window is in the background.', unsupported: 'This browser has no notifications here (plain-HTTP LAN pages are not allowed to show them).', granted: 'On: this browser notifies you while the tab is in the background or shows another session.', denied: 'Blocked in this browser’s site settings. Allow notifications for this page there to turn them on.', default: 'Off: allow them to be told when a session finishes, fails or asks a question.' }[perm];
  const rows = [
    rowShown('dashboard Notifications desktop alerts tab title badge sessions waiting ' + state, false) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="dash-notify-name">Notifications</div><div class="set-desc">${esc(state)} The tab title always counts sessions waiting for you, e.g. <code>(2) OMP Control Room</code>.</div></div>
        <div class="set-ctl">${perm === 'default' ? '<button class="btn sm" data-act="notifyEnable" aria-describedby="dash-notify-name">Allow notifications</button>' : `<span class="muted">${perm === 'granted' ? 'On' : perm === 'desktop' ? 'Desktop app' : perm === 'denied' ? 'Blocked' : 'Unavailable'}</span>`}</div></div>` : '',
    rowShown('dashboard Open in editor vscode cursor windsurf reveal show in folder file manager links diffs ' + EDITOR_LABELS.map(e => e[1]).join(' '), ed !== 'auto') ? `<div class="set-row ${ed !== 'auto' ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="dash-editor-name">Open in editor${ed !== 'auto' ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">Where file links in diffs and tool calls open, on the computer running the companion. Editors open through their <code>vscode://</code>-style links; Show in folder selects the file in the file manager.</div>${ed !== 'auto' ? '<div class="set-def">Default: <code>Automatic</code></div>' : ''}</div>
        <div class="set-ctl"><select data-editor aria-labelledby="dash-editor-name">${EDITOR_LABELS.map(([v, t]) => `<option value="${v}" ${v === ed ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div></div>` : '',
    rowShown('dashboard Theme appearance color light dark this device ' + Object.values(THEMES).map(t => t.label).join(' '), theme !== 'system') ? `<div class="set-row ${theme !== 'system' ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="dash-theme-name">Theme${theme !== 'system' ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">The colors of this app. System matches your device. Theme, in the menu at the bottom of the sidebar, shows a preview of each. Saved on this device.</div>${theme !== 'system' ? '<div class="set-def">Default: <code>System</code></div>' : ''}</div>
        <div class="set-ctl"><select data-theme-select aria-labelledby="dash-theme-name"><option value="system" ${theme === 'system' ? 'selected' : ''}>System</option>${THEME_GROUPS.map(([label, ids]) => `<optgroup label="${label}">${ids.map(id => `<option value="${id}" ${theme === id ? 'selected' : ''}>${THEMES[id].label}</option>`).join('')}</optgroup>`).join('')}</select></div></div>` : '',
    rowShown('dashboard Density compact comfortable rows spacing layout this device', density() !== 'compact') ? `<div class="set-row ${density() !== 'compact' ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="dash-density-name">Density${density() !== 'compact' ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">How tightly session rows, bars and settings rows are spaced. Saved on this device.</div>${density() !== 'compact' ? '<div class="set-def">Default: <code>Compact</code></div>' : ''}</div>
        <div class="set-ctl"><span class="seg sm" role="group" aria-labelledby="dash-density-name">${['compact', 'comfortable'].map(d => `<button type="button" data-density="${d}" class="${density() === d ? 'on' : ''}" aria-pressed="${density() === d}">${d === 'compact' ? 'Compact' : 'Comfortable'}</button>`).join('')}</span></div></div>` : '',
    rowShown('dashboard Spell check prompts composer red underlines squiggles typing this device', S.spellcheck) ? `<div class="set-row ${S.spellcheck ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="dash-spell-name">Spell check in prompts${S.spellcheck ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">Browser spell-check underlines in the composer, the New session prompt and the steer, queued-message and handoff boxes. Off by default: prompts are full of paths and identifiers it marks as errors. Saved on this device.</div>${S.spellcheck ? '<div class="set-def">Default: <code>Off</code></div>' : ''}</div>
        <div class="set-ctl"><span class="seg sm" role="group" aria-labelledby="dash-spell-name">${[false, true].map(on => `<button type="button" data-spellcheck="${on}" class="${S.spellcheck === on ? 'on' : ''}" aria-pressed="${S.spellcheck === on}">${on ? 'On' : 'Off'}</button>`).join('')}</span></div></div>` : '',
    S.role !== 'read' && rowShown('dashboard automation recurring webhook budget limits spending tasks', false) ? `<div class="set-row"><div class="set-info"><div class="set-name">Scheduled work</div></div><div class="set-ctl">${tasksUI.button()}</div></div>` : '',
    S.role !== 'read' && rowShown('dashboard push install PWA notifications phone', false) ? `<div class="set-row"><div class="set-info"><div class="set-name">Browser notifications</div></div><div class="set-ctl">${pushSettings.button()}</div></div>` : '',
    rowShown('dashboard devices access audit revoke Pair iOS app mobile phone iphone qr code tailscale omp://connect pairing link companion', false) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="dash-pair-ios-name">Devices &amp; access</div><div class="set-desc">Pair the iOS app or a browser, choose permissions, revoke a device and review its activity.</div></div>
        <div class="set-ctl"><button type="button" class="btn sm" data-act="pairIos" aria-describedby="dash-pair-ios-name">Manage devices</button></div></div>` : '',
  ].join('');
  return rows ? `<section class="set-group" id="sg-dashboard"><h2>Notifications &amp; editor <small>dashboard</small></h2>${rows}</section>` : '';
}
export async function saveEditor(editor) {
  try { await api('/editor', { editor }); if (S.store) S.store.editor = editor; toast('Saved editor'); }
  catch (e) { toast(e.message, 'err'); }
  if (current().kind === 'settings') renderSettings();
}

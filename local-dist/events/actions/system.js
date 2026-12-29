// Actions on the app and this computer: theme, updates, restart, sign-in, screen.
import { askNotify } from '../../app/attention.js';
import { appUpdate, restartCompanion } from '../../app/restart.js';
import {
  askConfirmation, closeMenu, closeMenus, loadScreenInfo, loadSpend, renderScreen, screenConnect, screenDisconnect,
  toggleMenu,
} from '../../app/services.js';
import { renderAutoShutdown } from '../../app/status-pills.js';
import { api } from '../../core/api.js';
import { $ } from '../../core/format.js';
import { S } from '../../core/state.js';
import { openPlugins } from '../../extensions/extras.js';
import { sessionAction } from '../../sessions/actions.js';
import { current } from '../../sessions/model.js';
import { showMathPreview, themeOptions } from '../../settings/appearance.js';
import { loadSettings, updateOmp } from '../../settings/page.js';
import { openPairIos } from '../../settings/pair-ios.js';
import { setNav } from '../../sidebar/navigation.js';
import { update } from '../../thread/view.js';
import { toast } from '../../ui/toast.js';

export const systemActions = {
  // Formula size sheet (sidebar Σ, or ⋯ › Formula size… on phones): the drawer closes so the thread's formulas show
  // behind it and grow with the slider.
  mathSize({ a }) {
    const m = $('#mathSize');
    if (toggleMenu(m, a.closest('.menu')?.querySelector('[data-act="menu"]') || a)) {
      document.querySelectorAll('[data-act="mathSize"]').forEach(b => b.setAttribute('aria-expanded', 'true'));
      if ($('#app').classList.contains('nav-open')) setNav(false);
      showMathPreview(); $('#mathScale')?.focus({ preventScroll: true });
    }
  },
  mathSizeClose() { closeMenus(); },
  // Theme picker (sidebar footer): stays open while you compare themes; on phones the drawer closes so the app shows.
  theme({ a }) {
    const m = $('#themeMenu'), pop = m.querySelector('.menu-pop');
    if (!m.classList.contains('open')) pop.innerHTML = themeOptions();
    if (toggleMenu(m, a.closest('.menu')?.querySelector('[data-act="menu"]') || a)) {
      if ($('#app').classList.contains('nav-open')) setNav(false);
      pop.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  },
  plugins({ a }) { openPlugins('', a); },
  notifyEnable() { askNotify(); },
  pairIos() { openPairIos(); },
  dismissUrl({ a }) { S.urlDismissed = a.dataset.id; update(); },
  loginCancel() { sessionAction({ type: 'login_cancel' }); },
  loginTo({ a }) { sessionAction({ type: 'login', provider: a.dataset.provider }); },
  toggleAlerts() { S.alertsOpen = !S.alertsOpen; update(); },
  // Opens on the computer running the companion (cmd on Windows), also when the panel is used from a phone.
  terminal({ a }) { closeMenu(a.closest('.menu')); api('/terminal', { path: a.dataset.path }).then(r => toast(`Opened a terminal in ${r.path}`), e => toast(e.message, 'err')); },
  // Turns off the computer running the companion, not the device showing the panel; sessions are paused and saved first.
  async shutdownPc({ a }) { closeMenu(a.closest('.menu')); if (await askConfirmation('Shut down the computer running the companion?\n\nRunning sessions are paused and saved first; continue them after the PC is back on. Unsaved work in other programs on that computer may be lost.')) api('/shutdown', {}, { timeout: 60000 }).then(() => toast('Shutting down the PC…'), e => toast(e.message, 'err')); },
  // Armed on the companion, so it holds when this tab closes; the shutdown itself is the Shut down PC flow above.
  async autoShutdown({ a, act }) {
    closeMenu(a.closest('.menu'));
    const on = act === 'autoShutdown' && !S.store?.autoShutdown?.on;
    if (!on || await askConfirmation('Shut down the computer running the companion when all work is done?\n\nThe companion waits until no session is running or queued and no compaction, handoff or shell command is in progress, then pauses and saves sessions and shuts down. Queued messages of a stopped session stay queued for later. If nothing is working now, it shuts down right away. Unsaved work in other programs on that computer may be lost.'))
      api('/shutdown/auto', { on }).then(r => { if (S.store) { S.store.autoShutdown = r; if (on) S.store.autoRestart = { ...S.store.autoRestart, on: false }; } S.stateTag = ''; renderAutoShutdown(); update(); toast(!on ? 'Automatic shutdown canceled.' : r.firing ? 'Nothing is working: shutting down the PC…' : 'The PC shuts down when all work is done.'); }, e => toast(e.message, 'err'));
  },
  autoShutdownOff: ctx => systemActions.autoShutdown(ctx),
  autoRestart({ a, act }) {
    closeMenu(a.closest('.menu'));
    const on = act === 'autoRestart' && !S.store?.autoRestart?.on;
    api('/restart/auto', { on }).then(r => { if (S.store) { S.store.autoRestart = r; if (on) S.store.autoShutdown = { ...S.store.autoShutdown, on: false }; } S.stateTag = ''; renderAutoShutdown(); update(); toast(!on ? 'Automatic restart canceled.' : r.firing ? 'Nothing is working: restarting the companion…' : 'The companion restarts when all work is done.'); }, e => toast(e.message, 'err'));
  },
  autoRestartOff: ctx => systemActions.autoRestart(ctx),
  appUpdate({ a }) { closeMenu(a.closest('.menu')); void appUpdate(); },
  async restartCompanion({ a }) { closeMenu(a.closest('.menu')); const h = S.store?.sessionHost; if (await askConfirmation(`Restart the companion?\n\n${h?.on && h.active ? 'Running sessions go on working while it restarts.' : 'Running sessions are paused and saved first; continue them once it is back.'} The PC keeps running.`)) restartCompanion(); },
  sessionHost({ a }) {
    closeMenu(a.closest('.menu'));
    api('/session-host', { on: !S.store?.sessionHost?.on }).then(r => { if (S.store) S.store.sessionHost = r; S.stateTag = ''; update(); toast(!r.on ? 'Sessions pause when the companion restarts.' : r.active ? 'Sessions go on working while the companion restarts.' : 'On from the next restart: that one still pauses running sessions, later ones do not.'); }, e => toast(e.message, 'err'));
  },
  ompUpdate() { updateOmp(); },
  setReload({ a }) { a.disabled = true; loadSettings().finally(() => { a.disabled = false; }); },
  spendReload() { loadSpend(); },
  screenStart() { S.screen.retries = 0; screenConnect(); },
  // A moment later, so the companion has seen this viewer go and reports only another device as viewing.
  screenStop() { screenDisconnect(); renderScreen(); setTimeout(() => { if (current().kind === 'screen' && S.screen.state === 'idle') loadScreenInfo(false); }, 800); },
  screenCheck() { S.screen.error = ''; loadScreenInfo(); },
  screenFull() { $('#screenView')?.requestFullscreen?.().catch(() => {}); },
};

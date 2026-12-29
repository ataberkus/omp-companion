// Actions that move around the dashboard: sidebar, inbox, side panel, history.
import { groupOpen } from '../../activity/rows.js';
import { main } from '../../app/router.js';
import { askConfirmation, closeMenu, tasksUI, thread, toggleMenu } from '../../app/services.js';
import { refreshNative } from '../../app/sync.js';
import { setToken } from '../../core/api.js';
import { phone } from '../../core/device.js';
import { $ } from '../../core/format.js';
import { S } from '../../core/state.js';
import { finishRow, renderInbox, retryRow } from '../../inbox/inbox.js';
import { openHelp } from '../../palette/help.js';
import { openSwitcher } from '../../palette/palette.js';
import { closeUsage, openUsage } from '../../panel/usage.js';
import { answerTyped } from '../../questions/questions.js';
import { sessionAction } from '../../sessions/actions.js';
import { sessionCommand } from '../../sessions/commands.js';
import { items } from '../../sessions/model.js';
import { stepAttention } from '../../sidebar/attention.js';
import { setNav } from '../../sidebar/navigation.js';
import { setEngineFilter, setFilter } from '../../sidebar/organize.js';
import { setSideCollapsed, sideCollapsed } from '../../sidebar/width.js';
import { jumpLatest, update } from '../../thread/view.js';
import { toast } from '../../ui/toast.js';

export const navigationActions = {
  nav() { if (sideCollapsed() && !phone()) setSideCollapsed(false); else setNav(!$('#app').classList.contains('nav-open'), true); },
  sideCollapse() { setSideCollapsed(!sideCollapsed()); },
  switcher() { openSwitcher(); },
  nextNeeded() { stepAttention(1); },
  viewReset() { setEngineFilter('all'); setFilter('all'); },
  answer() { answerTyped(); },
  retryRow({ a }) { retryRow(a.dataset.id, a); },
  finishRow({ a }) { finishRow(a.dataset.id, a); },
  moreInbox({ a }) {
    const id = a.dataset.queue;
    S.inbox.limits[id] = (S.inbox.limits[id] || 30) + 30;
    const rows = $('#inboxRows'), index = Array.prototype.indexOf.call(rows.children, a);
    renderInbox(rows, items());
    const next = rows.children[index];
    (next?.matches('.inbox-row') ? next : next?.querySelector('.inbox-row'))?.focus();
  },
  help() { openHelp(); },
  menu({ a }) {
    const m = a.closest('.menu'), open = toggleMenu(m, a);
    // The phone composer's ⋯ sits in a scrolling stack that would clip it: it opens fixed, above its button.
    if (open && m.classList.contains('composer-more')) { const r = a.getBoundingClientRect(), w = $('.composer-wrap'); w?.style.setProperty('--more-bottom', Math.round(innerHeight - r.top + 6) + 'px'); w?.style.setProperty('--more-right', Math.round(innerWidth - r.right) + 'px'); }
  },
  // First target with a layout box: a hidden sidebar button and unrendered fields don't count.
  skip() { [$('#input'), $('#homePrompt'), $('#pathInput'), ...main().querySelectorAll('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],[tabindex="0"]')].find(n => n?.getClientRects().length)?.focus(); },
  jumpLatest() { jumpLatest(); },
  threadEarlier() { thread.threadEarlier(); },
  loadEarlier({ act }) { thread.loadPage(act === 'loadEarlier'); },
  loadNewer: ctx => navigationActions.loadEarlier(ctx),
  disconnect() { setToken(''); },
  usage({ a }) {
    const menu = a.closest('.menu');
    closeMenu(menu);
    $('#usagePanel') ? closeUsage() : openUsage(menu?.querySelector('[data-act="menu"]') || a);
  },
  usageChat() { closeUsage(); toast('Checking usage…'); sessionAction({ type: 'prompt', message: '/usage', control: true }, { timeout: 70000 }); },
  async hide() { if (await askConfirmation('Remove this session from the panel? The OMP session file is kept, so you can continue it later from history.')) sessionCommand('hide').then(ok => { if (ok) { refreshNative(); location.hash = '#/new'; } }); },
  side({ a, act }) {
    closeMenu(a.closest('.menu'));
    const shown = S.sideCounts?.total && S.sideTab === 'plan' ? 'plan' : 'activity';
    S.sideOpen = act === 'closeSide' ? false : act === 'side' && S.sideOpen && shown === 'activity' ? false : true;
    if (act !== 'closeSide') { S.sideTab = act === 'openPlan' ? 'plan' : act === 'sideTab' ? a.dataset.tab : 'activity'; try { localStorage.setItem('omp-side-tab', S.sideTab); } catch {} }
    try { localStorage.setItem('omp-side', S.sideOpen ? '1' : '0'); } catch {}
    $('#topbar')._html = ''; update();
  },
  openPlan: ctx => navigationActions.side(ctx),
  sideTab: ctx => navigationActions.side(ctx),
  closeSide: ctx => navigationActions.side(ctx),
  finishedKind({ a }) { S.finishedKind = a.dataset.kind; try { localStorage.setItem('omp-finished-kind', S.finishedKind); } catch {} update(); },
  expandAll({ a }) { S.expandAll = !S.expandAll; groupOpen.clear(); try { localStorage.setItem('omp-expand-activity', S.expandAll ? '1' : '0'); } catch {} closeMenu(a.closest('.menu')); S.lastSig = ''; $('#topbar')._html = ''; update(); },
  automations({ a }) { closeMenu(a.closest('.menu')); void tasksUI.open(); },
};

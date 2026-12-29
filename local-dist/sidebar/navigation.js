// Connection state, the navigation badge and opening or closing the sidebar.
import { attn } from '../app/attention.js';
import { main } from '../app/router.js';
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { newSession } from '../home/new-session.js';
import { MOD } from '../palette/palette.js';
import { archivedKeys, needsYou, pendingPlan, projectOf } from '../sessions/model.js';
import { listStale, renderList } from './list.js';
import { pendingHide, setGroupBy, sortGroupsByRecent } from './organize.js';

export function renderConn(every) {
  const progress = $('#migration'), m = S.store?.migration;
  if (progress) {
    progress.hidden = !m || (m.done >= m.total && !m.damaged);
    if (!progress.hidden) progress.textContent = (m.done < m.total ? `Importing conversations · ${m.done}/${m.total}` : 'Import complete') + (m.damaged ? ` · ${m.damaged} damaged` : '');
  }
  $('#conn').className = 'conn ' + (S.online ? 'on' : S.online === false ? 'off' : '');
  $('#conn').title = S.online ? 'Connected to the local companion' : 'Companion not reachable';
  $('#conn').setAttribute('aria-label', $('#conn').title);
  const host = $('#hostLabel'); if (host) host.textContent = S.online ? S.role === 'read' ? 'Connected, read-only' : 'Connected' : S.online === false ? 'Not reachable' : 'Connecting…';
  renderNavBadge(every);
}
const sessionNeeds = (s, arch) => !s.hidden && !pendingHide.has('s:' + s.id) && !!(s.uiRequests?.length || pendingPlan(s) || ((s.status === 'review' || s.status === 'error' || attn.unseen.has(s.id)) && !arch.has('s:' + s.id) && !projectOf(s)?.hidden));
// How many other sessions need the user, for the header's Next button.
export function neededElsewhere(id) { const arch = archivedKeys(); return S.store.sessions.reduce((n, s) => n + (s.id !== id && sessionNeeds(s, arch) ? 1 : 0), attn.cli.size); }
// Reuse the deduplicated listing when it is on screen. Don't rebuild all history
// just to update the badge on a phone while its session drawer is closed.
function renderNavBadge(every) {
  const b = $('#tabBadge'), badge = $('#inboxBadge');
  if (!S.store || (!b && !badge)) return;
  let need = 0;
  if (every) {
    for (const it of every) if (needsYou(it) && !pendingHide.has(it.key)) need++;
  } else {
    const arch = archivedKeys();
    need = attn.cli.size;
    for (const s of S.store.sessions) if (sessionNeeds(s, arch)) need++;
  }
  const text = need > 99 ? '99+' : need ? String(need) : '';
  for (const el of [b, badge]) if (el) {
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !need;
    el.closest('a')?.setAttribute('aria-label', need ? `Inbox, ${need} ${need === 1 ? 'needs' : 'need'} attention` : 'Inbox');
  }
}
// Which page the tab bar and the sidebar footer mark as current, and html[data-view] for view-specific layout.
export function syncNav(kind) {
  const root = document.documentElement;
  if (root?.dataset && root.dataset.view !== kind) root.dataset.view = kind;
  document.querySelectorAll('[data-page]').forEach(a => { if (a.dataset.page === kind) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
}
// The phone drawer (≤820 px, and landscape phones) covers the page, so the page is inert while it is open.
export function setNav(open, moveFocus) {
  $('#app').classList.toggle('nav-open', open);
  const m = main();
  // Drawer layouts (narrow, or landscape phones) cover the page: keep it out of reach while open.
  if (m) m.inert = open && getComputedStyle($('#sidebar')).position === 'fixed';
  document.querySelectorAll('[data-act="nav"]').forEach(b => b.setAttribute('aria-expanded', String(open)));
  // In a drawer, focus the first action; on return, focus the opener that is visible.
  if (moveFocus) (open ? ($('#newBtn').getClientRects().length ? $('#newBtn') : $('#search')) : [...(m?.querySelectorAll('[data-act="nav"]') || []), ...document.querySelectorAll('#tabbar [data-act="nav"]')].find(b => b.getClientRects().length))?.focus();
  if (open && listStale) renderList();
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initNavigation() {
  $('#newBtn').addEventListener('click', () => newSession());
  $('#searchKey')?.replaceChildren(`${MOD} K`);
  document.querySelectorAll('[data-groupby]').forEach(b => b.addEventListener('click', () => setGroupBy(b.dataset.groupby)));
  $('#sortRecent')?.addEventListener('click', sortGroupsByRecent);
  $('#scrim').addEventListener('click', () => setNav(false, true));
}

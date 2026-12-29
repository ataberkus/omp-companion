// How the sidebar is ordered, grouped, focused and filtered.
import { route } from '../app/router.js';
import { refresh, refreshNative } from '../app/sync.js';
import { api } from '../core/api.js';
import { norm } from '../core/format.js';
import { uiGet, uiSet } from '../core/preferences.js';
import { S } from '../core/state.js';
import { syncEngineFilter } from '../engines/views.js';
import { current, items } from '../sessions/model.js';
import { settingsEngine } from '../settings/page.js';
import { renderList, sidebarItems } from './list.js';
import { toast } from '../ui/toast.js';

// One workspace order per engine filter (All engines / OMP / Claude Code): ⇅ Recent or a dragged header in one tab
// leaves the others' order alone. All engines keeps `groupOrder`, the order saved before orders were per engine; an
// engine's own order starts as a copy of it until that engine's is first saved.
const ORDER_KEY = { all: 'groupOrder', omp: 'groupOrderOmp', claude: 'groupOrderClaude', agy: 'groupOrderAgy', codex: 'groupOrderCodex' };
const orderKey = () => ORDER_KEY[S.engineFilter] || 'groupOrder';
const orderGet = () => { const k = orderKey(); return k === 'groupOrder' || S.uiLocal[k] || Array.isArray(S.store?.ui?.[k]) ? uiGet(k) : uiGet('groupOrder'); };
// Rank (normalized key -> index) for `keys`; keys not saved yet go on top, in the order given, and are saved. Once OMP's
// history has loaded, folders with no session left anywhere (`present`) leave the saved order.
export function groupOrder(keys, present) {
  const saved = orderGet(), kept = S.nativeReady ? saved.filter(k => present.has(norm(k))) : saved;
  const known = new Set(kept.map(norm)), fresh = [];
  for (const k of keys) if (!known.has(norm(k))) { known.add(norm(k)); fresh.push(k); }
  const order = [...fresh, ...kept], rank = new Map();
  if (fresh.length || kept.length !== saved.length) uiSet(orderKey(), order);
  order.forEach(k => rank.has(norm(k)) || rank.set(norm(k), rank.size));
  return rank;
}
// Move group `key` in front of group `beforeKey` (null: to the end), in the shown engine's order.
export function moveGroup(key, beforeKey) {
  const order = orderGet().filter(k => norm(k) !== norm(key));
  const i = beforeKey == null ? -1 : order.findIndex(k => norm(k) === norm(beforeKey));
  order.splice(i < 0 ? order.length : i, 0, key);
  uiSet(orderKey(), order);
  renderList();
}
// Group by Project › ⇅ Recent: the shown engine's workspace order becomes last-used first, by the newest session each
// header shows (the time its row shows: its last interaction, as the rows are sorted), so rows outside the sidebar's filters (history, archived, another
// engine) do not move a header. Saved like a dragged order, so headers still stay put while sessions update until it is
// pressed again.
export function sortGroupsByRecent() {
  const last = new Map();
  for (const it of sidebarItems(items())) { const k = norm(it.cwd), t = Date.parse(it.at) || 0; if (!last.has(k) || t > last.get(k).t) last.set(k, { t, cwd: it.cwd }); }
  const recent = [...last.values()].sort((a, b) => b.t - a.t).map(x => x.cwd), seen = new Set(recent.map(norm));
  uiSet(orderKey(), [...recent, ...orderGet().filter(k => !seen.has(norm(k)))]);
  renderList();
  toast('Workspaces ordered by last used');
}
// Sent as this one change (collapse / expand), not the whole list: the companion applies it to the list as saved, so a
// header click on another device that this dashboard has not seen yet survives, and theirs can't undo this one.
export function toggleCollapsed(key) {
  const c = new Set(uiGet('collapsed')), shut = !c.has(key);
  shut ? c.add(key) : c.delete(key);
  uiSet('collapsed', [...c], { [shut ? 'collapse' : 'expand']: [key] });
  renderList();
}
// Focus: the sidebar shows one workspace (normalized folder), until cleared. Saved in this browser.
try { S.focus = localStorage.getItem('omp-focus') || ''; } catch { S.focus = ''; }
export function setFocus(cwd) {
  S.focus = cwd ? norm(cwd) : '';
  try { localStorage.setItem('omp-focus', S.focus); } catch {}
  renderList();
}
export function setGroupBy(v) {
  S.groupBy = v === 'project' ? 'project' : 'time';
  try { localStorage.setItem('omp-group-by', S.groupBy); } catch {}
  renderList();
}
export function setFilter(f) {
  S.filter = ['active', 'panel', 'archived'].includes(f) ? f : 'all';
  try { localStorage.setItem('omp-filter', S.filter); } catch {}
  renderList();
}
export function setEngineFilter(v) {
  S.engineFilter = v;
  try { localStorage.setItem('omp-engine-filter', S.engineFilter); } catch {}
  syncEngineFilter(); renderList();
  if (current().kind === 'settings' && !current().engine && settingsEngine() !== S.set.engine) { S.view = ''; route(); }
}
// A long left swipe removes a session from the panel; the companion hears of it only once the toast's Undo has had its
// time (a page closed meanwhile drops the removal, as Undo would). key → { timer, note }.
export const pendingHide = new Map();
export function hideLater(key) {
  const id = key.slice(2), s = S.store?.sessions.find(x => x.id === id);
  if (!s) return;
  if (s.status === 'running' || s.status === 'queued') { toast('Stop the session before removing it from the panel.', 'err'); return; }
  const undo = () => { const p = pendingHide.get(key); if (!p) return; clearTimeout(p.timer); pendingHide.delete(key); renderList(); };
  const note = toast(`Removed “${s.title}” from the panel`, '', { label: 'Undo', run: undo });
  const timer = setTimeout(async () => {
    if (!pendingHide.has(key)) return;
    pendingHide.delete(key); note?.remove();
    try { await api(`/sessions/${id}/command?lean=1`, { type: 'hide' }); await refresh(); refreshNative(); if (current().kind === 'session' && current().id === id) location.hash = '#/new'; }
    catch (e) { renderList(); toast(e.message, 'err'); }
  }, 6000);
  pendingHide.set(key, { timer, note });
  renderList();
}

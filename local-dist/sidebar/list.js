// The session list in the sidebar.
import { plural } from '../activity/format.js';
import { phone } from '../core/device.js';
import { $, STATUS, ago, base, esc, norm } from '../core/format.js';
import { uiGet } from '../core/preferences.js';
import { S } from '../core/state.js';
import { liveBadge } from '../engines/live.js';
import { engineBadge, engineView, engineViews, syncEngineFilter } from '../engines/views.js';
import { renderInbox, rowState, rowTip } from '../inbox/inbox.js';
import {
  byUrgency, items, needsYou, pathColor, projectAt, reviewish, selKey, waitingLabel, workTime,
} from '../sessions/model.js';
import { renderConn } from './navigation.js';
import { groupOrder, pendingHide } from './organize.js';
import { setIfChanged, setKeyed } from '../ui/dom-patch.js';
import {
  ICON_ARCHIVE, ICON_FOCUS, ICON_MORE, ICON_PIN, ICON_PLUS, ICON_RESTORE, ICON_TRASH, ICON_UNPIN, inboxIcons,
} from '../ui/icons.js';
import { CHEV, SKEL_LIST } from '../ui/skeleton.js';

// Live counts for each workspace.
function groupStats(arr) {
  const w = arr.filter(it => it.working && !it.needsReview).length, r = arr.filter(reviewish).length, u = arr.filter(it => it.unseen).length, t = arr.filter(it => it.live?.status === 'busy').length;
  return (t ? `<span class="gs cli" title="${plural(t, '1 terminal session working', 'terminal sessions working')}">⌨ ${t}</span>` : '') + (w ? `<span class="gs working" title="${w} working">${w}</span>` : '') + (r ? `<span class="gs review" title="${r} ${r === 1 ? 'needs' : 'need'} attention">${r}</span>` : '') + (u ? `<span class="gs unseen" title="${u} new since you looked">${u}</span>` : '');
}
function groupHead(g, shut) {
  const proj = g.kind === 'project', branch = g.project?.branch && g.project.branch !== 'workspace' ? g.project.branch : '';
  const tip = proj ? g.cwd + (branch ? '\n⎇ ' + branch : '') : '';
  const focused = proj && S.focus === norm(g.cwd);
  // Folded, the header says what its rows would: what works, what waits, how many.
  const sums = shut ? `${proj ? groupStats(g.arr) : ''}<span class="gcount">${g.arr.length}</span>` : '';
  return `<div class="group-head${proj ? ' project' : ''}"${proj ? ` draggable="true" style="--pc:${esc(g.color)}"` : ''}><button type="button" class="group-label" data-group="${esc(g.key)}" aria-expanded="${!shut}"${tip ? ` title="${esc(tip)}"` : ''}>${CHEV}<span class="group-name">${esc(g.label)}</span>${sums}</button>${proj && g.cwd ? `<span class="group-acts"><button type="button" class="btn sm ghost group-act${focused ? ' on' : ''}" data-focus="${esc(focused ? '' : g.cwd)}" aria-pressed="${focused}" title="${focused ? 'Show all workspaces' : 'Show only this workspace'}" aria-label="${focused ? 'Show all workspaces' : 'Show only ' + esc(g.label)}">${ICON_FOCUS}</button><button type="button" class="btn sm ghost group-act group-new" data-new-session="${esc(g.cwd)}" title="New session in ${esc(g.cwd)}" aria-label="New session in ${esc(g.label)}">${ICON_PLUS}</button><button type="button" class="btn sm ghost group-act" data-wsmenu="${esc(g.cwd)}" aria-haspopup="menu" title="Workspace options" aria-label="Workspace options: ${esc(g.label)}">${ICON_MORE}</button></span>` : ''}</div>`;
}
// One session row: its state, its name, its age. The meta line under it shows in the comfortable density, and wherever the
// group doesn't say the folder; the tooltip has it all.
const RAIL_LATEST = 5;
function rowHtml(it, sel, showFolder) {
  const status = it.needsReview ? waitingLabel(it) : it.status === 'history' || it.live ? '' : it.task || STATUS[it.status] || it.status;
  const meta = [
    it.live ? liveBadge(it.live) : it.takenOver ? '<span class="cli-taken" title="Taken over from the terminal into the panel">Taken over</span>' : '',
    status ? `<span class="st">${esc(status)}</span>` : '',
    showFolder ? `<span class="pf" style="--pc:${esc(it.color)}">${esc(it.folder)}</span>` : '',
    it.isolated ? it.isolation === 'copy' ? `<span class="wt copy" title="${esc('Folder copy at ' + it.wtPath + (it.branch ? ', changes tracked on ' + it.branch : ''))}" aria-label="Folder copy">⧉ copy</span>` : `<span class="wt" title="${esc('Isolated git worktree' + (it.branch ? ' on branch ' + it.branch : ''))}">⎇ worktree</span>` : '',
    it.fork ? `<span class="fork" title="${esc(it.fork)}">fork</span>` : '',
    it.overlap?.length ? `<span class="overlap" title="${esc('Edits the same files as ' + it.overlap.join(', '))}">${inboxIcons.error}overlap</span>` : '',
    engineBadge(it),
    it.model ? `<span class="mdl">${esc(engineView(it).modelLabel(it.model, it.thinking))}</span>` : '',
    it.status === 'history' && it.messages ? `<span class="cnt">${esc(plural(it.messages, '1 message', 'messages'))}</span>` : '',
  ].filter(Boolean).join(' · ');
  return ['r:' + it.key, `<div class="item-row">
      <button class="item ${it.status === 'history' ? 'history' : ''} ${it.key === sel ? 'sel' : ''}${it.unseen ? ' unseen' : ''}" data-key="${esc(it.key)}" title="${esc(rowTip(it) + (it.overlap?.length ? '\nEdits the same files as ' + it.overlap.join(', ') : ''))}"${it.key === sel ? ' aria-current="page"' : ''}>
        <span class="row-state ${rowState(it)}">${inboxIcons[rowState(it)]}</span><span class="t">${esc(it.title)}${it.unseen ? '<span class="sr-only"> (new)</span>' : ''}</span><span class="ago">${esc(ago(it.at))}</span>
        <span class="row2"><span class="m">${meta}</span>${workTime(it)}</span>
      </button><span class="row-acts"><button type="button" class="pin${it.pinned ? ' on' : ''}" data-pin="${esc(it.key)}" data-unpin="${it.pinned ? '1' : ''}" title="${it.pinned ? 'Unpin' : 'Pin to top'}" aria-label="${it.pinned ? 'Unpin' : 'Pin to top'}: ${esc(it.title)}">${it.pinned ? ICON_UNPIN : ICON_PIN}</button>${it.status === 'running' || it.status === 'queued' ? '' : `<button type="button" class="arch" data-archive="${esc(it.key)}" data-restore="${it.archived ? '1' : ''}" title="${it.archived ? 'Restore to sidebar' : 'Archive'}" aria-label="${it.archived ? 'Restore to sidebar' : 'Archive'}: ${esc(it.title)}">${it.archived ? ICON_RESTORE : ICON_ARCHIVE}</button>${it.key.startsWith('s:') && it.copying ? `<button type="button" class="del" data-copycancel="${esc(it.key.slice(2))}" title="Cancel copying the folder (removes the session)" aria-label="Cancel copying the folder: ${esc(it.title)}">✕</button>` : ''}`}${it.key.startsWith('s:') && !it.copying ? `<button type="button" class="del" data-convdelete="${esc(it.key.slice(2))}" data-wt="${it.isolated && (it.isolation === 'copy' || it.branch?.startsWith('omp-web/')) ? it.isolation === 'copy' ? 'copy' : 'worktree' : ''}" title="Delete conversation" aria-label="Delete conversation: ${esc(it.title)}">${ICON_TRASH}</button>` : ''}<button type="button" class="row-more${it.pinned ? ' on' : ''}" data-rowmenu="${esc(it.key)}" aria-haspopup="menu" title="Session actions" aria-label="Session actions: ${esc(it.title)}${it.pinned ? ' (pinned)' : ''}">${it.pinned ? ICON_PIN : ICON_MORE}</button></span></div>`];
}
// The sessions the sidebar shows: search (`in:<text>` words limit it to workspaces whose name or folder contains <text>),
// focus, the status / engine filters, and shelved (archived, hidden workspace) rows.
const searchWords = () => S.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
export function sidebarItems(every) {
  const words = searchWords(), isIn = w => w.length > 3 && w.startsWith('in:');
  const scope = words.filter(isIn).map(w => w.slice(3)), terms = words.filter(w => !isIn(w));
  let all = every.filter(it => !pendingHide.has(it.key) && terms.every(w => it.text.includes(w)) && (!scope.length || scope.some(s => it.folder.toLowerCase().includes(s) || norm(it.cwd).includes(norm(s)))) && (!S.focus || norm(it.cwd) === S.focus));
  if (S.filter === 'active') all = all.filter(it => it.needsReview || it.working || ['review', 'error'].includes(it.status));
  if (S.filter === 'panel') all = all.filter(it => it.panel);
  if (Object.hasOwn(engineViews, S.engineFilter)) all = all.filter(it => engineView(it).id === S.engineFilter);
  // Hidden workspaces are shelved like archived sessions: under Archived, or while they work or wait for an answer.
  const shelved = it => it.archived || it.hiddenWs;
  return S.filter === 'archived' ? all.filter(shelved) : all.filter(it => !shelved(it) || it.needsReview || it.working);
}

export function renderList() {
  const list = $('#list');
  if (S.groupDrag) return; // a header drag in progress: moving rows under the pointer would break it; dragend re-renders
  const inbox = $('#inboxRows');
  // Defer off-screen drawer updates. The inbox and the open drawer share one listing.
  const defer = phone() && !$('#app')?.classList?.contains('nav-open') && list.children?.length;
  const every = S.store && (inbox || !defer) ? items() : null;
  if (inbox) renderInbox(inbox, every);
  if (defer) { listStale = true; renderConn(every); return; }
  listStale = false;
  if (!S.store) { setKeyed(list, S.token ? [['skel', SKEL_LIST]] : []); return; }
  const q = searchWords().join(' ');
  const all = sidebarItems(every);
  const groups = [];
  if (S.groupBy === 'project') {
    const by = new Map();
    for (const it of all) { const k = norm(it.cwd); (by.get(k) || by.set(k, []).get(k)).push(it); }
    for (const arr of by.values()) groups.push({ key: arr[0].cwd, label: arr[0].folder, arr: arr.sort((a, b) => b.pinned - a.pinned), cwd: arr[0].cwd, color: arr[0].color, project: projectAt(arr[0].cwd), kind: 'project' }); // stable: pinned first, order otherwise kept
    // Two folders of one name (…\coding\TrafficApp, …\Web & Apps\TrafficApp) say which is which with their parent's.
    const named = new Map(); for (const g of groups) named.set(g.label, (named.get(g.label) || 0) + 1);
    for (const g of groups) if (named.get(g.label) > 1) { const parent = String(g.cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).slice(-2, -1)[0]; if (parent) g.label += ' · ' + parent; }
    // Folder order is the user's (dragged headers, store.ui.groupOrder), never activity: a header must not jump when a
    // session in it updates. Folders seen for the first time go on top once, then keep their place like the others.
    const rank = groupOrder(groups.map(g => g.cwd), new Set(every.map(it => norm(it.cwd))));
    groups.sort((a, b) => rank.get(norm(a.cwd)) - rank.get(norm(b.cwd)));
  } else {
    const add = (label, arr, key = label) => arr.length && groups.push({ key, label, arr, kind: 'time' });
    const working = [], review = [], pinned = [], rest = [];
    for (const it of all) {
      if (it.working && !it.needsReview) working.push(it);
      else if (reviewish(it)) review.push(it);
      else if (it.pinned) pinned.push(it);
      else rest.push(it);
    }
    const pinFirst = (a, b) => b.pinned - a.pinned;
    add('Needs you', byUrgency(review.sort(pinFirst)), 'Needs your review'); // Keep the stored collapse key.
    add('Pinned', pinned);
    add('Working now', working.sort(pinFirst));
    const day = 86400000, startToday = new Date().setHours(0, 0, 0, 0);
    add('Today', rest.filter(it => new Date(it.at) >= startToday));
    add('Yesterday', rest.filter(it => { const t = new Date(it.at); return t < startToday && t >= startToday - day; }));
    add('Previous 7 days', rest.filter(it => { const t = new Date(it.at); return t < startToday - day && t >= startToday - 7 * day; }));
    add('Older', rest.filter(it => new Date(it.at) < startToday - 7 * day));
  }
  const sel = selKey(), collapsed = new Set(uiGet('collapsed')), whole = !!q || !!S.focus || S.filter !== 'all';
  list.classList.toggle('flat', S.groupBy !== 'project');
  const parts = groups.flatMap(g => {
    const shut = !q && collapsed.has(g.key), head = ['g:' + g.key, groupHead(g, shut)];
    if (shut) return [head];
    // A workspace shows what is open, pinned, working or waiting, and its latest few; the older ones are one press away.
    const open = S.railOpen.has(g.key);
    let latest = whole || open || g.kind !== 'project' ? Infinity : RAIL_LATEST;
    const rows = g.arr.filter(it => it.pinned || it.working || needsYou(it) || it.key === sel || latest-- > 0), more = g.arr.length - rows.length;
    const all = [head, ...rows.map(it => rowHtml(it, sel, g.kind !== 'project'))];
    if (more || (open && !whole && g.arr.length > RAIL_LATEST)) all.push(['m:' + g.key, `<button type="button" class="rail-more" data-railmore="${esc(g.key)}" aria-label="${more ? `Show ${more} older sessions in ${esc(g.label)}` : 'Show fewer sessions in ' + esc(g.label)}">${more ? `${more} older` : 'Show fewer'}</button>`]);
    return all;
  });
  if (!parts.length) parts.push(['empty', `<div class="empty-list">${q ? 'No sessions match your search.' : S.focus ? 'No sessions in this workspace.' : S.filter === 'archived' ? 'No archived sessions.' : S.engineFilter === 'claude' ? 'No Claude Code sessions yet. Pick Claude Code on New session, or run claude in a terminal.' : S.engineFilter === 'agy' ? 'No Antigravity CLI sessions yet. Pick Antigravity CLI on New session, or run agy in a terminal.' : S.engineFilter === 'codex' ? 'No Codex CLI sessions yet. Pick Codex CLI on New session, or run codex in a terminal.' : 'No sessions yet. Start one with “New session”.'}</div>`]);
  setKeyed(list, parts); // only rows whose markup changed are rebuilt: hover, focus, scroll and running animations survive polls
  document.querySelectorAll('#filters [data-filter]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.filter === S.filter)); b.classList.toggle('on', b.dataset.filter === S.filter); });
  syncEngineFilter();
  document.querySelectorAll('[data-groupby]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.groupby === S.groupBy)); b.classList.toggle('on', b.dataset.groupby === S.groupBy); });
  const sr = $('#sortRecent'); if (sr) sr.hidden = S.groupBy !== 'project';
  syncViewSummary();
  const fc = $('#focusChip');
  if (fc) {
    const f = S.focus && every.find(it => norm(it.cwd) === S.focus), p = S.focus && !f && S.store.projects.find(x => norm(x.path) === S.focus);
    fc.hidden = !S.focus;
    setIfChanged(fc, S.focus ? `<span class="swatch" style="--pc:${esc(f?.color || p?.color || pathColor(S.focus))}" aria-hidden="true"></span><span class="fc-name" title="${esc(f?.cwd || p?.path || '')}">${esc(f?.folder || p?.name || base(S.focus))}</span><button type="button" class="btn-reset fc-x" data-focus="" aria-label="Show all workspaces" title="Show all workspaces">✕</button>` : '');
  }
  renderConn(every);
}
// The view menu's button stays quiet; a chip beside it says which sessions are left out, so a filtered list never reads as
// "everything", and one press on it shows them all again.
function syncViewSummary() {
  const chip = $('#viewChip'), out = $('#viewSummary');
  if (!chip || !out) return;
  const parts = [{ active: 'Active', panel: 'In panel', archived: 'Archived' }[S.filter], { omp: 'OMP', claude: 'Claude Code', agy: 'Antigravity CLI', codex: 'Codex CLI' }[S.engineFilter]].filter(Boolean);
  chip.hidden = !parts.length;
  out.textContent = parts.join(', ');
  chip.setAttribute('aria-label', `Showing ${out.textContent}. Show all sessions`);
  $('#viewBtn')?.classList.toggle('on', parts.length > 0);
}
export let listStale = false;

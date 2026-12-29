// Choosing the folder a session starts in.
import { plural } from '../activity/format.js';
import { main } from '../app/router.js';
import { api } from '../core/api.js';
import { $, STATUS, ago, esc, norm } from '../core/format.js';
import { S } from '../core/state.js';
import { applyWsDefaults, startSession } from './new-session.js';
import { renderHome } from './start-composer.js';
import { rowState } from '../inbox/inbox.js';
import { modelLabel } from '../models/labels.js';
import { current, items, needsYou, waitingLabel } from '../sessions/model.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { ICON_SIDEBAR, inboxIcons } from '../ui/icons.js';
import { toast } from '../ui/toast.js';

export function buildHome() {
  main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button><div class="title-block"><h1>New session</h1></div></div><div class="home"><div class="home-inner" id="home"></div></div>`;
  renderHome();
  if (!S.home.roots) loadRoots();
}
export function loadRoots() {
  S.home.browseError = '';
  if (current().kind === 'home') renderHome();
  api('/browse').then(r => { S.home.roots = r.roots; S.home.recent = r.recent; }, e => { S.home.browseError = e.message; }).then(() => { if (current().kind === 'home') renderHome(); });
}
export const folderListHtml = () => { const f = S.home.filter.toLowerCase(); return S.home.listing.dirs.filter(d => d.name.toLowerCase().includes(f)).map(d => `<button data-go="${esc(d.path)}">${esc(d.name)}</button>`).join('') || `<div class="sub" style="padding:6px 8px;margin:0">${f ? 'No match' : 'No subfolders'}</div>`; };
// Typing in the filter only redraws the list, so the input (and any IME composition) stays intact.
export function renderFolderList() { const el = $('.folder-list'); if (el && S.home.listing) setIfChanged(el, folderListHtml()); }
export const homeRecentHtml = () => {
  const recent = items().filter(it => !it.archived && !it.hiddenWs).slice(0, 5);
  const need = it => it.needsReview ? `<span class="st ask">${waitingLabel(it)}</span> · ` : ['running', 'queued', 'review', 'error'].includes(it.status) ? `<span class="st ${it.status}">${esc(STATUS[it.status] || it.status)}</span> · ` : '';
  return recent.length ? `<div class="section-label">Pick up where you left off</div><div class="home-sessions">${recent.map(it => `
        <button class="item ${it.status === 'history' ? 'history' : ''}" data-key="${esc(it.key)}"><span class="row-state ${rowState(it)}">${inboxIcons[rowState(it)]}</span><span class="t">${esc(it.title)}</span><span class="ago">${esc(ago(it.at))}</span><span class="row2"><span class="m">${need(it)}<span class="pf" style="--pc:${esc(it.color)}">${esc(it.folder)}</span>${it.model ? ` · <span class="mdl">${esc(modelLabel(it.model, it.thinking))}</span>` : ''}</span></span></button>`).join('')}</div>` : '';
};
// Registered workspaces as cards (live branch, what works, what waits for you), most recently used first; folders known
// only from OMP's history stay chips below.
export function homeWsHtml() {
  const h = S.home, l = h.listing, byCwd = new Map(); // items by folder, in items() order: one pass, not one per workspace
  for (const it of items()) { const k = norm(it.cwd); (byCwd.get(k) || byCwd.set(k, []).get(k)).push(it); }
  // items() is newest interaction first, so each workspace's first row is its latest: the sidebar's order, per workspace.
  const ws = (S.store?.projects || []).filter(p => !p.hidden).map(p => { const mine = byCwd.get(norm(p.path)) || []; return { p, mine, at: mine[0]?.at || '' }; }).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)).slice(0, 9);
  const cards = ws.map(({ p, mine, at }) => {
    const w = mine.filter(it => it.working && !it.needsReview).length, r = mine.filter(needsYou).length, branch = p.branch && p.branch !== 'workspace' ? p.branch : '';
    const sel = l && norm(l.path) === norm(p.path);
    return `<button type="button" class="ws-card${sel ? ' sel' : ''}" data-go="${esc(p.path)}" style="--pc:${esc(p.color)}" title="${esc(p.path)}"${sel ? ' aria-current="true"' : ''}><span class="ws-card-head"><span class="swatch" aria-hidden="true"></span><b>${esc(p.name)}</b></span><span class="ws-card-meta">${branch ? '⎇ ' + esc(branch) : 'Folder'}${at ? ' · ' + esc(ago(at)) : ''}</span><span class="ws-card-stats">${w ? `<span class="gs working">${w}</span> working` : ''}${w && r ? ' · ' : ''}${r ? `<span class="gs review">${r}</span> ${r === 1 ? 'needs' : 'need'} attention` : ''}${!w && !r ? plural(mine.length, '1 session', 'sessions') : ''}</span></button>`;
  });
  const known = new Set((S.store?.projects || []).map(p => norm(p.path)));
  const others = (h.recent || []).filter(r => !r.project && !known.has(norm(r.path)));
  const chips = others.map(r => `<button class="chip ${l && norm(l.path) === norm(r.path) ? 'sel' : ''}" data-go="${esc(r.path)}" title="${esc(r.path)}">${esc(r.name)} <small>${esc(ago(r.lastUsed))}</small></button>`).join('');
  const fallback = h.roots ? '<span class="sub flush">None yet</span>' : h.browseError ? `<span class="sub flush">Could not list folders: ${esc(h.browseError)}</span> <button type="button" class="btn sm" data-act="homeRetry">Retry</button>` : '<span class="spinner"></span>';
  return (cards.length ? `<div class="section-label">Your workspaces</div><div class="ws-cards">${cards.join('')}</div>` : '')
    + (chips || !cards.length ? `<div class="section-label">${cards.length ? 'Other recent folders' : 'Recent folders'}</div><div class="chips">${chips || fallback}</div>` : '');
}
// Polls call this on the home view so the recent sessions' and workspaces' status stays current.
export function renderHomeRecent() { const el = $('#homeRecent'); if (el) setIfChanged(el, homeRecentHtml()); const ws = $('#homeWs'); if (ws) setIfChanged(ws, homeWsHtml()); }
export async function goFolder(dir, focus = true) {
  if (!dir) return;
  const h = S.home, seq = h.seq = (h.seq || 0) + 1;
  h.opening = dir;
  try {
    const listing = await api('/browse?path=' + encodeURIComponent(dir));
    if (seq !== h.seq) return; // a later click won
    h.listing = listing; h.path = undefined; h.failed = ''; applyWsDefaults(listing.path);
    h.filter = ''; h.mkdirOpen = false; h.mkdirName = '';
    h.opening = '';
    const start = h.startIn === dir && ['inbox', 'home'].includes(current().kind);
    h.startIn = '';
    renderHome(true);
    if (start) return startSession();
    if (focus) $('#homePrompt')?.focus();
  } catch (e) { if (seq === h.seq) { h.opening = h.startIn = ''; h.failed = dir; toast(e.message, 'err'); if (current().kind === 'inbox') renderHome(true); } }
}
// New folder inside the open one (POST /mkdir), then open it so a session can start there. The name and the open state live
// in S.home: renderHome rebuilds the markup, and a late render must not drop what was typed.
export function setMkdir(open) {
  const h = S.home;
  h.mkdirOpen = open; if (!open) h.mkdirName = '';
  renderHome();
  (open ? $('#mkdirName') : $('[data-act="mkdirOpen"]'))?.focus();
}
export async function createFolder() {
  const h = S.home, l = h.listing, name = (h.mkdirName || '').trim();
  if (!l || h.mkdirBusy) return;
  if (!name) { toast('Enter a folder name.', 'err'); $('#mkdirName')?.focus(); return; }
  h.mkdirBusy = true; renderHome();
  try {
    const r = await api('/mkdir', { parent: l.path, name });
    h.mkdirBusy = false;
    toast('Created ' + name);
    await goFolder(r.path);
  } catch (e) { toast(e.message, 'err'); }
  h.mkdirBusy = false;
  if (current().kind === 'home') renderHome();
}

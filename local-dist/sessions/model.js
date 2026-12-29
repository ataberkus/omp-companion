// The session list as the dashboard reads it: rows, projects, urgency, names and the open view.
import { fmtMs } from '../activity/format.js';
import { attn } from '../app/attention.js';
import { base, esc, norm } from '../core/format.js';
import { S } from '../core/state.js';
import { cliLiveOfSession, cliRow, liveKeyOfSession } from '../engines/live.js';
import { engineView } from '../engines/views.js';
import { sessionModel } from '../models/labels.js';

export const panelSessions = () => (S.store?.sessions || []).filter(s => !s.hidden);
// Work that holds "Shut down PC when all work is done" (the companion's workPending). A live call
// counts even between agent turns. Queued messages of a stopped session wait for the user's next message.
export const isWorking = s => s.status === 'running' || s.status === 'queued' || !!s._task || !!s._bash || !!s._live;
// Sidebar renders look up a project for every row (~1,400 with OMP's history): index each projects array once instead of
// scanning it per row. Arrays are replaced, never edited in place (mergeStore keeps an unchanged one across polls).
export const index = (arr, key) => { const m = new Map(); for (const x of arr) { const k = key(x); if (!m.has(k)) m.set(k, x); } return m; };
const projIdx = new WeakMap();
const projects = () => { const arr = S.store?.projects; if (!arr) return null; let i = projIdx.get(arr); if (!i) projIdx.set(arr, i = { id: index(arr, p => p.id), path: index(arr, p => norm(p.path)) }); return i; };
export const projectOf = s => projects()?.id.get(s.projectId);
export const projectAt = cwd => projects()?.path.get(norm(cwd));
// A folder's sidebar name: its last segment, with its parent's when that alone says nothing (a UUID worktree, "-30").
const folderName = cwd => { const parts = String(cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean), last = parts.pop() || ''; return !last ? 'Unknown folder' : /^[-\d]|^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(last) && parts.length ? parts.pop() + '/' + last : last; };
// The companion's palette (server.mjs `colors`), offered in the workspace menu.
export const WS_COLORS = ['oklch(.74 .14 50)', 'oklch(.72 .13 265)', 'oklch(.74 .12 165)', 'oklch(.7 .15 310)', 'oklch(.78 .13 95)', 'oklch(.7 .14 20)', 'oklch(.74 .11 215)', 'oklch(.72 .15 135)', 'oklch(.7 .14 345)', 'oklch(.74 .1 240)'];
// A folder known only from OMP's history has no project record: a stable colour from its path.
export const pathColor = p => { let h = 0; for (const c of norm(p)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `oklch(.72 .12 ${h % 360})`; };
export const archivedKeys = () => new Set(S.store?.archived || []);
const pinnedKeys = () => new Set(S.store?.pinned || []);
export const pendingPlan = s => !!(s._planReview || s.planMode?.reviewPending);
// Sort position: the session's last interaction (activeAt, kept by the companion: a message or shell command sent, a
// question or plan answered, an Enhance started, the session created), so the order is the same after a reload, a
// companion restart and on every device. Status never moves a row, nor does tool-call activity (updatedAt). Sessions
// saved before activeAt existed fall back to their last work start (set when a message is sent), then their creation.
const activeAt = s => s.activeAt || s.workStartedAt || s.createdAt || s.updatedAt;
// A render pass that lists the sessions more than once (the sidebar, then the home page's recent list and cards) holds
// one listing for the pass (heldItems): building it costs 1.6-4.6 ms on a desktop, and nothing in between changes it.
let heldItems = null;
export const holdItems = list => { heldItems = list; };
export function items() { return heldItems || listItems(); }
export function listItems() {
  const panel = panelSessions(), sel = selKey();
  // OMP's history row of each panel session's file: the same session, continued maybe in a terminal since.
  const ids = new Set(panel.map(s => s.id)), nativeOf = new Map();
  for (const n of S.native) if (n.managedId && ids.has(n.managedId)) nativeOf.set(n.managedId, n);
  const forkTip = n => n?.parent ? 'Forked from ' + (n.parentTitle || base(n.parent)) : '';
  const out = panel.map(s => {
    const p = projectOf(s), n = nativeOf.get(s.id);
    const cwd = p?.path || s.cwd, working = isWorking(s), live = cliLiveOfSession(s);
    // The file's title is the session's (OMP's, or one set in a terminal) unless it was renamed here; a file written after
    // the panel last saw it (a terminal turn) moves the session's time and place. A working session's own state leads.
    const title = n?.named && !s.renamed ? n.title : s.title;
    const fresher = !!n && !working && n.updatedAt > s.updatedAt;
    const at = activeAt(s), updatedAt = fresher ? n.updatedAt : s.updatedAt;
    const model = (fresher && n.model) || sessionModel(s), thinking = fresher && n.model ? n.thinking : s.thinking;
    const task = s._task || (s._bash ? 'Running a shell command' : s._live ? 'Live voice · ' + s._live.phase : '');
    const plan = !s.uiRequests?.length && pendingPlan(s);
    return { engine: engineView(s).id, key: 's:' + s.id, id: s.id, title, folder: p?.name || folderName(s.cwd), cwd, color: p?.color || pathColor(cwd), hiddenWs: !!p?.hidden, unseen: ('s:' + s.id !== sel && (attn.unseen.get(s.id) || attn.cli.get(liveKeyOfSession(s)))) || '', status: s.status, working: working || live?.status === 'busy', live, task, plan, needsReview: !!s.uiRequests?.length || plan, updatedAt, at: fresher && n.updatedAt > at ? n.updatedAt : at, panel: true, model, thinking, workStartedAt: s.workStartedAt, workFinishedAt: s.workFinishedAt, overlap: (s._overlaps || []).map(o => o.title), isolated: !!s.isolated, isolation: s.isolated ? s.isolation || 'worktree' : '', copying: !!s.copying, wtPath: s.cwd, branch: s.branch, fork: forkTip(n), text: (title + ' ' + cwd + ' ' + (p?.name || '') + ' ' + (s.prompt || '') + ' ' + (n?.preview || '') + ' ' + model).toLowerCase() };
  });
  // A history row run in a panel session's worktree (~/.omp-web/worktrees/<id>) belongs to that session's project.
  const wtProject = new Map(); for (const s of S.store?.sessions || []) { const p = s.cwd && projectOf(s); if (p && !wtProject.has(norm(s.cwd))) wtProject.set(norm(s.cwd), p); }
  for (const n of S.native) {
    if (nativeOf.get(n.managedId) === n) continue;
    const p = projectAt(n.cwd) || wtProject.get(norm(n.cwd));
    out.push({ engine: engineView(n).id, messages: n.messages, key: 'f:' + n.file, file: n.file, title: n.title, folder: p?.name || folderName(n.cwd), cwd: p?.path || n.cwd, color: p?.color || pathColor(n.cwd), hiddenWs: !!p?.hidden, ...cliRow(n, sel), status: 'history', updatedAt: n.updatedAt, at: n.updatedAt, preview: n.preview, model: n.model || '', thinking: n.thinking, fork: forkTip(n), text: (n.title + ' ' + n.cwd + ' ' + (p?.name || '') + ' ' + n.preview + ' ' + (n.model || '')).toLowerCase() });
  }
  const arch = archivedKeys(), pins = pinnedKeys();
  for (const it of out) { it.archived = arch.has(it.key); it.pinned = pins.has(it.key); }
  // Newest interaction first, whatever the status; a terminal turn (a history row's newer file) counts as one. Keys
  // computed once per item: the comparator runs ~10 times per item and built two Dates each time.
  return out.map(it => ({ it, t: new Date(it.at).getTime() || 0 })).sort((a, b) => b.t - a.t).map(x => x.it);
}
export const waitingLabel = it => it.plan ? 'Plan ready for review' : 'Waiting for answer';
export const reviewish = it => it.needsReview || it.status === 'review' || it.status === 'error';
// Waits for you: a question, a failure, finished work to review, or news since you last looked. Archived sessions and
// hidden workspaces count only while a question is open, as in the sidebar.
export const needsYou = it => (reviewish(it) || !!it.unseen) && (!(it.archived || it.hiddenWs) || it.needsReview);
// A question holds up work that is under way, a failure needs a decision, finished work can wait: in that order. Stable.
const urgency = it => it.needsReview ? 0 : it.status === 'error' ? 1 : it.status === 'review' ? 2 : 3;
export const byUrgency = arr => arr.sort((a, b) => urgency(a) - urgency(b));
export function current() {
  let h = location.hash.slice(1);
  try { h = decodeURIComponent(h); } catch { /* malformed %-escape: route on the raw hash */ }
  if (!h || h === '/' || h === '/inbox') return { kind: 'inbox' };
  if (h.startsWith('/s/')) return { kind: 'session', id: h.slice(3) };
  if (h.startsWith('/f/')) return { kind: 'native', file: h.slice(3) };
  if (h.startsWith('/sub/')) return { kind: 'sub', file: h.slice(5) };
  if (h.startsWith('/changes/')) return { kind: 'changes', parent: h.slice(9) };
  // /settings follows the sidebar's engine filter; /settings/omp and /settings/claude pick one.
  if (h === '/settings' || h === '/settings/omp' || h === '/settings/claude' || h === '/settings/agy' || h === '/settings/codex') return { kind: 'settings', engine: h.slice(10) };
  if (h === '/tools') return { kind: 'tools' };
  if (h === '/spend') return { kind: 'spend' };
  if (h === '/screen') return { kind: 'screen' };
  return { kind: 'home' };
}
export const selKey = () => { const c = current(); return c.kind === 'session' ? 's:' + c.id : c.kind === 'native' ? 'f:' + c.file : ''; };
export const itemHash = key => key.startsWith('s:') ? '#/s/' + key.slice(2) : '#/f/' + encodeURIComponent(key.slice(2));
export const openItem = key => { location.hash = itemHash(key); };
// Plain window.open (no noopener) so the new tab inherits sessionStorage, which holds the token.
export const openItemTab = key => window.open(location.pathname + location.search + itemHash(key), '_blank');

export function workTime(s) {
  const start = new Date(s.workStartedAt).getTime(), end = s.workFinishedAt ? new Date(s.workFinishedAt).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  const ms = Math.max(0, Math.floor((end - start) / 1000) * 1000);
  const title = `Started ${new Date(start).toLocaleString()}${s.workFinishedAt ? `; finished ${new Date(end).toLocaleString()}` : ''}`;
  return `<span class="work-time"${s.workFinishedAt ? ' data-done' : ''} title="${esc(title)}">${s.workFinishedAt ? 'Last run' : 'Running'} ${ms ? fmtMs(ms) : '0s'}</span>`;
}

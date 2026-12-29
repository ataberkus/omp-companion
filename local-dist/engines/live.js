// Sessions open in a terminal: following them, taking them over and handing them back.
import { attn, isDesktop } from '../app/attention.js';
import { askConfirmation, modal } from '../app/services.js';
import { refresh, refreshNative } from '../app/sync.js';
import { api } from '../core/api.js';
import { $, STATUS, agoText, clock, esc, norm } from '../core/format.js';
import { S } from '../core/state.js';
import { agyRow, claudeRow, codexIdOfRow, codexRow } from './labels.js';
import { engineView, features } from './views.js';
import { sessionAction } from '../sessions/actions.js';
import { current, itemHash } from '../sessions/model.js';
import { previewLoading } from '../thread/view.js';
import { copy } from '../ui/clipboard.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

// Sessions open in a terminal: Claude Code (GET /api/claude-live; companion/claude/claude-live.mjs) and OMP (GET
// /api/omp-live; companion/omp/omp-live.mjs) ----------
// A session a process outside the panel has open: { engine: 'omp' (absent: Claude Code), status: 'busy' | 'idle', since,
// pid, name, startedAt, lastWrite, pendingTool, cwd, uncertain (OMP: which process is matched by start time), noProcess
// (OMP: no process list, only a transcript written just now), takeover: 'idle' | 'running' | 'error', takeoverError }.
// Claude Code's by session id, OMP's by session file. Both polled every 2 s (pollLive). A live key names either in the
// takeovers this page waits for and the "news since you looked" marks: the Claude Code session id, or 'o:' + file.
export const cliLiveOf = id => (id && S.live.sessions?.[id]) || null;
export const agyLiveOf = id => (id && S.agyLive.sessions?.[id]) || null;
export const codexLiveOf = id => (id && S.codexLive.sessions?.[id]) || null;
// OMP's by file: as the companion wrote the path, else the same path in another case (Windows paths are case-blind).
export function ompLiveOf(file) {
  if (!file) return null;
  const m = S.ompLive.sessions || {};
  if (m[file]) return m[file];
  const k = norm(file); for (const f in m) if (norm(f) === k) return m[f];
  return null;
}
export const liveOfRow = n => !n ? null : claudeRow(n) ? cliLiveOf(n.id) : agyRow(n) ? agyLiveOf(n.id || n.agySessionId) : codexRow(n) ? codexLiveOf(codexIdOfRow(n)) : ompLiveOf(n.file);
const liveKeyOfRow = n => !n ? '' : claudeRow(n) ? n.id : agyRow(n) ? 'a:' + (n.id || n.agySessionId) : codexRow(n) ? 'x:' + codexIdOfRow(n) : 'o:' + n.file;
const liveName = v => engineView(v?.engine || 'claude').name;
export const liveOfKey = k => k.startsWith('o:') ? ompLiveOf(k.slice(2)) : k.startsWith('a:') ? agyLiveOf(k.slice(2)) : k.startsWith('x:') ? codexLiveOf(k.slice(2)) : cliLiveOf(k);
export const sameLiveKey = (a, b) => a.startsWith('o:') ? norm(a) === norm(b) : a === b;
// A terminal has a session open: the poll runs every 2 s while the page shows (loop), for its badge and transcript.
export const liveAny = () => Object.keys(S.live.sessions || {}).length > 0 || Object.keys(S.agyLive.sessions || {}).length > 0 || Object.keys(S.codexLive.sessions || {}).length > 0 || Object.keys(S.ompLive.sessions || {}).length > 0;
// A panel session's: the live poll leads once it answered, the store's own _cliLive (which also says whether the panel
// runs it too: conflict) covers the first seconds and the conflict.
export function cliLiveOfSession(s) {
  if (!s) return null;
  const view = engineView(s), id = s[view.key];
  if (!id) return null;
  const v = S[view.ready] ? view.live(id) : s[view.cachedLive || '_cliLive'];
  return v ? { ...v, engine: view.id, conflict: !!s[view.cachedLive || '_cliLive']?.conflict } : null;
}
export const liveKeyOfSession = s => {
  const view = engineView(s);
  return s?.[view.key] ? view.prefix + s[view.key] : '';
};
// Minutes since, for the row badge: renders come every 2 s while one is live, so seconds would rebuild rows needlessly.
const liveFor = iso => { const m = Math.floor(Math.max(0, Date.now() - Date.parse(iso)) / 60000); return isNaN(m) ? '' : m < 1 ? '<1 min' : m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };
const liveAgo = iso => { const s = Math.floor(Math.max(0, Date.now() - Date.parse(iso)) / 1000); return isNaN(s) ? '' : s < 60 ? s + ' s ago' : agoText(iso); };
const liveShort = v => v.takeover === 'running' ? 'Taking over…' : v.pendingTool ? 'May be waiting for you · ' + v.pendingTool : v.noProcess ? (v.status === 'busy' ? 'Written just now · working' : 'Written just now') : v.status === 'busy' ? STATUS.cliBusy + ' · ' + liveFor(v.since) : STATUS.cliIdle + ' · idle';
function liveTip(v) {
  const quiet = v.status === 'busy' && v.lastWrite && Date.now() - Date.parse(v.lastWrite) > 120000;
  const proc = v.noProcess ? 'Terminal process not found: the transcript was written just now' : `PID ${v.pid}${v.startedAt ? ', started ' + clock(v.startedAt) : ''}${v.uncertain ? ' (matched by start time, not certain)' : ''}`;
  return [`Open in ${liveName(v)} in a terminal${v.name ? ': ' + v.name : ''}`, proc, v.cwd ? 'Folder: ' + v.cwd : '', `${v.status === 'busy' ? 'Working' : 'Idle'} since ${clock(v.since)}`,
    v.lastWrite ? 'Last written ' + liveAgo(v.lastWrite) : '', v.pendingTool ? 'May be waiting for you in the terminal: ' + v.pendingTool : '',
    quiet ? 'Quiet for a while: nothing written for over 2 minutes' : '', v.takeover === 'idle' ? 'Takes over here once this turn ends' : '',
    v.takeoverError ? 'Takeover failed: ' + v.takeoverError : ''].filter(Boolean).join('\n');
}
export const liveBadge = (v, pill = false) => `<span class="cli-live ${v.pendingTool ? 'ask' : v.status}${pill ? ' pill' : ''}${S.online === false ? ' stale' : ''}" title="${esc(liveTip(v))}"><span class="pulse" aria-hidden="true"></span><span class="cli-live-t">${esc(liveShort(v))}${v.takeover === 'idle' ? ' · takeover queued' : ''}${v.takeoverError ? ' · takeover failed' : ''}</span></span>`;
// A history row's live fields: its badge, "Working now" while the terminal works, news since you looked, and "Taken
// over" for two minutes after a takeover moved it into the panel.
export function cliRow(n, sel) {
  const live = liveOfRow(n), key = liveKeyOfRow(n);
  return { live, working: live?.status === 'busy', cliId: key, unseen: 'f:' + n.file !== sel && attn.cli.get(key) || '', takenOver: !live && !!takenOf(n) };
}
// A takeover done in the last two minutes: { id: the panel session, at }.
const takenOf = n => !n ? null : claudeRow(n) ? S.live.taken?.[n.id] || null : agyRow(n) ? S.agyLive.taken?.[n.id || n.agySessionId] || null : codexRow(n) ? S.codexLive.taken?.[codexIdOfRow(n)] || null : (() => { const m = S.ompLive.taken || {}, k = norm(n.file); for (const f in m) if (norm(f) === k) return m[f]; return null; })();
export const takeoverButton = v => `<button class="btn sm primary takeover-btn" data-act="takeover" aria-label="Take over the session from the terminal" title="Close ${liveName(v)} in the terminal and continue here"><span aria-hidden="true">⇄</span> <span class="lbl">${v.takeover === 'idle' ? 'Takes over when done' : 'Take over'}</span></button>`;
export const takeoverItems = v => (v.takeover === 'idle' || v.takeover === 'error' ? '<button data-act="takeoverCancel">Cancel takeover</button>' : v.status === 'busy' && !v.uncertain && !v.noProcess ? '<button data-act="takeoverIdle">Take over when this turn ends</button>' : '') + '<button data-act="takeover">Take over now…</button>';
// What Take over acts on: the viewed history row's transcript, or the viewed panel session's Claude Code, Antigravity CLI, or OMP session.
export function takeoverTarget() {
  const c = current();
  if (c.kind === 'native') {
    const n = S.native.find(x => x.file === c.file) || S.previews.get(c.file); if (!n) return null;
    const view = engineView(n), id = view.historyId(n) || c.file;
    return { engine: view.id, file: c.file, id, key: view.prefix + id, live: view.live(id), title: n.title };
  }
  const s = c.kind === 'session' && S.store?.sessions.find(x => x.id === c.id);
  const view = engineView(s), id = s?.[view.key];
  if (!id) return null;
  return { engine: view.id, sessionId: s.id, file: view.sessionFile?.(id), id, key: view.prefix + id, live: cliLiveOfSession(s), title: s.title };
}
const takeoverBody = t => engineView(t).takeover(t);
const takeoverApi = t => '/' + engineView(t).id + '-sessions/takeover';
export function openTakeover() {
  const t = takeoverTarget(); if (!t) return;
  const v = t.live; if (!v) return doTakeover(t, 'now');
  const name = liveName(v), view = engineView(t), busy = v.status === 'busy';
  // Smart default: one button while the terminal is idle (or the match needs a confirmed PID), two while it works.
  const two = busy && v.takeover !== 'idle' && !v.uncertain && !v.noProcess;
  const lead = v.noProcess ? `The ${name} process that wrote this session could not be found (the process list could not be read). The session opens here; nothing is closed, so quit ${view.id} in the terminal yourself if it still runs.`
    : busy ? `${name} is working on this session right now. Taking over now closes it in the terminal at once and cuts off the step it is on; taking over when done waits for its turn to end.`
    : view.takeoverNote || `${name} closes in the terminal and the session continues here, with its model, permission mode and approvals managed from this panel.`;
  const unsure = v.uncertain ? `<p class="cli-unsure"><b>Check the process first:</b> which terminal omp has this session is matched by start time, not certain. Closing PID ${v.pid}${v.cwd ? ' in ' + esc(v.cwd) : ''}.</p>` : '';
  const win = features(t).transcriptEntries && !v.noProcess ? '<p class="muted">On Windows the terminal process is closed outright, without a chance to save; elsewhere it is asked to quit first.</p>' : '';
  const proc = v.noProcess ? 'Terminal process not found' : `Terminal${v.name ? ': ' + esc(v.name) : ''} · PID ${v.pid}${v.startedAt ? ' · started ' + esc(clock(v.startedAt)) : ''}`;
  const label = v.noProcess ? 'Open here' : v.uncertain ? 'Close PID ' + v.pid + ' and take over' : 'Take over';
  const m = modal('Take over from the terminal', `<p>${lead}</p>${unsure}<p class="muted">${proc}${v.pendingTool ? ' · may be waiting for you: ' + esc(v.pendingTool) : ''}</p>${win}<div class="question-actions takeover-actions" data-takeover-keys>${two ? '<button class="btn primary" data-act="takeoverGo" data-when="idle" title="Enter">Take over when done</button><button class="btn" data-act="takeoverGo" data-when="now" title="Shift+Enter">Take over now</button>' : `<button class="btn primary" data-act="takeoverGo" data-when="now" title="Enter">${label}</button>`}<button class="btn" data-modal-close title="Esc">Cancel</button></div>`);
  // Only on the dialog just opened: modal() refuses while another dialog is busy, and that one must not take it.
  if (m) m._takeover = t;
}
export async function doTakeover(t, when) {
  if (S.takingOver) return toast('A takeover is already in progress.', 'err');
  S.takingOver = true;
  try {
    const r = await api(takeoverApi(t), { ...takeoverBody(t), when, ...(t.live?.uncertain ? { pid: t.live.pid } : {}) }, { timeout: 45000 });
    if (r?.pending) { S.takeoverAsked.add(t.key); toast(`Takes over when ${liveName(t.live)} finishes its turn in the terminal`); S.liveAt = 0; await refresh(); return; }
    S.takeoverAsked.delete(t.key); toast(t.live?.noProcess ? 'Opened here: the terminal process was not found' : 'Taken over from the terminal'); S.liveAt = 0; await refreshNative();
    if (r?.id) location.hash = '#/s/' + r.id;
  } catch (e) { toast(e.message, 'err'); }
  finally { S.takingOver = false; }
}
export async function cancelTakeover(t) {
  try { await api(takeoverApi(t) + '/cancel', takeoverBody(t)); S.takeoverAsked.delete(t.key); toast('Takeover cancelled'); S.liveAt = 0; await refresh(); }
  catch (e) { toast(e.message, 'err'); }
}
// The terminal again: the panel stops its turn (if any) and the resume command goes to the clipboard (claude --resume,
// or omp --resume with the session file).
export async function handBack(s) {
  const busy = s.status === 'running' || s.status === 'queued', name = engineView(s).name;
  if (busy && !await askConfirmation(`${name} is working here. Stop it and hand the session back to the terminal?`)) return;
  if (busy && !await sessionAction({ type: 'abort' })) return;
  copy(`cd "${s.cwd}" && ${engineView(s).resume(s)}`, 'Command copied: paste it in a terminal');
}
// The read-only bar that stands in for the composer while a terminal has the session. Focused, Enter takes over when
// done (now while the terminal is idle), Shift+Enter now, Esc leaves it.
export function renderCliBar(v) {
  const bar = $('#cliBar'), wrap = $('.composer-wrap');
  if (!bar || !wrap) return;
  wrap.classList.toggle('cli-locked', !!v); bar.hidden = !v;
  if (!v) { setIfChanged(bar, ''); return; }
  const queued = v.takeover === 'idle', name = liveName(v);
  setIfChanged(bar, `<div class="cli-bar-text" tabindex="0" data-clibar role="note" aria-label="Read-only: open in ${name} in a terminal. Enter takes over when done, Shift+Enter now."><span class="long">${v.noProcess ? 'OMP wrote this session in a terminal just now.' : v.status === 'busy' ? name + ' is working on this session in a terminal.' : 'This session is open in ' + name + ' in a terminal.'} Take it over to write here.</span><span class="short">${v.status === 'busy' ? 'Working in a terminal' : 'Open in a terminal'}</span>${v.pendingTool ? `<span class="cli-ask">May be waiting for you there: ${esc(v.pendingTool)}</span>` : ''}${v.uncertain ? `<span class="cli-queued">Terminal process matched by start time: PID ${v.pid}</span>` : ''}${queued ? '<span class="cli-queued">Takes over here once its turn ends.</span>' : ''}${v.takeoverError ? `<span class="cli-err">Takeover failed: ${esc(v.takeoverError)}</span>` : ''}</div>${queued || v.takeoverError ? '<button class="btn" data-act="takeoverCancel">Cancel takeover</button>' : ''}<button class="btn primary takeover-btn" data-act="takeover" aria-label="Take over the session from the terminal">Take over</button>`);
}
// Polite announcements of terminal sessions starting and finishing (the badges themselves re-render).
function announce(text) {
  let el = $('#liveAnnounce');
  if (!el) { el = document.createElement('div'); el.id = 'liveAnnounce'; el.className = 'sr-only'; el.setAttribute('aria-live', 'polite'); document.body.appendChild(el); }
  el.textContent = text;
}
// A live key's title: its history row's, its panel session's, or the terminal session's own name.
function liveTitle(key, v) {
  if (key.startsWith('x:')) { const id = key.slice(2); return S.native.find(n => codexRow(n) && codexIdOfRow(n) === id)?.title || S.store?.sessions.find(s => s.codexThreadId === id)?.title || v?.name || 'Codex CLI session'; }
  if (key.startsWith('o:')) { const f = norm(key.slice(2)); return S.native.find(n => !claudeRow(n) && !agyRow(n) && !codexRow(n) && norm(n.file) === f)?.title || S.store?.sessions.find(s => s.sessionFile && norm(s.sessionFile) === f)?.title || 'OMP session'; }
  if (key.startsWith('a:')) { const id = key.slice(2); return S.native.find(n => agyRow(n) && (n.id === id || n.agySessionId === id))?.title || S.store?.sessions.find(s => s.agySessionId === id)?.title || v?.name || 'Antigravity CLI session'; }
  return S.native.find(n => claudeRow(n) && n.id === key)?.title || S.store?.sessions.find(s => s.claudeSessionId === key)?.title || v?.name || 'Claude Code session';
}
// The live key of the view, if it is one.
export function viewedCliId() {
  const c = current();
  if (c.kind === 'native') return liveKeyOfRow(S.native.find(x => x.file === c.file) || S.previews.get(c.file));
  return c.kind === 'session' ? liveKeyOfSession(S.store?.sessions.find(x => x.id === c.id)) : '';
}
// The history row or panel session a live key belongs to, as a hash.
function liveHash(key) {
  if (key.startsWith('x:')) { const id = key.slice(2), row = S.native.find(x => codexRow(x) && codexIdOfRow(x) === id); return row ? itemHash(row.managedId ? 's:' + row.managedId : 'f:' + row.file) : ''; }
  if (key.startsWith('o:')) { const f = norm(key.slice(2)), row = S.native.find(x => !claudeRow(x) && !agyRow(x) && !codexRow(x) && norm(x.file) === f); return row ? itemHash(row.managedId ? 's:' + row.managedId : 'f:' + row.file) : ''; }
  if (key.startsWith('a:')) { const id = key.slice(2), row = S.native.find(x => agyRow(x) && (x.id === id || x.agySessionId === id)); return row ? itemHash(row.managedId ? 's:' + row.managedId : 'f:' + row.file) : ''; }
  const row = S.native.find(x => claudeRow(x) && x.id === key); return row ? itemHash(row.managedId ? 's:' + row.managedId : 'f:' + row.file) : '';
}
function liveEnded(key, p, seen) {
  const title = liveTitle(key, p), name = liveName(p);
  announce(name + ' finished in a terminal: ' + title);
  if (seen || Date.now() - Date.parse(p.since) < 10000) return; // a short step is not news
  attn.cli.set(key, 'done');
  if (isDesktop || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try { const n = new Notification(name + ' finished in a terminal: ' + title, { body: 'OMP Control Room', tag: 'omp-cli-' + key, icon: '/favicon.svg?v=3' }); n.onclick = () => { window.focus(); const h = liveHash(key); if (h) location.hash = h; n.close(); }; } catch {}
}
// What changed between two answers of one engine's poll; pfx turns its ids into live keys ('' or 'o:').
function onLive(prev, next, pfx = '') {
  const looking = !document.hidden && (document.hasFocus?.() ?? true), viewing = looking ? viewedCliId() : '';
  const same = (a, b) => pfx ? norm(a) === norm(b) : a === b;
  for (const [id, p] of Object.entries(prev.sessions || {})) { const v = next.sessions[id], key = pfx + id; if (p.status === 'busy' && v?.status !== 'busy') liveEnded(key, p, same(key, viewing)); }
  for (const [id, v] of Object.entries(next.sessions)) {
    const p = prev.sessions?.[id], key = pfx + id;
    if (v.status === 'busy' && p?.status !== 'busy') { attn.cli.delete(key); if (p || prev.rev) announce(liveName(v) + ' is working in a terminal: ' + liveTitle(key, v)); }
    if (v.takeoverError && p?.takeoverError !== v.takeoverError) toast('Takeover failed: ' + v.takeoverError, 'err');
  }
  // A takeover that waited for the turn: the history list needs the new panel session, and the view moves there.
  for (const [id, x] of Object.entries(next.taken || {})) {
    if (prev.taken?.[id]) continue;
    S.nativeAt = 0;
    const key = pfx + id, asked = [...S.takeoverAsked].find(k => same(k, key));
    if (!asked) continue;
    S.takeoverAsked.delete(asked);
    toast('Taken over from the terminal', '', { label: 'Open', run: () => { location.hash = '#/s/' + x.id; } });
    if (same(key, viewedCliId()) && current().kind === 'native') location.hash = '#/s/' + x.id;
  }
}
// Per engine, the sequence of the newest request answered: an answer that arrives after a newer one (a poll still on its
// way while a takeover re-polled) is older than what is shown and must not lock or unlock the composer again.
const liveShown = {};
let liveSeq = 0;
// GET /api/claude-live and /api/omp-live with their ETags, at most every 1.8 s; resolves whether anything changed (null:
// not due yet).
export function pollLive() {
  if (!S.token || Date.now() - S.liveAt < 1800) return null;
  S.liveAt = Date.now();
  const one = (path, tagKey, stateKey, readyKey, pfx) => { const seq = ++liveSeq; return api(path, undefined, { etag: S[tagKey], timeout: 10000 }).then(d => {
    if (seq < (liveShown[stateKey] || 0)) return false;
    liveShown[stateKey] = seq;
    if (!d) return false;
    const next = { rev: d.rev || 0, sessions: d.sessions || {}, taken: d.taken || {} }, prev = S[stateKey];
    // An answer without an ETag (an older companion, a proxy) can repeat itself: only a change renders.
    if (S[readyKey] && JSON.stringify(next) === JSON.stringify(prev)) return false;
    S[stateKey] = next; S[readyKey] = true;
    onLive(prev, next, pfx); return true;
  }, () => false); };
  return Promise.all([one('/claude-live', 'liveTag', 'live', 'liveReady', ''), one('/agy-live', 'agyLiveTag', 'agyLive', 'agyLiveReady', 'a:'), one('/codex-live', 'codexLiveTag', 'codexLive', 'codexLiveReady', 'x:'), one('/omp-live', 'ompLiveTag', 'ompLive', 'ompLiveReady', 'o:')]).then(r => r.some(Boolean));
}
// The viewed history row while a terminal has it (and once more after): its transcript again, a 304 while the file and
// its terminal state are unchanged. Resolves whether it changed.
export async function refreshLivePreview() {
  const c = current();
  if (c.kind !== 'native' || !S.previews.has(c.file) || previewLoading.has(c.file) || Date.now() - (S.previewAt || 0) < 1500) return false;
  const pv = S.previews.get(c.file);
  if (pv.error) return false;
  const view = engineView(pv), id = view.historyId(pv) || c.file;
  const live = !!view.live(id);
  if (!live && !S.previewLive.has(c.file)) return false;
  if (live) S.previewLive.add(c.file); else S.previewLive.delete(c.file);
  S.previewAt = Date.now();
  const tag = S.previewTags.get(c.file) || { tag: pv.tag || '' }; S.previewTags.set(c.file, tag);
  const path = '/' + view.id + '-sessions/preview?' + (view.previewById ? 'id=' + encodeURIComponent(id) : 'file=' + encodeURIComponent(c.file));
  try { const next = await api(path, undefined, { etag: tag }); if (!next) return false; S.previews.set(c.file, next); S.lastSig = ''; return true; }
  catch { return false; }
}

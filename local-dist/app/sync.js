// Keeping up with the companion: the event stream, polling and rendering what changed.
import { attn, checkAttention } from './attention.js';
import { RESTARTED } from './restart.js';
import {
  flushDrafts, mergeStore, mergeTx, pullDraft, quiet, refreshJobs, retryDrafts, waitForDrafts,
} from './services.js';
import { renderAutoShutdown } from './status-pills.js';
import { checkOwnDrafts } from '../composer/draft-actions.js';
import { voiceSession } from '../composer/voice.js';
import { api } from '../core/api.js';
import { lean } from '../core/device.js';
import { syncUi } from '../core/preferences.js';
import { clientHeaders } from '../core/protocol.js';
import { S } from '../core/state.js';
import { liveAny, pollLive, refreshLivePreview } from '../engines/live.js';
import { renderHomeRecent } from '../home/folders.js';
import { firstSeen } from '../panel/activity.js';
import { btwLatest } from '../panel/btw.js';
import { current, holdItems, listItems, panelSessions } from '../sessions/model.js';
import { refreshUpdater } from '../settings/page.js';
import { renderList } from '../sidebar/list.js';
import { PAGE_SIZE } from '../thread/transcript-pages.js';
import { update } from '../thread/view.js';

// /state?session=<id> sends messages only for the viewed session (for a Changes page, its parent); the rest stay summaries.
export const stateSession = () => { const c = current(); return c.kind === 'session' ? c.id : c.kind === 'changes' && c.parent.startsWith('s:') ? c.parent.slice(2) : ''; };

export let stateSeq = 0, stateShown = 0, renderedAt = 0;
// The automatic restart happened (a new instance answers): save the drafts, then reload like restartCompanion.
function followAutoRestart(was, now) {
  if (!(was?.autoRestart?.on || was?.autoRestart?.firing) || !now.instance || now.instance === was.instance) return;
  void flushDrafts().finally(waitForDrafts).finally(() => { try { sessionStorage.setItem(RESTARTED, '1'); } catch {} location.reload(); });
}
// Live state and HTTP fallback share a reducer. Never apply an HTTP reply
// over a WebSocket subscription that has already claimed its base revisions.
const heldTx = view => S.tx?.session === view ? S.tx : S.txPrev.get(view);
const revision = delta => delta ? delta.epoch + '.' + delta.rev : '';
function applyState(st, view, held, seq, tag) {
  const merged = mergeStore(st, view);
  if (!merged || !mergeTx(merged, view, !!st.sx, held)) return false;
  followAutoRestart(S.store, merged);
  S.store = merged; S.stateTag = tag; checkOwnDrafts(seq);
  return true;
}
export let stream = null, connecting = false, retryAt = 0, failures = 0;
export function stopStream() {
  stream?.close(); stream = null; S.protocol = null; retryAt = failures = 0;
}
function streamLost() {
  stream = null;
  retryAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(failures++, 5));
}
function acceptFrame(st, view) {
  if (!st.sx || !applyState(st, view, heldTx(view), ++stateSeq, '')) {
    S.tx = S.sx = null; S.txPrev.delete(view); S.stateTag = '';
    throw new Error('The state stream needs a full snapshot.');
  }
  stateShown = stateSeq;
  failures = 0;
  S.online = true; S.fails = 0; retryDrafts();
  if (document.hidden) { checkAttention(); renderedAt = 0; }
  else if (!quiet(st) || !renderedAt) void renderFrame().catch(() => { renderedAt = 0; });
}
async function connectStream() {
  if (stream || connecting || typeof WebSocket !== 'function' || !S.token || Date.now() < retryAt) return;
  const token = S.token;
  connecting = true;
  try {
    const schema = S.protocol || await api('/protocol', undefined, { timeout: 8000 });
    if (token !== S.token) return;
    S.protocol = schema;
    if (String(schema.version) !== clientHeaders['X-OMP-Protocol'] || !schema.capabilities?.includes('stream')) return;
    const [{ stateStream }, { ticket }] = await Promise.all([import('../core/state-stream.js'), api('/stream-ticket', {}, { timeout: 8000 })]);
    if (token !== S.token || !ticket) return;
    stream = stateStream({
      ticket, accept: acceptFrame, disconnected: streamLost,
      read: () => {
        const session = stateSession();
        return { session, store: revision(S.sx), since: revision(heldTx(session)), od: 1, limit: PAGE_SIZE };
      },
    });
  } catch { streamLost(); } finally { connecting = false; }
}
// OMP's own session list (the sidebar's history) loads every 20 s, alongside /state instead of after it, and conditionally:
// an unchanged list is a 304 that keeps S.native. The list is taken when its reply lands, with the ETag api() just kept:
// a refresh that drops its /state reply must not drop the list too, or every later load is a 304 for a list never shown.
// Only the refresh that started the load waits for it (and hands it, nat, to its whole-transcript refetch): any other
// refresh (a view switch, the one after a send) renders on its own /state reply.
// poll: a timer tick (loop). A poll that brings nothing new (304, or an empty delta) renders nothing while nothing works:
// only "ago" labels could change then, and those still render every 10 s. While something works its running timer ticks
// on every poll, as before. A poll of a hidden page renders nothing at all. Other callers always render: they may have
// changed the page.
export async function refresh(poll = false, nat = null) {
  const seq = ++stateSeq, etag = { tag: S.stateTag }, view = stateSession(), held = heldTx(view), online = S.online;
  let fresh = !poll;
  if (Date.now() - S.nativeAt > 20000) { S.nativeAt = Date.now(); const tag = S.nativeTag ||= { tag: '' }; nat = api('/omp-sessions', undefined, { etag: tag }).then(d => { if (!d || S.nativeTag !== tag) return false; S.native = d.sessions; S.nativeReady = true; return true; }, () => false); }
  const lp = pollLive();
  if (stream?.active) {
    if (!await stream.refresh(poll)) {
      if (S.token) return refresh(poll, nat);
      return;
    }
  } else try {
    const token = S.token;
    const st = await api('/state?session=' + encodeURIComponent(view) + (view ? '&since=' + (held ? revision(held) + '&od=1' : '') + '&limit=' + PAGE_SIZE : '') + '&store=' + revision(S.sx), undefined, { etag });
    if (token !== S.token) return;
    // The stream opened meanwhile and owns the revisions: callers still get a state asked for after their change.
    if (stream?.active) return refresh(poll, nat);
    if (st && !st.sx && !st.sessions) { S.stateTag = ''; throw new Error('The companion sent an incomplete reply.'); }
    S.online = true; S.fails = 0; retryDrafts();
    if (seq > stateShown) {
      stateShown = seq;
      if (st && !applyState(st, view, held, seq, etag.tag)) { S.stateTag = ''; void refresh(false, nat); return; }
      if (st && !quiet(st)) fresh = true;
    }
    void connectStream();
  } catch (e) { if (stream?.active) return refresh(poll, nat); S.online = false; S.fails = (S.fails || 0) + 1; if (e.auth) return; }
  if (nat && await nat) fresh = true;
  if (lp && await lp) fresh = true;
  if (await refreshLivePreview()) fresh = true;
  // Hidden (a background tab, the desktop app in the tray): only the title badge and notifications follow (checkAttention);
  // showing the page refreshes it (visibilitychange), and renderedAt = 0 has the first visible poll render regardless.
  // The viewed session's subagent starts (firstSeen) are still noted, as a render would: what started while hidden
  // keeps its running time.
  if (poll && document.hidden) { if (current().kind === 'session') for (const a of S.store?.sessions.find(x => x.id === view)?.subagentList || []) if (a.id) firstSeen(a.id); checkAttention(); renderedAt = 0; return; }
  if (!fresh && S.online === online && !busyNow() && Date.now() - renderedAt < 10000) {
    // A tab looked at again still takes its sessions off the title badge and out of the sidebar marks.
    const unseen = [...attn.unseen.keys()].join();
    checkAttention();
    if ([...attn.unseen.keys()].join() === unseen) return;
  }
  await renderFrame();
  // An explicit /live start refresh can land while the idle poll is still seconds away.
  if (!poll && !looping && !document.hidden && voiceSession()?._live) {
    clearTimeout(loopTimer);
    loopTimer = setTimeout(loop, VOICE_POLL_MS);
  }
}
// One render per frame: refreshes that land together (a poll, a send's own refresh, the page shown again, the network
// back) render once, at the next frame, from the newest state then, instead of each laying the page out in turn. A
// hidden page gets no frames: it renders at once.
let frameRender = null;
function renderFrame() {
  if (frameRender) return frameRender;
  if (document.hidden || typeof requestAnimationFrame !== 'function') { renderNow(); return Promise.resolve(); }
  let done = false;
  const p = new Promise((ok, fail) => requestAnimationFrame(() => { done = true; frameRender = null; try { renderNow(); ok(); } catch (e) { fail(e); } }));
  if (!done) frameRender = p;
  return p;
}
function renderNow() {
  syncUi();
  checkAttention(); // first: the sidebar marks what checkAttention finds new
  const kind = current().kind;
  // The sidebar and launcher's workspace cards share the same snapshot.
  if (kind === 'home') holdItems(listItems());
  try {
    renderList(); renderAutoShutdown();
    update();
    void pullDraft();
    if (kind === 'home') renderHomeRecent();
  } finally { holdItems(null); }
  renderedAt = Date.now(); // only once rendered: a render that throws is retried on the next poll
}
export const refreshNative = () => { S.nativeAt = 0; return refresh(); };
// Something works: polls come every 1.2 s and each renders.
const busyNow = () => panelSessions().some(s => s.status === 'running' || s.status === 'queued' || s._btw?.some(r => btwLatest(r).status === 'running') || s.uiRequests?.some(q => q.method === 'custom'));
// loopTimer: the next poll's timer, so the network coming back (resync) can bring a long offline backoff forward.
const VOICE_POLL_MS = 180;
let loopTimer = 0, looping = false;
export async function loop() {
  looping = true;
  try {
    if (S.token) { await refresh(true); if (current().kind === 'settings' && S.ompUpdate.status === 'running') await refreshUpdater(); if (current().kind === 'tools' && S.tools.jobs.some(j => j.status === 'running')) await refreshJobs(); }
  } catch (e) { console.error('Refresh failed:', e); } finally { // a render that throws must not end polling for good
    looping = false;
    const busy = busyNow();
    // Back off while the companion is unreachable instead of hammering it every second. Hidden: every 8 s for the title
    // badge and notifications; a lean screen (a phone) 30 s, which shows neither while hidden and resyncs when shown.
    loopTimer = setTimeout(loop, S.online === false ? Math.min(30000, 1000 * 2 ** S.fails) : document.hidden ? (lean() ? 30000 : 8000) : voiceSession()?._live ? VOICE_POLL_MS : busy ? 1200 : liveAny() ? 2000 : 3500);
  }
}
// The page shown again, the network back (Wi-Fi ↔ cellular, Tailscale reconnecting) or restored from the back/forward
// cache: one refresh, a delta against what is held (since=, store=, ETags); events that fire together while it runs add
// nothing. A poll waiting out an offline backoff runs now instead, and its timer then follows the usual cadence.
let resyncing = null;
export function resync() {
  if (!S.token || document.hidden || resyncing) return;
  if (S.online === false && !looping) { clearTimeout(loopTimer); S.fails = 0; resyncing = loop(); }
  else resyncing = refresh();
  resyncing.catch(() => {}).finally(() => { resyncing = null; });
}

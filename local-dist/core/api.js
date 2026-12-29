// Requests to the companion: the authenticated JSON client, the access token and the desktop app's sign-in.
import { route } from '../app/router.js';
import { askConfirmation, leaveScreen, messageSearch } from '../app/services.js';
import { refreshNative, stopStream } from '../app/sync.js';
import { clientHeaders } from './protocol.js';
import { KEY, S, metaToken, newInbox } from './state.js';
import { renderHome, starting } from '../home/start-composer.js';

// Only the native main window installs this callback. If the stored credential
// has expired, allow one initial retry without reconnecting after Disconnect.
let desktopRequest = window.ompRequestDesktopConnection;
export const requestDesktopConnection = () => {
  if (!desktopRequest || S.token) return;
  const request = desktopRequest;
  desktopRequest = null;
  setTimeout(() => { if (!S.token) request(); }, 0);
};

// A reply's JSON body, calling `progress` as its chunks arrive. They are counted off a clone: Chromium reports a fetch
// whose body a stream reader read to the end as canceled (ERR_ABORTED) about half the time, never one read by res.json().
async function readJson(res, progress) {
  const reader = res.body && res.clone?.().body?.getReader?.();
  if (reader) (async () => { while (!(await reader.read()).done) progress(); })().catch(() => {});
  return res.json();
}
// `token` probes a pasted token without adopting it; `etag` ({ tag }) makes the GET conditional and resolves null on 304.
// `keepalive` lets the request outlive the page (a closing tab); browsers cap such bodies at 64 KB, so larger ones go as usual.
// A refused request's error carries its HTTP status.
// `timeout` covers the reply's headers, then each stretch of its body that brings nothing: a slow link that keeps
// delivering finishes a big first /state (1 MB takes 40 s at 200 kbit/s), a stalled one still fails. Where there is no
// AbortController (the tests' stand-ins), it covers the whole request.
export async function api(p, body, { timeout = 30000, token = S.token, etag, keepalive = false, budgetConfirmed = false } = {}) {
  if (!token) throw Object.assign(new Error('Not connected.'), { auth: true });
  const json = body === undefined ? undefined : JSON.stringify(body);
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  let res, data, last = Date.now(), timer;
  const idle = () => { const left = last + timeout - Date.now(); if (left > 0) timer = setTimeout(idle, left); else ac.abort(); };
  const failed = e => new Error(/^(Timeout|Abort)Error$/.test(e?.name) ? 'The companion did not answer in time.' : 'The companion is not reachable.');
  if (ac) timer = setTimeout(idle, timeout);
  try {
    try {
      res = await fetch('/api' + p, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...clientHeaders, ...(budgetConfirmed ? { 'X-OMP-Budget': 'confirm' } : {}), Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(etag?.tag ? { 'If-None-Match': etag.tag } : {}) },
        body: json,
        signal: ac ? ac.signal : AbortSignal.timeout(timeout),
        ...(keepalive && json && json.length < 60000 ? { keepalive: true } : {}),
      });
    } catch (e) { throw failed(e); }
    const role = res.headers?.get?.('X-OMP-Role');
    if (token === S.token && role && S.role !== role) {
      S.role = role;
      document.body?.classList?.toggle('reader', role === 'read');
      if (role === 'read' && starting()) renderHome();
    }
    last = Date.now();
    // Drain the empty body: Chrome cancels a fetch whose body is never read (DevTools/Puppeteer log every 304 as ERR_ABORTED).
    if (res.status === 304) { await res.text().catch(() => {}); return null; }
    // A body that does not arrive whole (timed out, the link dropped) fails the request: taken as an empty reply, an
    // empty store would stick, its ETag making every later poll a 304. Only a body that is not JSON reads as {}.
    try { data = await readJson(res, () => { last = Date.now(); }); }
    catch (e) { if (res.ok && e?.name !== 'SyntaxError') throw failed(e); data = {}; }
  } finally { if (ac) clearTimeout(timer); }
  if (res.status === 402 && data.code === 'BUDGET_LIMIT' && body && !budgetConfirmed && token === S.token) {
    if (await askConfirmation(data.error, 'Send anyway')) return api(p, body, { timeout, token, etag, keepalive, budgetConfirmed: true });
  }
  if (res.status === 401) {
    if (token !== S.token) throw Object.assign(new Error('That password or token was not accepted. Check it and try again.'), { auth: true });
    // No-token mode: the page's embedded token goes stale when the companion restarts; a reload carries the new one.
    if (metaToken && token === metaToken) { location.reload(); throw Object.assign(new Error('Reconnecting to the restarted companion…'), { auth: true }); }
    setToken(''); requestDesktopConnection(); throw Object.assign(new Error('The password or connection token is no longer valid. Enter it again or request a new device token.'), { auth: true });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `The companion rejected the request (HTTP ${res.status}).`), { status: res.status, code: data.code });
  if (etag) etag.tag = res.headers?.get?.('ETag') || '';
  return data;
}
export function setToken(t) {
  if (S.token !== t) {
    S.role = undefined; S.inbox = newInbox();
    document.body?.classList?.remove('reader');
    stopStream();
  }
  S.token = t;
  try { t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY); } catch {}
  if (!t) { messageSearch.clear(); S.store = null; S.native = []; S.nativeTag = null; S.online = null; S.stateTag = ''; S.tx = null; S.txPrev.clear(); S.sx = null; leaveScreen(); }
  route();
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initApi() {
  // The native window supplies its owner token only to this PC's dashboard after load.
  window.ompDesktopConnect = token => {
    if (token && !S.token) { setToken(token); refreshNative(); }
  };
}

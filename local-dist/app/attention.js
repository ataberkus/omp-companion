// Notifications, the title badge, and catching up when the page is shown again.
import { backupDrafts, flushDrafts, pushSettings, tasksUI, thread } from './services.js';
import { resync, stopStream } from './sync.js';
import { resumeEnhance } from '../composer/enhance.js';
import { S } from '../core/state.js';
import { liveOfKey, sameLiveKey, viewedCliId } from '../engines/live.js';
import { engineView } from '../engines/views.js';
import { usagePoll } from '../panel/usage.js';
import { current } from '../sessions/model.js';
import { renderSettings } from '../settings/page.js';
import { renderList } from '../sidebar/list.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

// A session needs you when it settles for review, fails, or asks a question. It counts in the title badge until you open
// it in a visible, focused tab. The desktop app shows native notifications itself (meta omp-desktop), so pages there skip these.
export const isDesktop = !!document.querySelector('meta[name="omp-desktop"]');
// cli: Claude Code sessions (by session id) whose terminal turn ended while you were not looking (onLive).
export const attn = { prev: null, unseen: new Map(), cli: new Map(), asked: false };
const ATTN_VERB = { review: 'is ready for review', error: 'failed', question: 'is asking a question' };
// A run that started and ended between two polls never shows as running here; its new workFinishedAt still marks it.
const attnKind = (s, p) => {
  if ((s.uiRequests?.length || 0) > p.q) return 'question';
  const ended = p.st === 'running' || p.st === 'queued' || (!!s.workFinishedAt && s.workFinishedAt !== p.fin);
  return s.status === 'error' && (p.st !== 'error' || ended) ? 'error' : s.status === 'review' && ended ? 'review' : '';
};
export function checkAttention() {
  if (!S.store) return;
  tasksUI.warn();
  const list = S.store.sessions.filter(s => !s.hidden), c = current();
  const looking = !document.hidden && (document.hasFocus?.() ?? true);
  const viewing = looking ? (c.kind === 'session' ? c.id : c.kind === 'changes' && c.parent.startsWith('s:') ? c.parent.slice(2) : '') : '';
  if (attn.prev) for (const s of list) {
    const p = attn.prev.get(s.id), kind = p && attnKind(s, p);
    if (kind && s.id !== viewing) { attn.unseen.set(s.id, kind); notifyAttention(s, kind); }
  }
  attn.prev = new Map(list.map(s => [s.id, { st: s.status, q: s.uiRequests?.length || 0, fin: s.workFinishedAt }]));
  // Seen, or no longer waiting: back at work without a question, completed, or gone.
  for (const id of [...attn.unseen.keys()]) { const s = list.find(x => x.id === id); if (!s || id === viewing || s.status === 'done' || (s.status === 'running' && !s.uiRequests?.length)) attn.unseen.delete(id); }
  const viewingCli = looking ? viewedCliId() : '';
  for (const id of [...attn.cli.keys()]) if (sameLiveKey(id, viewingCli) || liveOfKey(id)?.status === 'busy') attn.cli.delete(id);
  const badge = attn.unseen.size + attn.cli.size, title = (badge ? `(${badge}) ` : '') + 'OMP Control Room';
  if (document.title !== title) document.title = title;
}
function notifyAttention(s, kind) {
  if (pushSettings.enabled()) return;
  if (isDesktop || typeof Notification === 'undefined') return;
  if (Notification.permission === 'default' && !attn.asked && !document.hidden) { attn.asked = true; toast(`${s.title} ${ATTN_VERB[kind]}. Get a notification next time?`, '', { label: 'Allow notifications', run: askNotify }); return; }
  if (Notification.permission !== 'granted') return;
  const detail = kind === 'question' ? s.uiRequests?.at(-1)?.title : kind === 'error' ? s.error : '';
  // Mobile Chrome only allows notifications from a service worker and throws here; the title badge still counts it.
  try { const n = new Notification(`${s.title} ${ATTN_VERB[kind]}`, { body: detail || ((engineView(s).chip ? engineView(s).name + ' · ' : '') + 'OMP Control Room'), tag: 'omp-' + s.id, icon: '/favicon.svg?v=3' }); n.onclick = () => { window.focus(); location.hash = '#/s/' + s.id; n.close(); }; } catch {}
}
// Must run from a click: browsers ignore permission requests made without a user gesture.
export function askNotify() {
  if (typeof Notification === 'undefined') return;
  Promise.resolve(Notification.requestPermission()).then(p => { toast(p === 'granted' ? 'Notifications on' : 'Notifications are blocked for this page', p === 'granted' ? '' : 'err'); if (current().kind === 'settings') renderSettings(); }).catch(() => {});
}
// A phone switching apps or a closing tab may never run the 700 ms draft debounce (frozen or gone): save pending drafts
// now. Drafts the companion has not confirmed (offline, a save under way) are also kept in this tab (backupDrafts), and
// where the thread was read (saveScroll), for a page the phone discards or reloads meanwhile.
const away = () => { backupDrafts(); thread.saveScroll(); void flushDrafts({ keepalive: true }); };

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initAttention() {
  window.addEventListener('focus', checkAttention);
  // Hidden tabs (and the desktop app in the tray) poll every 8 s (a phone 30 s); catch up at once when shown again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { resync(); resumeEnhance(); } usagePoll(); });
  // Wi-Fi ↔ cellular, a Tailscale reconnect, or the page back from the back/forward cache: catch up at once. Gone offline:
  // the dot and the topbar say so now, instead of at the next failed poll; what is on screen stays as it is.
  addEventListener('online', () => { resync(); resumeEnhance(); });
  addEventListener('offline', () => { stopStream(); if (S.token && S.online !== false) { S.online = false; renderList(); update(); } });
  addEventListener('pageshow', e => { if (e.persisted) { resync(); resumeEnhance(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden) away(); });
  window.addEventListener('pagehide', away);
}

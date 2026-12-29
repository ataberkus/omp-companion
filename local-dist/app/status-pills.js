// Offline, automatic shutdown and automatic restart notices.
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { isWorking } from '../sessions/model.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

// Polls fail silently; phone users never see the sidebar dot, so say it in the view's meta line.
export const offlinePill = () => S.online === false ? '<span class="pill error">Offline — retrying</span>' : S.role === 'read' ? '<span class="pill">Read-only</span>' : '';
// "Shut down PC when all work is done" or "Restart companion when all work is done" (never both) while armed: in the view's meta line (phones) and the sidebar; clicking cancels it.
const workLeft = () => (S.store?.sessions || []).filter(isWorking).length;
export function autoShutdownPill() {
  const a = S.store?.autoShutdown, r = S.store?.autoRestart;
  if (r?.firing) return '<span class="pill queued">Restarting the companion…</span>';
  if (r?.on) return '<button type="button" class="btn-reset pill queued" data-act="autoRestartOff" title="Cancel the automatic restart">Companion restarts when work is done ✕</button>';
  if (a?.firing) return '<span class="pill error">Shutting down the PC…</span>';
  return a?.on ? `<button type="button" class="btn-reset pill queued" data-act="autoShutdownOff" title="Cancel the automatic shutdown">PC shuts down when work is done ✕</button>` : '';
}
let autoShutdownSeen = null; try { autoShutdownSeen = localStorage.getItem('omp-auto-shutdown-error'); } catch {}
let autoRestartSeen = null; try { autoRestartSeen = localStorage.getItem('omp-auto-restart-error'); } catch {}
export function renderAutoShutdown() {
  const a = S.store?.autoShutdown, r = S.store?.autoRestart, el = $('#autoShutdown'), n = workLeft();
  // A refused automatic shutdown is reported once per browser, like the toast of a refused Shut down PC.
  if (a?.error && a.error.at !== autoShutdownSeen) { autoShutdownSeen = a.error.at; try { localStorage.setItem('omp-auto-shutdown-error', a.error.at); } catch {} toast(a.error.message, 'err'); }
  if (r?.error && r.error.at !== autoRestartSeen) { autoRestartSeen = r.error.at; try { localStorage.setItem('omp-auto-restart-error', r.error.at); } catch {} toast('The companion could not restart: ' + r.error.message, 'err'); }
  if (!el) return;
  const restarting = !!(r?.on || r?.firing), left = n ? ` · ${n} ${n === 1 ? 'session' : 'sessions'} working` : '';
  el.classList.toggle('restart', restarting);
  setIfChanged(el, r?.firing ? '<span>Restarting the companion…</span>'
    : r?.on ? `<span title="Waits until no session is running or queued and no live call, compaction, handoff or shell command is in progress.">Companion restarts when all work is done${left}</span><button type="button" class="link" data-act="autoRestartOff">Cancel</button>`
    : a?.firing ? '<span>Shutting down the PC…</span>'
    : a?.on ? `<span title="Waits until no session is running or queued and no live call, compaction, handoff or shell command is in progress. Queued messages of a stopped session wait for your next message and don't hold it.">PC shuts down when all work is done${left}</span><button type="button" class="link" data-act="autoShutdownOff">Cancel</button>` : '');
  el.hidden = !a?.on && !a?.firing && !restarting;
}

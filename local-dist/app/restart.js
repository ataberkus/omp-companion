// Restarting the companion, installing an app update, and the notice shown after either reload.
import { flushDrafts } from './services.js';
import { api } from '../core/api.js';
import { S } from '../core/state.js';
import { toast } from '../ui/toast.js';

// start.bat or the desktop app starts the companion again on the same port and token; wait until a new process (new instance id) answers.
// Then reload: this page still runs the app.js it loaded, so dashboard changes (and new companion APIs) take effect
// only with a fresh page. Pending composer drafts are saved first, so the reload brings them back.
export async function restartCompanion() {
  const before = S.store?.instance;
  await flushDrafts();
  try { await api('/restart', {}, { timeout: 60000 }); } catch (e) { toast(e.message, 'err'); return; }
  toast('Restarting the companion…');
  for (const end = Date.now() + 120000; Date.now() < end;) {
    await new Promise(r => setTimeout(r, 1000));
    let st;
    try { st = await api('/state?session=', undefined, { timeout: 3000 }); } catch (e) { if (e.auth) return; continue; }
    if (st?.instance && st.instance !== before) { try { sessionStorage.setItem(RESTARTED, '1'); } catch {} location.reload(); return; }
  }
  toast('The companion did not come back within 2 minutes. Check the start.bat window or the OMP Control Room app on that computer.', 'err');
}
// Set just before the reload that follows Restart companion; the reloaded page says the restart worked.
export const RESTARTED = 'omp-restarted';
// Set just before the reload after an app update; the reloaded page says whether the version changed.
const UPDATED = 'omp-app-updated';
// Check for updates and update, from this page (a phone included): the app checks, downloads, installs and restarts
// into a newer version without asking. The page reconnects on the same port and token, then reloads with the new
// dashboard. Nothing found or a failure stays here as a toast; the app shows its own error window on the PC.
export async function appUpdate() {
  const instance = S.store?.instance, version = S.store?.appVersion || '';
  toast('Checking for updates…');
  let r;
  try { r = await api('/app-update', {}, { timeout: 90000 }); } catch (e) { toast(e.message, 'err'); return; }
  if (r.state === 'up-to-date') return toast(r.current ? `OMP Control Room ${r.current} is up to date.` : 'OMP Control Room is up to date.');
  if (r.state === 'error') return toast(r.error?.title ? `${r.error.title}. ${r.error.advice || ''}`.trim() : 'The update check failed.', 'err');
  if (r.state !== 'downloading' && r.state !== 'installing') return toast('The update check gave no answer. Try again.', 'err');
  toast(`Updating to ${r.version}. The app restarts when it is ready; this page follows.`);
  // The companion stops for the install and comes back on the same port and token: poll its instance id until a new
  // companion answers, then reload so this page runs the new version's dashboard. Up to an hour: the runtime download
  // can be large. /api/instance is tiny, unlike a state poll every 3 s.
  for (const end = Date.now() + 60 * 60 * 1000; Date.now() < end;) {
    await new Promise(done => setTimeout(done, 3000));
    let st;
    try { st = await api('/instance', undefined, { timeout: 5000 }); } catch (e) { if (e.auth) return; continue; }
    if (st?.instance && st.instance !== instance) {
      const next = st.appVersion || '';
      try { sessionStorage.setItem(UPDATED, JSON.stringify({ version: next && next !== version ? next : '' })); } catch {}
      location.reload();
      return;
    }
  }
  toast('The app did not come back within an hour. Check it on that computer.', 'err');
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initRestart() {
  try { if (sessionStorage.getItem(RESTARTED) === '1') { sessionStorage.removeItem(RESTARTED); toast('The companion restarted. Paused sessions continue when you send a message.'); } } catch {}
  // The reload after an app update (appUpdate): its JSON says the version when it changed, so a failed update does not
  // claim success. Anything else (an older page's storage) is ignored.
  try {
    const raw = sessionStorage.getItem(UPDATED);
    if (raw !== null) {
      sessionStorage.removeItem(UPDATED);
      const done = JSON.parse(raw);
      toast(done?.version ? `OMP Control Room updated to ${done.version}.` : 'OMP Control Room restarted.');
    }
  } catch {}
}

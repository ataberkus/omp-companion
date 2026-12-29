// Starting a session, and the choices each workspace remembers.
import { route } from '../app/router.js';
import { refresh } from '../app/sync.js';
import { loadLS, saveLS, trimObj } from '../changes/review.js';
import { attached, imagePayload } from '../composer/images.js';
import { attachLoading } from '../composer/pdf.js';
import { api } from '../core/api.js';
import { $, norm } from '../core/format.js';
import { S } from '../core/state.js';
import { homeStartBody } from './draft-start.js';
import { goFolder } from './folders.js';
import { confirmBigCopy } from './isolation.js';
import { renderHome, startFolders, starting } from './start-composer.js';
import { current } from '../sessions/model.js';
import { toast } from '../ui/toast.js';

export async function startSession() {
  const l = S.home.listing, view = S.view;
  // Enter can come before the workspace has opened: goFolder starts the session then.
  if (!l && S.home.prompt.trim()) S.home.startIn = S.home.opening;
  if (!l || S.sending.has(view)) return;
  // The page can open an empty session; in the inbox an empty box means there is nothing to start yet.
  if (current().kind === 'inbox' && !S.home.prompt.trim() && !attached().length) { $('#homePrompt')?.focus(); return; }
  if (attachLoading(attached())) return toast('Wait until the attachments finish loading.');
  if (!await confirmBigCopy(l)) return;
  if (S.home.listing !== l || S.sending.has(view)) return;
  S.enhanceUndo.delete(view);
  S.sending.set(view, {}); renderHome();
  const attachment = attached();
  S.attachments = S.attachments.filter(a => a.view !== view);
  try {
    const s = await api('/quick-start', { ...homeStartBody(l), prompt: S.home.prompt, ...imagePayload(attachment) }, { timeout: 90000 });
    S.home.prompt = ''; rememberWsDefaults(l.path);
    await refresh();
    location.hash = '#/s/' + s.id;
  } catch (e) {
    S.attachments.push(...attachment.map(a => ({ ...a, view })));
    toast(e.message, 'err');
  }
  S.sending.delete(view);
  if (starting()) renderHome();
}
// New-session choices per folder (worktree, launch options, model), so a workspace starts the way it did last time.
// Kept in this browser. Launch options and model are saved by a start, and a folder with none saved keeps the current
// ones. The worktree box is saved whenever it is ticked or unticked, and a folder always shows its own: unticked unless
// it was last ticked there (never carried over from the folder before, and anything but a saved true reads as unticked).
export function rememberWsDefaults(path) {
  const all = loadLS('omp-ws-defaults', {}), k = norm(path);
  delete all[k];
  all[k] = { isolate: S.home.isolate === true, launch: S.home.launch || null, model: S.home.model || '', thinking: S.home.thinking || '' };
  trimObj(all, 100); saveLS('omp-ws-defaults', all);
}
export function rememberWsIsolate(path, on) {
  const all = loadLS('omp-ws-defaults', {}), k = norm(path), d = all[k];
  delete all[k];
  all[k] = { ...(d && typeof d === 'object' ? d : {}), isolate: on === true };
  trimObj(all, 100); saveLS('omp-ws-defaults', all);
}
export function applyWsDefaults(path) {
  const d = loadLS('omp-ws-defaults', {})[norm(path)];
  S.home.isolate = d?.isolate === true;
  if (!d || !('model' in d)) return;
  S.home.launch = d.launch || undefined; S.home.model = d.model || ''; S.home.thinking = d.thinking || '';
}
// New session: the inbox's message box, in this workspace when one is named. With no workspace yet, the folder page.
export function newSession(dir) {
  if (S.role === 'read' || (!dir && !S.home.listing && !startFolders().length)) { if (location.hash !== '#/new') location.hash = '#/new'; else route(); return; }
  if (dir) { S.home.listing = null; void goFolder(dir, false); }
  S.startFocus = true;
  if (current().kind !== 'inbox') location.hash = '#/inbox'; else { route(); renderHome(true); }
}

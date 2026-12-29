// Isolated sessions: worktree or folder copy, the hint and the size check.
import { askConfirmation, fmtSize, wtTools } from '../app/services.js';
import { api } from '../core/api.js';
import { $, base, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { homeEngine } from '../engines/status.js';

// New session's isolation hint. The companion's worktree or folder copy is the only one a session gets: a Claude Code
// session never makes its own (claude-runner.mjs CLAUDE_BLOCKED_TOOLS), so unchecked means the folder as it is. mode is
// how the folder would be isolated (browse's isolation): 'worktree' in a repository with a commit, else 'copy'.
export const isoMode = l => l?.isolation || (l?.isGit ? 'worktree' : 'copy');
export const isCopyS = s => !!s?.isolated && s.isolation === 'copy';
export function isolateHint(cc, on, mode) {
  if (!on) return mode === 'copy' ? 'Works in the folder itself' : 'Works in the folder on its current branch';
  if (mode === 'copy') return 'Works in a copy of the folder (without node_modules and build output); you apply its changes to the folder afterwards' + (cc ? '. Claude Code’s own worktrees are turned off' : '');
  return cc ? 'Claude Code also runs only in this worktree; its own worktrees are turned off' : 'Works in its own omp-web/… branch and worktree folder';
}
// The visible hint under New session's composer while isolation is on, with a warning when the copy would pass 1 GB.
export function isoHintHtml(l, cc) {
  const mode = isoMode(l), est = S.home.estimate?.path === l.path && !S.home.estimate.loading ? S.home.estimate : null;
  const warn = mode === 'copy' && est?.big ? ` <span class="iso-warn">The copy will take about ${fmtSize(est.bytes)} (${est.files.toLocaleString('en-US')} files${est.partial ? ' or more' : ''}).</span>` : '';
  return esc(isolateHint(cc, true, mode)) + '.' + warn + (mode === 'worktree' ? wtTools.setupButton(l.path) : '');
}
// What a copy of the picked folder would take (GET /copy-estimate), asked once per folder while isolation is on.
export function loadEstimate(l) {
  if (!l || !S.home.isolate || isoMode(l) !== 'copy' || S.home.estimate?.path === l.path) return;
  S.home.estimate = { path: l.path, loading: true };
  api('/copy-estimate?path=' + encodeURIComponent(l.path), undefined, { timeout: 20000 }).then(est => {
    if (S.home.estimate?.path !== l.path) return;
    S.home.estimate = { ...est, path: l.path };
    const h = $('#isoHint'); if (h && S.home.listing?.path === l.path) h.innerHTML = isoHintHtml(l, homeEngine() === 'claude');
  }, () => { if (S.home.estimate?.path === l.path) S.home.estimate = null; });
}
// Before a copy past 1 GB starts: says how big it would be; Cancel goes back to New session.
export async function confirmBigCopy(l) {
  if (!S.home.isolate || isoMode(l) !== 'copy') return true;
  let est = S.home.estimate?.path === l.path && !S.home.estimate.loading ? S.home.estimate : null;
  if (!est) est = await api('/copy-estimate?path=' + encodeURIComponent(l.path), undefined, { timeout: 20000 }).catch(() => null);
  if (!est?.big) return true;
  return await askConfirmation(`Copy ${base(l.path)} for this session?\n\nThe copy will take about ${fmtSize(est.bytes)} on disk (${est.files.toLocaleString('en-US')} files${est.partial ? ' or more' : ''}), without node_modules and build output. Cancel to go back, for example to turn isolation off.`);
}

// Actions on a session: its menu, changes, worktree, model.
import { askConfirmation, askText, closeMenu, drafts, modal, openTool } from '../../app/services.js';
import { refresh, refreshNative } from '../../app/sync.js';
import { earlierMessages } from '../../changes/collect.js';
import { loadGitLog, loadWorktree, requestChanges, saveLS } from '../../changes/review.js';
import { attached } from '../../composer/images.js';
import { autosize } from '../../composer/layout.js';
import { send } from '../../composer/send.js';
import { api } from '../../core/api.js';
import { phone } from '../../core/device.js';
import { $ } from '../../core/format.js';
import { S } from '../../core/state.js';
import { homeEngine } from '../../engines/status.js';
import { engineView } from '../../engines/views.js';
import { ovSig } from '../../extensions/extras.js';
import { renderHome, starting } from '../../home/start-composer.js';
import { ensureModels } from '../../models/catalog.js';
import { openPicker, pickerCtx } from '../../models/picker.js';
import { closeThinkMenu, openThinkMenu } from '../../models/thinking-menu.js';
import { openAdvMenu } from '../../panel/advisor.js';
import { editTodos } from '../../panel/plan.js';
import {
  COMMIT_RELATED, MERGE_INTO_BASE, copyLastReply, editLast, exportHtml, openAccounts, openHandoff, openLogin,
  regenerate, sendOrQueue, sessionAction, showStats,
} from '../../sessions/actions.js';
import { cycle, openBranch, openCompact, openSwitch, openTree } from '../../sessions/branching.js';
import { openLaunch } from '../../sessions/launch-options.js';
import { current } from '../../sessions/model.js';
import { turnHistory } from '../../thread/turns.js';
import { update } from '../../thread/view.js';
import { toast } from '../../ui/toast.js';
import { cancelCopy, openWorktree, pushBase } from '../../worktrees/finish.js';

export const sessionActions = {
  async clearTodos() { if (await askConfirmation('Clear the task plan for this session?')) editTodos(phases => { phases.length = 0; }); },
  async compact({ a, act, c }) {
    closeMenu(a.closest('.menu'));
    const s = S.store?.sessions.find(x => x.id === c.id);
    if (act === 'compact') openCompact();
    else if (act === 'tree') openTree();
    else if (act === 'lastReply') copyLastReply();
    else if (act === 'cycleModel' || act === 'cycleThinking') cycle(act === 'cycleModel' ? 'cycle_model' : 'cycle_thinking');
    else if (act === 'launch') { if (!S.models) ensureModels().then(() => openLaunch('session'), () => openLaunch('session')); else openLaunch('session'); }
    else if (act === 'newSession') { if (await askConfirmation(engineView(s).clear)) sessionAction({ type: 'new_session' }, { timeout: 70000 }).then(ok => { if (ok) { S.lastSig = ''; refreshNative(); toast('Started a fresh session'); } }); }
    else if (act === 'switchSession') openSwitch();
    else if (act === 'share' && s?.sessionFile) openTool('share', 'share', { session: s.sessionFile });
    else if (act === 'commit' && s) openTool('commit', 'run', { dryRun: true }, s.cwd);
  },
  tree: ctx => sessionActions.compact(ctx),
  lastReply: ctx => sessionActions.compact(ctx),
  cycleModel: ctx => sessionActions.compact(ctx),
  cycleThinking: ctx => sessionActions.compact(ctx),
  launch: ctx => sessionActions.compact(ctx),
  newSession: ctx => sessionActions.compact(ctx),
  switchSession: ctx => sessionActions.compact(ctx),
  share: ctx => sessionActions.compact(ctx),
  commit: ctx => sessionActions.compact(ctx),
  requestChanges({ c }) { requestChanges(c.parent); },
  wtReload({ c }) { if (c.kind === 'changes') { loadWorktree(c.parent.slice(2), true); } },
  glReload({ c }) { if (c.kind === 'changes') { loadGitLog(c.parent.slice(2), true); } },
  gitHistory({ a, c }) { closeMenu(a.closest('.menu')); S.changesMode = 'commits'; saveLS('omp-changes', { mode: 'commits' }); location.hash = '#/changes/' + encodeURIComponent('s:' + c.id); },
  turnHistory({ a }) { closeMenu(a.closest('.menu')); turnHistory(current().id, { api, modal, askConfirmation, toast, refresh }); },
  worktree({ a }) { closeMenu(a.closest('.menu')); openWorktree(); },
  applyCopy() { openWorktree(); },
  copyCancel({ c }) { cancelCopy(c.id); },
  commitRelated({ c }) { sendOrQueue(c.id, COMMIT_RELATED); },
  mergeMain({ c }) { const s = S.store?.sessions.find(x => x.id === c.id); if (s?.branch) sendOrQueue(c.id, MERGE_INTO_BASE(s.branch, pushBase(s) || 'main')); },
  toggleOverlap({ a }) { const o = S.overlapOpen ||= new Set(); o.delete(a.dataset.id) || o.add(a.dataset.id); update(); },
  dismissOverlap({ a }) {
    const o = S.store?.sessions.find(x => x.id === current().id)?._overlaps?.find(x => x.id === a.dataset.id);
    if (o) { (S.overlapDismissed ||= new Map()).set(o.id, ovSig(o)); update(); if (!phone()) $('#input')?.focus(); } // on a phone the focus would raise the keyboard
  },
  async rename({ a, act, c }) {
    closeMenu(a.closest('.menu'));
    if (act === 'rename') { const s = S.store.sessions.find(x => x.id === c.id); const name = await askText('Session name', s?.title || ''); if (name?.trim() && name.trim() !== s?.title) sessionAction({ type: 'rename', name: name.trim() }); }
    else ({ branch: openBranch, editLast, regenerate, handoff: openHandoff, export: exportHtml, stats: showStats, login: openLogin, accounts: openAccounts })[act]();
  },
  branch: ctx => sessionActions.rename(ctx),
  editLast: ctx => sessionActions.rename(ctx),
  regenerate: ctx => sessionActions.rename(ctx),
  handoff: ctx => sessionActions.rename(ctx),
  export: ctx => sessionActions.rename(ctx),
  stats: ctx => sessionActions.rename(ctx),
  login: ctx => sessionActions.rename(ctx),
  accounts: ctx => sessionActions.rename(ctx),
  advMenu({ a }) { $('#advMenu') ? closeThinkMenu() : openAdvMenu(a); },
  thinkMenu({ a }) { $('#thinkMenu') ? closeThinkMenu() : openThinkMenu(a); },
  nativeAdv({ c }) { S.nativeAdv.set(c.file, !(S.nativeAdv.get(c.file) ?? S.advCfg?.enabled)); update(); },
  fastToggle({ c }) {
    if (starting(c)) { S.home.fast = !S.home.fast; renderHome(); }
    else if (c.kind === 'session') { const s = S.store.sessions.find(x => x.id === c.id); if (s) sessionAction({ type: 'pref', key: 'fast', value: !s.fast?.enabled }); }
  },
  autoApprove({ c }) {
    if (starting(c)) { S.home.autoApprove = !S.home.autoApprove; renderHome(); }
    else { const s = c.kind === 'session' && S.store.sessions.find(x => x.id === c.id); if (s) sessionAction({ type: 'auto_approve', enabled: !s.autoApprove }); }
  },
  model() {
    const cur = current(), cs = cur.kind === 'session' ? S.store?.sessions.find(x => x.id === cur.id) : null, cn = cur.kind === 'native' ? S.native.find(n => n.file === cur.file) : null;
    const picker = engineView(cs || cn || (starting(cur) && homeEngine())).picker;
    if (picker) picker(cs ? { s: cs } : cn ? { file: cn.file, model: cn.model } : {});
    else { const ctx = pickerCtx(); if (ctx) openPicker(ctx); }
  },
  async retry({ c }) {
    const s = S.store.sessions.find(x => x.id === c.id);
    const prompt = m => m.role === 'user', held = s?.messages || [], input = $('#input');
    let lastUser = held.findLast(prompt);
    if (!lastUser && S.tx?.session === c.id && S.tx.hasMore) {
      try { lastUser = (await earlierMessages(c.id, held, prompt)).findLast(prompt); } catch (e) { return toast(e.message, 'err'); }
      if (current().id !== c.id) return;
    }
    if (lastUser?.hasImage) { if (lastUser.text !== 'Image attached' && !input.value.trim()) { input.value = lastUser.text; drafts.set(S.view, input.value); autosize(input); } update(); toast(attached().length ? 'Image is still attached; press Send to retry.' : 'Reattach the image before retrying.', 'err'); }
    else if (lastUser?.pdfs?.length) {
      // Resent with the same reference lines, so OMP reads the stored files again; no draft or staged attachment moves.
      if (lastUser.pdfs.every(p => p.path)) send('prompt', lastUser.text === 'PDF attached' ? '' : lastUser.text, lastUser.pdfs);
      else toast('Reattach the PDF before retrying.', 'err');
    }
    // Resend the old text; the draft and images staged for the next message stay put.
    else if (lastUser) send('prompt', lastUser.text);
  },
};

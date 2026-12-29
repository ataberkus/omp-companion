// Actions of the message box: send, stop, attach, enhance, voice, /btw.
import { ask, closeMenu, closeMenus, saveDraft } from '../../app/services.js';
import { refresh } from '../../app/sync.js';
import { renderAttachments } from '../../composer/attachment-preview.js';
import { discardDraft } from '../../composer/draft-actions.js';
import { enhanceCurrent, enhanceUndoStep, refreshComposer } from '../../composer/enhance.js';
import { toggleComposer } from '../../composer/layout.js';
import { send } from '../../composer/send.js';
import { voiceAction } from '../../composer/voice.js';
import { $ } from '../../core/format.js';
import { S } from '../../core/state.js';
import { features } from '../../engines/views.js';
import { btwHistory, btwState } from '../../panel/btw.js';
import { sessionAction, sessionApi } from '../../sessions/actions.js';
import { advisorCommand, sessionCommand } from '../../sessions/commands.js';
import { current } from '../../sessions/model.js';
import { update } from '../../thread/view.js';
import { toast } from '../../ui/toast.js';

export const composerActions = {
  advisor({ a }) { closeMenu(a.closest('.menu')); advisorCommand(a.dataset.advisor); },
  attach() { $('#imageInput')?.click(); },
  enhance() { enhanceCurrent(); },
  enhanceUndo() { enhanceUndoStep(); },
  enhanceUndoDismiss() { S.enhanceUndo.delete(S.view); refreshComposer(); ($('#homePrompt') || $('#input'))?.focus(); },
  removeImage({ a }) { S.attachments = S.attachments.filter(x => x.view !== S.view || x.name !== a.dataset.name); saveDraft(S.view); update(); renderAttachments(); $('#input')?.focus(); $('#homePrompt')?.focus(); },
  send() { send(); },
  steer({ act }) { send(act); },
  follow_up: ctx => composerActions.steer(ctx),
  abort({ a, act }) { closeMenu(a.closest('.menu')); sessionCommand(act); },
  complete: ctx => composerActions.abort(ctx),
  stopCommands({ a }) { sessionCommand('stop_commands', { run: a.dataset.run }); },
  interrupt({ a }) { closeMenu(a.closest('.menu')); send('interrupt'); },
  composerToggle() { toggleComposer(); },
  dismissKeyboard() { $('#input')?.blur(); },
  compactPref({ a }) { closeMenu(a.closest('.menu')); S.compactComposer = !S.compactComposer; try { localStorage.setItem('omp-compact-composer', S.compactComposer ? '1' : '0'); } catch {} update(); },
  btwOpen({ a, c }) { closeMenu(a.closest('.menu')); Object.assign(btwState(c.id), { open: true, history: false }); update(); $('#btwForm input')?.focus(); },
  btwClose({ c }) { btwState(c.id).open = false; update(); $('#input')?.focus(); },
  btwNew({ c }) { Object.assign(btwState(c.id), { topic: '', history: false }); update(); $('#btwForm input')?.focus(); },
  btwHistory({ c }) { btwHistory(c.id); },
  btwCancel({ c }) { const st = btwState(c.id); sessionApi({ type: 'btw_cancel', ...(st.topic ? { recordId: st.topic } : {}) }).then(refresh, err => toast(err.message, 'err')); },
  abortRetry() { sessionAction({ type: 'abort_retry' }); },
  abortBash() { sessionAction({ type: 'abort_bash' }); },
  discardDraft() { discardDraft(S.view); },
  voice({ a }) { closeMenus(); voiceAction(a.dataset.voice); },
  async startGoal({ a, act, c }) {
    closeMenu(a.closest('.menu'));
    const loop = act === 'startLoop', s = S.store?.sessions.find(item => item.id === c.id);
    if (!s || !features(s)[loop ? 'loop' : 'goal']) return;
    const title = loop ? 'Start loop' : s.goal?.objective ? 'Replace goal' : 'Start goal';
    const detail = loop ? 'Enter the prompt to repeat. Stop pauses the loop. Stop loop turns it off.' : 'Describe the objective. OMP will continue until it finishes, reaches a limit or needs your help.';
    const result = await ask(title, detail, { value: loop ? '' : s.goal?.objective || '', action: title, multiline: true, repeats: loop });
    if (!result || current().id !== c.id) return;
    const message = loop ? `/loop ${result.count} ${result.answer}` : '/goal set ' + result;
    await sessionAction({ type: 'prompt', message, control: true });
  },
  startLoop: ctx => composerActions.startGoal(ctx),
  loopOff() { sessionAction({ type: 'prompt', message: '/loop off', control: true }); },
};

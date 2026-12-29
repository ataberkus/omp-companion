// The message box of a session.
import { draftKnown, drafts, renderGhost } from '../app/services.js';
import { renderAttachments } from './attachment-preview.js';
import { DISCARD_DRAFT_BTN } from './draft-actions.js';
import { enhanceButton, enhanceModeLabel, enhanceModePick } from './enhance.js';
import { attached } from './images.js';
import { autosize, composerMode, pinStack } from './layout.js';
import { attachLoading } from './pdf.js';
import { composerIcons } from './queue.js';
import { voiceChip } from './voice.js';
import { api } from '../core/api.js';
import { phone } from '../core/device.js';
import { $, clock, esc } from '../core/format.js';
import { hotkeyHint, hotkeyList } from '../core/hotkeys.js';
import { S } from '../core/state.js';
import { agyRow, claudeRow, codexRow } from '../engines/labels.js';
import { cliLiveOfSession, liveOfRow, renderCliBar } from '../engines/live.js';
import { engineView, features } from '../engines/views.js';
import { splitSel } from '../models/catalog.js';
import { modelName, sessionModel } from '../models/labels.js';
import { modelChip } from '../models/picker.js';
import { autoChip, defaultLabel, fastChip, permChip } from '../models/thinking-menu.js';
import { advisorChip } from '../panel/advisor.js';
import { renderSubComposer } from '../panel/subagent.js';
import { answering } from '../questions/questions.js';
import { current, pendingPlan } from '../sessions/model.js';
import { hasPrompt } from '../thread/context-meta.js';
import { update } from '../thread/view.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { ICON_MORE, inboxIcons } from '../ui/icons.js';
import { mergeButton } from '../worktrees/finish.js';

// Typing only changes the composer (send button, hints); leave the thread and panels alone.
export function updateComposer() {
  const c = current();
  if (c.kind === 'session') { const s = S.store?.sessions.find(x => x.id === c.id); if (s) renderComposer(s); }
  else if (c.kind === 'native') renderComposer(null, S.native.find(x => x.file === c.file) || S.previews.get(c.file));
  else if (c.kind === 'sub') renderSubComposer(c.file);
}
// Typing sizes the composer (a layout read) and rebuilds its buttons once per frame, however fast keys or an IME come,
// so a keystroke never waits on laying out the page.
let composerQueued = false;
export function composerSoon(input) {
  if (composerQueued) return;
  const run = () => { composerQueued = false; if (input.isConnected !== false) autosize(input); updateComposer(); };
  if (typeof requestAnimationFrame !== 'function' || document.hidden) return run();
  composerQueued = true; requestAnimationFrame(run);
}

const editorApplied = new Map(); // session id → last applied set_editor_text id
const SEND_ICON = '<svg class="send-ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
// Work the user can sign off: finished, stopped or failed, with a prompt behind it. A plan is approved or answered instead.
export const completable = s => ['review', 'paused', 'error'].includes(s.status) && hasPrompt(s) && !pendingPlan(s);
export function renderComposer(s, native) {
  if (S.role === 'read') {
    const el = $('#input');
    if (el) { el.disabled = true; el.placeholder = 'Read-only device'; }
    return;
  }
  const input = $('#input'), hint = $('#hint'), buttons = $('#buttons'), line = $('#statusLine');
  // Open in Claude Code in a terminal: read-only here, the bar offers Take over instead of the composer.
  const lv = s ? cliLiveOfSession(s) : liveOfRow(native);
  renderCliBar(lv);
  if (lv) return;
  const attachment = attached().length > 0;
  renderAttachments();
  let placeholder, hintText, btns, status = '';
  const has = !!input.value.trim() || !!attachment;
  // While an enhance runs the draft is about to be replaced: nothing can be sent from it. A PDF still being read holds Send too.
  const enhancing = S.enhance.get(S.view), sending = S.sending.has(S.view), busy = sending || !!enhancing || attachLoading(attached());
  const command = /^\/\S/.test(input.value.trim());
  const choice = !s && native ? S.nativeChoice.get(current().file) : null;
  const nAdv = !s && native ? S.nativeAdv.get(current().file) ?? S.advCfg?.enabled : undefined;
  const nAdvChip = !s && native ? `<button class="model-chip adv-chip ${nAdv ? 'on' : ''}" data-act="nativeAdv" title="Advisor for this session once it starts">${composerIcons.flag} <span>Advisor ${nAdv === undefined ? 'default' : nAdv ? 'on' : 'off'}</span></button>` : '';
  // Claude Code: its own model menu and no OMP chips (fast mode, advisor); auto-approve answers its permission asks.
  const engine = engineView(s || native);
  // The model and the approval mode always show. Fast mode, the advisor and live voice sit under +, and move out here while on.
  const extra = s ? engine.chip ? [] : [voiceChip(s), fastChip(sessionModel(s), s.fast?.enabled), advisorChip(s)] : engine.chip ? [] : [nAdvChip], lit = html => /^<\w+ [^>]*class="[^"]*\bon\b/.test(html);
  setIfChanged($('#modelSlot'), (s ? (engine.chip ? engine.chip(s[engine.id + 'Model'] ?? s.model, s.thinkingChoice) + permChip(s) : modelChip(sessionModel(s), s.thinking, defaultLabel(), s)) + autoChip(s)
    : engine.chip ? engine.chip(choice?.model || native.model, choice?.thinking)
    : choice ? modelChip(choice.model, choice.thinking, 'Saved model') : modelChip(native?.model, native?.thinking, 'Saved model')) + extra.filter(lit).join(''));
  const toolSlot = $('#toolSlot'); if (toolSlot) setIfChanged(toolSlot, extra.filter(html => html && !lit(html)).join(''));
  const modeSlot = $('#enhanceModeSlot'); if (modeSlot) setIfChanged(modeSlot, enhanceModePick());
  const asked = s ? answering(s, input.value.trim()) : null, askHint = asked ? asked.method === 'input' ? asked.placeholder || 'Type your answer' : 'Or type your own answer' : '';
  // What the filled button and Enter do. A question that only its own controls can answer leaves the box to messages.
  const lead = asked ? { act: 'answer', label: 'Answer', title: 'Send this as the answer (Enter)' } : command ? { act: 'send', label: 'Run', title: 'Run this slash command now (Enter)' }
    : s?.uiRequests?.length ? { act: 'steer', label: 'Send message', title: 'Send this as a message, not as the answer (Enter)' } : { act: 'steer', label: 'Steer', title: 'Redirect the current work at the next tool or turn boundary (Enter)' };
  // A failed read is retried on the next render; settings saves and advisor model changes clear S.advCfg so the chips follow the new config.
  if ((s || native) && !S.advCfg && !S.advCfgLoading) { S.advCfgLoading = true; api('/advisor').then(cfg => { S.advCfg = cfg; update(); }, () => { }).finally(() => { S.advCfgLoading = false; }); }
  if (!s) {
    placeholder = 'Continue this session…';
    hintText = 'Enter to continue · Shift+Enter for a new line';
    btns = `<button class="btn primary" data-act="send" ${has && !busy ? '' : 'disabled'}>${sending ? 'Starting…' : 'Continue' + composerIcons.enter}</button>`;
    status = `<span class="grow">From ${claudeRow(native) ? 'Claude Code' : agyRow(native) ? 'Antigravity CLI' : codexRow(native) ? 'Codex CLI' : 'OMP'} history${native?.cwd ? ' · ' + esc(native.cwd) : ''}. Don't continue it here while it's still open in a terminal.</span>`;
  } else if (s.status === 'running' || s.status === 'queued') {
    placeholder = askHint || (s.uiRequests?.length ? 'Or send a message' : 'Steer OMP while it works…');
    hintText = (asked ? 'Enter answers the question' : command ? 'Enter runs command' : s.uiRequests?.length ? 'Enter sends a message' : 'Enter steers now') + (asked || command ? '' : hotkeyHint('interrupt', 'stops & sends')) + hotkeyHint('follow_up', command ? 'queues for later' : 'queues');
    const queueBtn = `<button class="btn" data-act="follow_up" ${has && !busy ? '' : 'disabled'} title="Send after OMP finishes${esc(hotkeyList('follow_up').length ? ` (${hotkeyList('follow_up').join(', ')})` : '')}">Queue</button>`;
    const stopSendTitle = `Stop the current turn and send this instead${esc(hotkeyList('interrupt').length ? ` (${hotkeyList('interrupt').join(', ')})` : '')}`;
    // Phones: one row beside the draft. Empty: ■. With a draft: ⋯ (Queue, Stop & send, Stop) and the send arrow. CSS picks
    // from the same buttons (.has-draft), so the row keeps its height while typing.
    if (phone() && S.compactComposer) btns = `<div class="menu composer-more"><button class="btn ghost" type="button" data-act="menu" aria-label="More: Queue, Stop &amp; send, Stop" aria-haspopup="true" aria-expanded="false">${ICON_MORE}</button><div class="menu-pop">${queueBtn.replace(' class="btn"', '')}${has && !command && !asked && !busy ? `<button data-act="interrupt" title="${stopSendTitle}">Stop &amp; send</button>` : ''}<button class="danger" data-act="abort">Stop the current turn</button></div></div>`
      + `<button class="btn primary composer-send" data-act="${lead.act}" ${has && (asked || !busy) ? '' : 'disabled'} aria-label="${command && !asked ? 'Run command' : lead.label}" title="${lead.title}">${SEND_ICON}</button>`
      + `<button class="btn danger composer-abort" data-act="abort" title="Stop the current turn" aria-label="Stop the current turn">${composerIcons.stop}</button>`;
    else btns = `${queueBtn}
        <button class="btn primary" data-act="${lead.act}" ${has && (asked || !busy) ? '' : 'disabled'} title="${lead.title}">${lead.label}${composerIcons.enter}</button>
        ${has && !command && !asked && !busy ? `<button class="btn" data-act="interrupt" title="${stopSendTitle}">${composerIcons.stop} Stop &amp; send</button>` : ''}
        <button class="btn danger" data-act="abort" title="Stop the current turn" aria-label="Stop the current turn">${composerIcons.stop}</button>`;
  } else {
    const fresh = s.messages ? !hasPrompt(s) : !s.prompt && !s.workStartedAt;
    placeholder = askHint || (fresh ? 'What should OMP do?' : s.status === 'done' ? 'Send a message to reopen this session…' : 'Reply to continue…');
    hintText = asked ? 'Enter answers the question' : 'Enter to send · Shift+Enter new line · / commands · !cmd shell';
    // Phones: the row holds one action. With nothing typed there is nothing to send, so work to sign off offers Mark as done there.
    btns = phone() && !has && !busy && completable(s) ? `<button class="btn composer-done${s.status === 'review' ? ' primary' : ''}" data-act="complete" aria-label="Mark as done">${composerIcons.check} Done</button>`
      : phone() ? `<button class="btn primary composer-send" data-act="${asked ? 'answer' : 'send'}" aria-label="${sending ? 'Sending' : asked ? 'Answer' : 'Send'}" ${has && (asked || !busy) ? '' : 'disabled'}>${SEND_ICON}</button>`
      : `<button class="btn primary" data-act="${asked ? 'answer' : 'send'}" ${has && (asked || !busy) ? '' : 'disabled'}>${sending ? 'Sending…' : (asked ? 'Answer' : 'Send') + composerIcons.enter}</button>`;
    // An automatic resume the companion scheduled (rate limit, lost connection; auto-approve) is shown with its time.
    const resume = s.connectionResume || s.rateLimitResume;
    // The turn's error card is already in the transcript just above: the bar points at it instead of saying it twice.
    const errText = s.error || 'OMP reported an error.', lastShown = s.messages?.findLast(m => !(m.role === 'user' && m.steer)), carded = lastShown?.role === 'system' && lastShown.text === errText;
    if (s.status === 'error') status = `<span class="grow">${inboxIcons.error}${carded ? 'The last turn ended on the error above.' : esc(errText)}${resume ? ` · Resending automatically at ${esc(clock(resume.at))}${s.connectionResume?.attempt ? ` (attempt ${+s.connectionResume.attempt} of 3)` : ''}` : ''}</span><button class="btn sm" data-act="retry">Retry last message</button>`;
  }
  // Hosted commands still working in the background (/cleanse, /omfg), during a turn or after it: each has its own Stop,
  // the TUI's Esc on that command's panel; the turn's ■ leaves them running.
  const runs = Object.entries(s?._commandRuns || {});
  if (runs.length) status = `<span class="grow">${esc(runs.map(([, label]) => label).join(', '))} running…</span>` + runs.map(([key, label]) => `<button class="btn sm danger" data-act="stopCommands" data-run="${esc(key)}" title="Stop ${esc(label)}">■ Stop ${esc(label)}</button>`).join('');
  if (s && pendingPlan(s)) {
    status = `<span class="grow">${phone() ? 'Work starts once you approve.' : 'Plan ready for review. Approval is required before implementation.'}</span><button class="btn sm primary" data-plan-review="${esc(s.id)}" ${S.planBusy.has(s.id) ? 'disabled' : ''}>Review plan</button>`;
    placeholder = phone() ? 'Type feedback on the plan' : 'Type feedback to keep planning without approving…';
  }
  if (enhancing) { const m = splitSel(enhancing.model); status = `<span class="grow">Enhancing (${esc(enhanceModeLabel(enhancing.mode))}) with ${esc(modelName(m.sel) || 'OMP')} · ${enhancing.reconnecting ? 'reconnecting to the companion, the enhance keeps running there' : esc(enhancing.step || 'starting')}…${s?.draft ? ' · Draft kept if you leave' : ''}</span>`; }
  else if (s?.draft && S.enhanceFail.get(S.view)) status = `<span class="grow wrap">${inboxIcons.error}Enhance failed: ${esc(S.enhanceFail.get(S.view))} · Draft kept until you send or discard it</span>${DISCARD_DRAFT_BTN}`;
  else if (s?.draft) status = `<span class="grow">Draft · kept until you send or discard it</span>${DISCARD_DRAFT_BTN}`;
  if (s?._bash) btns = `<button class="btn danger" data-act="abortBash" title="Stop the shell command">■ Stop command</button>` + btns;
  // Extensions can pre-fill the composer (set_editor_text); apply each request once, after any unsent draft. Not before this
  // page knows the view's synced draft (it would add to an empty composer and save that over the draft), and once applied
  // the companion forgets the request, so other devices and later page loads take it from the synced draft instead.
  if (s?._editorText && editorApplied.get(s.id) !== s._editorText.id && draftKnown(S.view)) {
    const id = s._editorText.id;
    editorApplied.set(s.id, id); input.value = input.value.trim() ? input.value + '\n\n' + s._editorText.text : s._editorText.text; drafts.set(S.view, input.value); autosize(input);
    api(`/sessions/${encodeURIComponent(s.id)}/command`, { type: 'editor_text_applied', id }).catch(() => {});
  }
  if (features(s || native).permissionModes) {
    placeholder = placeholder.replace(/\bOMP\b/g, engine.shortName || engine.name);
    hintText = hintText.replace(' · !cmd shell', ' · Shift+Tab ' + (engine.modeTitle || 'permission mode'));
    status = status.replace('From OMP history', 'From ' + engine.name + ' history').replace('OMP reported an error.', engine.name + ' reported an error.');
  }
  if (input.placeholder !== placeholder) input.placeholder = placeholder;
  input.readOnly = !!enhancing;
  const slot = $('#enhanceSlot'); if (slot) setIfChanged(slot, enhanceButton(S.view, input.value));
  const commitSlot = $('#commitSlot'); if (commitSlot) setIfChanged(commitSlot, s ? `<button class="btn sm ghost" data-act="commitRelated" type="button" aria-label="Commit related changes" title="Ask OMP to commit only the changes from its work in this session${s.status === 'running' || s.status === 'queued' ? ' (queued until it finishes)' : ''}" ${sending ? 'disabled' : ''}>Commit</button>${mergeButton(s)}` : '');
  hint.textContent = hintText;
  setIfChanged(buttons, btns);
  line.className = 'status-line' + (s?.status === 'error' || (s?.draft && S.enhanceFail.has(S.view)) ? ' err' : '');
  setIfChanged(line, status);
  renderGhost();
  composerMode(s);
  pinStack();
}

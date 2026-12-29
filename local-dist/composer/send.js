// Sending a message.
import { drafts, keepSpaceAccept, saveDraft } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { attached, imagePayload } from './images.js';
import { autosize } from './layout.js';
import { attachLoading, pdfRefLine } from './pdf.js';
import { api } from '../core/api.js';
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { agyRow, claudeRow, codexIdOfRow, codexRow } from '../engines/labels.js';
import { cliLiveOfSession, liveOfRow, openTakeover } from '../engines/live.js';
import { features } from '../engines/views.js';
import { askBtw, btwState } from '../panel/btw.js';
import { loadSub, subOwner } from '../panel/subagent.js';
import { copyCommand, copyLastReply, openLogin, sessionAction } from '../sessions/actions.js';
import { current } from '../sessions/model.js';
import { jumpLatest, update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

// retryPdfs: the stored PDFs of the prompt a retry resends, whose reference lines go with it again.
export async function send(kind, retryText, retryPdfs) {
  const c = current();
  // A terminal claude has this session: nothing is sent; Take over first.
  if (c.kind === 'native' ? liveOfRow(S.native.find(n => n.file === c.file) || S.previews.get(c.file)) : cliLiveOfSession(S.store?.sessions.find(x => x.id === c.id))) { openTakeover(); return; }
  const input = $('#input');
  // A retry resends an earlier prompt as-is: the composer draft and staged images stay for the next message.
  const retry = retryText != null, text = retry ? retryText : input?.value.trim();
  const attachment = retry ? [] : attached();
  if ((!text && !attachment.length && !retryPdfs?.length) || S.sending.has(S.view) || S.enhance.has(S.view)) return;
  if (attachLoading(attachment)) return toast('Wait until the attachments finish loading.');
  const message = retryPdfs?.length ? [text, retryPdfs.map(pdfRefLine).join('\n')].filter(Boolean).join('\n\n') : text;
  keepSpaceAccept();
  const sendView = S.view;
  S.enhanceFail.delete(sendView); S.enhanceUndo.delete(sendView);
  if (c.kind === 'sub') return sendSub(c.file, text, attachment);
  // "/btw question" opens the side-question panel instead of joining the conversation.
  if (!retry && /^\/btw(\s|$)/i.test(text)) {
    if (c.kind !== 'session') return toast('Continue this session first, then ask a side question.', 'err');
    if (attachment.length) return toast(attachment.some(a => a.pdf) ? 'Side questions cannot include PDFs.' : 'Side questions cannot include images.', 'err');
    const q = text.slice(4).trim();
    input.value = ''; drafts.delete(S.view); autosize(input);
    if (!q) { Object.assign(btwState(c.id), { open: true, history: false, topic: '' }); update(); $('#btwForm input')?.focus(); return; }
    if (!await askBtw(c.id, q)) { drafts.set(sendView, text); if (S.view === sendView) { input.value = text; autosize(input); } }
    return;
  }
  // "/copy" (its code, cmd, link and local forms too) copies on this device, not on the companion's PC.
  if (!retry && c.kind === 'session' && !attachment.length && /^\/copy(\s|$)/i.test(text)) {
    const s = S.store?.sessions.find(x => x.id === c.id), what = text.slice(5).trim();
    if (s && features(s).copyText) {
      input.value = ''; drafts.delete(S.view); autosize(input);
      if (!what) { copyLastReply(); return; }
      if (!await copyCommand(what)) { drafts.set(sendView, text); if (S.view === sendView) { input.value = text; autosize(input); } }
      return;
    }
  }
  // "/login" alone in an OMP session opens the provider picker; /login <provider> goes to the companion as typed.
  if (!retry && c.kind === 'session' && !attachment.length && /^\/login$/i.test(text)) {
    const s = S.store?.sessions.find(x => x.id === c.id);
    if (s && features(s).providerLogin) { input.value = ''; drafts.delete(S.view); autosize(input); openLogin(); return; }
  }
  // "!command" runs in the session's shell (OMP's bash RPC); the output joins the conversation context. The CLI engines have no
  // such shell, so there it is an ordinary message.
  if (c.kind === 'session' && !retry && !attachment.length && /^!\S/.test(text) && (s => features(s).shell)(S.store?.sessions.find(x => x.id === c.id))) {
    input.value = ''; drafts.delete(S.view); autosize(input);
    if (!await sessionAction({ type: 'bash', command: text.slice(1) })) { drafts.set(sendView, text); if (S.view === sendView) { input.value = text; autosize(input); } }
    return;
  }
  // Everything below targets c / sendView as captured here: the user may switch views before the request settles.
  const docs = attachment.filter(a => a.pdf).map(({ name, pages, bytes, title }) => ({ name, pages, bytes, title }));
  const pending = { text, imagePreview: attachment.filter(a => a.image).map(a => a.preview), ...(docs.length || retryPdfs?.length ? { pdfs: docs.length ? docs : retryPdfs } : {}), queued: kind === 'follow_up', at: Date.now() };
  let pendingView = sendView;
  if (c.kind === 'session' && S.tx?.session === c.id && S.tx.reading) jumpLatest();
  S.sending.set(pendingView, pending);
  if (!retry) { S.attachments = S.attachments.filter(a => a.view !== sendView); input.value = ''; drafts.delete(sendView); autosize(input); }
  S.lastSig = ''; update();
  let retryView = sendView;
  try {
    if (c.kind === 'native') {
      const ch = S.nativeChoice.get(c.file);
      const adv = S.nativeAdv.get(c.file);
      const nRow = S.native.find(n => n.file === c.file);
      const s = claudeRow(nRow) ? await api('/claude-sessions/resume', { file: c.file, message, ...imagePayload(attachment), ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) })
        : codexRow(nRow) ? await api('/codex-sessions/resume', { file: c.file, codexThreadId: codexIdOfRow(nRow), message, ...imagePayload(attachment), ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) }, { timeout: 90000 })
        : agyRow(nRow) ? await api('/agy-sessions/resume', { id: nRow.id || nRow.agySessionId || c.file, message, ...imagePayload(attachment), ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) })
        : await api('/omp-sessions/resume', { file: c.file, message, ...imagePayload(attachment), ...(ch ? { model: ch.model, thinking: ch.thinking } : {}), ...(adv === undefined ? {} : { advisor: adv }) });
      if (s.status === 'error') { retryView = 'session:' + s.id; await refresh(); if (S.view === sendView) location.hash = '#/s/' + s.id; throw new Error(s.error || 'OMP could not send this message.'); }
      await refresh();
      // The resumed session's view shows the message as sending until the store has it.
      S.sending.delete(pendingView); pendingView = 'session:' + s.id; S.sending.set(pendingView, { ...pending, queued: false });
      if (S.view === sendView) location.hash = '#/s/' + s.id;
    } else {
      const s = S.store?.sessions.find(x => x.id === c.id);
      if (!s) throw new Error('This session no longer exists.');
      const type = kind === 'follow_up' ? kind : /^\/\S/.test(text) ? 'prompt' : kind || (s.status === 'running' || s.status === 'queued' ? 'steer' : 'prompt');
      const response = await api(`/sessions/${encodeURIComponent(c.id)}/command?lean=1`, { type, message, ...imagePayload(attachment) });
      if (response.status === 'error') throw new Error(response.error || 'OMP could not send this message.');
      if (type === 'follow_up') toast((response.queuedMessages?.length || 0) > (s.queuedMessages?.length || 0) ? 'Queued. Sends when OMP finishes' : 'OMP was already done, so this was sent now');
      await refresh();
    }
  } catch (e) {
    toast(e.message, 'err');
    if (text && !retry) { drafts.set(retryView, text); const target = S.view === retryView ? $('#input') : null; if (target && !target.value) { target.value = text; autosize(target); } }
    // Back in the draft under the same names, so the companion keeps (or rewrites) the same files, never copies.
    if (attachment.length) { S.attachments.push(...attachment.map(a => ({ ...a, view: retryView }))); saveDraft(retryView); }
  } finally {
    S.sending.delete(pendingView); S.lastSig = ''; update();
  }
}
async function sendSub(file, text, attachment) {
  const owner = subOwner(file), input = $('#input'), view = S.view;
  if (!owner) return toast('This subagent’s parent session is not in the panel.', 'err');
  if (attachment.length) return toast('Subagent messages are text only.', 'err');
  if (!text) return;
  S.sending.set(view, { text, at: Date.now() }); input.value = ''; drafts.delete(view); autosize(input); update();
  try {
    await api(`/sessions/${encodeURIComponent(owner.id)}/command?lean=1`, { type: 'subagent_message', file, message: text });
    toast('Sent to the subagent');
  } catch (e) {
    toast(e.message, 'err');
    drafts.set(view, text); if (S.view === view && !input.value) { input.value = text; autosize(input); }
  } finally { S.sending.delete(view); update(); loadSub(file, true); }
}

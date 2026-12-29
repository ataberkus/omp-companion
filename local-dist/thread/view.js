// The open conversation: loading a preview, updating the view, jumping to the latest message.
import { messageSearch, thread } from '../app/services.js';
import { renderChanges } from '../changes/review.js';
import { renderComposer } from '../composer/composer.js';
import { renderQueue } from '../composer/queue.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { agyRow, claudeRow, codexRow } from '../engines/labels.js';
import { engineSpeaker, features } from '../engines/views.js';
import { renderExtras, showNotices } from '../extensions/extras.js';
import { loadBg, renderSide } from '../panel/activity.js';
import { bgFile, loadAdvisorTx, withAdvisor } from '../panel/advisor.js';
import { renderBtw } from '../panel/btw.js';
import { renderChatPlan } from '../panel/plan.js';
import { loadSub, renderSub } from '../panel/subagent.js';
import { renderQuestions } from '../questions/questions.js';
import { current, panelSessions } from '../sessions/model.js';
import { renderThread } from './render.js';
import { renderTopbarNative, renderTopbarSession } from './topbar.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { loadingThread } from '../ui/skeleton.js';

export function jumpLatest() { thread.jumpLatest(); }
export const previewLoading = new Set();
export async function loadPreview(file) {
  if (S.previews.has(file) || previewLoading.has(file)) return;
  previewLoading.add(file);
  const rn = S.native.find(n => n.file === file);
  try { S.previews.set(file, await api((claudeRow(rn) ? '/claude-sessions/preview?file=' + encodeURIComponent(file) : agyRow(rn) ? '/agy-sessions/preview?id=' + encodeURIComponent(rn.agySessionId || file) : codexRow(rn) ? '/codex-sessions/preview?file=' + encodeURIComponent(file) : '/omp-sessions/preview?file=' + encodeURIComponent(file)))); }
  catch (e) { S.previews.set(file, { error: e.message, messages: [] }); }
  finally { previewLoading.delete(file); }
  S.lastSig = ''; update();
}

export function update() {
  const c = current();
  if (!S.token || c.kind === 'inbox' || c.kind === 'home' || c.kind === 'settings' || c.kind === 'tools' || c.kind === 'spend' || c.kind === 'screen') return;
  if (!$('#thread')) return; // the address changed and its page is not built yet: that build renders it
  if (c.kind === 'sub') { loadSub(c.file); renderSub(c.file); return; }
  if (c.kind === 'changes') { if (S.store) renderChanges(c); return; }
  if (!S.store) { $('#thread').innerHTML = loadingThread('Loading…'); return; }
  loadBg(bgFile());
  if (c.kind === 'session') {
    const s = S.store.sessions.find(x => x.id === c.id);
    if (!s) { $('#thread').innerHTML = '<div class="history-note">This session is not in the panel anymore.</div>'; setIfChanged($('#topbar'), ''); return; }
    renderChatPlan(s);
    renderSide(s);
    renderTopbarSession(s);
    // Another session's poll may still be in S.store; only the thread waits for this one's messages, the chrome renders now.
    if (!s.messages) { S.lastSig = ''; $('#thread').innerHTML = loadingThread('Loading…'); }
    else {
      loadAdvisorTx(s.sessionFile || '');
      const page = S.tx?.session === s.id ? S.tx : null;
      if (page?.reading) renderThread(withAdvisor(page.reading, s.sessionFile), 'history', s.id, { page, ...engineSpeaker(s) });
      else renderThread(withAdvisor(s.messages, s.sessionFile), s.status, s.id, {
        page, compacting: s._compacting, lastActivityAt: s.lastActivityAt, retry: s._retry,
        task: s._task, asking: !!s.uiRequests?.length,
        history: features(s).transcriptEntries && s.status !== 'running' && s.status !== 'queued' && s.messages.some(m => m.role === 'user'),
        ...engineSpeaker(s),
      });
    }
    renderExtras(s);
    renderBtw(s);
    showNotices(s);
    renderQuestions(s);
    renderQueue(s);
    renderComposer(s);
  } else {
    const n = S.native.find(x => x.file === c.file);
    const pv = S.previews.get(c.file);
    const managed = n?.managedId && panelSessions().find(s => s.id === n.managedId);
    if (managed && !messageSearch.page(c.file)) { location.replace('#/s/' + managed.id); return; }
    renderSide(null);
    renderChatPlan(null);
    renderTopbarNative(n, pv, c.file);
    if (!pv) { loadPreview(c.file); $('#thread').innerHTML = '<div class="working"><span class="spinner"></span> Reading session history…</div>'; }
    else if (pv.error) $('#thread').innerHTML = `<div class="msg system err"><div class="bubble">${esc(pv.error)}</div></div>`;
    else { loadAdvisorTx(c.file); renderThread(withAdvisor(pv.messages, c.file), 'history', c.file, engineSpeaker(pv)); }
    renderExtras(null);
    renderBtw(null);
    renderQuestions(null);
    renderQueue(null);
    renderComposer(null, n || pv);
  }
}

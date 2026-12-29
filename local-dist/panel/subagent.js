// A subagent's transcript, and stopping or steering one.
import { askConfirmation, md, modal } from '../app/services.js';
import { autoShutdownPill, offlinePill } from '../app/status-pills.js';
import { composerIcons } from '../composer/queue.js';
import { api } from '../core/api.js';
import { $, agoText, base, esc } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { features } from '../engines/views.js';
import { modelLabel } from '../models/labels.js';
import { CLAUDE_NO_STEER, loadBg } from './activity.js';
import { bgFile } from './advisor.js';
import { sessionApi } from '../sessions/actions.js';
import { current } from '../sessions/model.js';
import { metaHtml } from '../thread/context-meta.js';
import { renderThread } from '../thread/render.js';
import { update } from '../thread/view.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { ICON_SIDEBAR } from '../ui/icons.js';
import { toast } from '../ui/toast.js';

export async function loadSub(file, force) {
  const e = S.subs.get(file) || {};
  // Quiet transcripts (no activity for 2 minutes) back off to every 30 s instead of stopping for good.
  const quiet = e.data && e.data.active !== true && Date.now() - new Date(e.data.updatedAt).getTime() > 120000;
  if (e.loading || (!force && e.at && Date.now() - e.at < (quiet ? 30000 : 4000))) return;
  e.loading = true; S.subs.set(file, e);
  // Conditional (e.etag): a transcript that has not changed is a 304 that keeps e.data.
  try { const d = await api('/transcript?file=' + encodeURIComponent(file), undefined, { etag: e.etag ||= { tag: '' } }); if (d) e.data = d; e.error = ''; } catch (err) { e.error = err.message; }
  e.loading = false; e.at = Date.now();
  update();
}
export function renderSub(file) {
  const e = S.subs.get(file);
  const parent = S.subParent.get(file);
  const d = e?.data;
  const claude = features(d).panelSubagents;
  const name = claude && d.title ? d.title : base(file).replace(/\.jsonl$/, '');
  const advisor = subAdvisor(file);
  const active = !advisor && d && (d.active ?? Date.now() - new Date(d.updatedAt).getTime() < 120000);
  setIfChanged($('#topbar'), `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button>
      <div class="title-block"><div class="crumb">${parent ? `<a href="${esc(parent.hash)}">← ${esc(parent.title)}</a>` : '<a href="#/new">← Home</a>'} <span>/ ${advisor ? 'advisor' : 'subagent'}</span></div>
        <h1 title="${esc(name)}">◈ ${esc(advisor ? 'Advisor · ' + (name === '__advisor' ? 'Default' : name.slice('__advisor.'.length)) : name)}</h1>${metaHtml(d?.cwd || '', `<span class="pill ${active ? 'running' : ''}">${active ? 'Active' : advisor ? 'Advisor' : 'Subagent'}</span>${d?.model ? `<span>◆ ${esc(modelLabel(d.model, d.thinking))}</span>` : ''}${d ? `<span>updated ${esc(agoText(d.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`, false)}</div>
      <div class="actions"><div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More">⋯</button><div class="menu-pop">
        <button data-copy-text="${esc(file)}">Copy transcript path</button>
        <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button></div></div></div>`);
  if (!e?.data) { $('#thread').innerHTML = e?.error ? `<div class="msg system err"><div class="bubble">${esc(e.error)}</div></div>` : `<div class="working"><span class="spinner"></span> Reading ${advisor ? 'advisor' : 'subagent'} transcript…</div>`; return; }
  let result = (d.result || '').trim();
  if (/^[[{]/.test(result)) result = '```json\n' + result + '\n```';
  const tail = result ? `<div class="sub-result"><div class="side-label">Result</div><div class="md">${md(result)}</div></div>` : '';
  const owner = !advisor && subOwner(file);
  renderThread(d.messages || [], active ? 'running' : 'history', file, { head: `<div class="history-note">${owner ? 'Transcript' : 'Read-only transcript'} of ${advisor ? 'an advisor reviewing' : 'a subagent started by'} ${parent ? `<a href="${esc(parent.hash)}">${esc(parent.title)}</a>` : 'its parent session'}.</div>`, tail, extra: result.length, speaker: advisor ? 'Advisor' : 'OMP' });
  const line = $('#statusLine');
  setIfChanged(line, `<span class="grow">${advisor ? 'Advisors review the parent session. Manage them from the parent chat.' : claude ? 'Claude Code subagent: Stop it from the parent’s Activity panel. Steering and messages are not available: ' + esc(CLAUDE_NO_STEER) : owner ? 'Messages go to this subagent, not its parent: a running one is steered, a finished one starts a new turn.' : 'Subagents run inside their parent session. Stop or steer a running one from the parent’s Activity panel.'}</span>${parent ? `<a class="btn sm" href="${esc(parent.hash)}">Back to parent</a>` : ''}`);
  renderSubComposer(file);
}
const subAdvisor = file => { const name = base(file).replace(/\.jsonl$/, ''); return name === '__advisor' || name.startsWith('__advisor.'); };
// The companion session whose OMP started this subagent: its transcript sits in that session's artifact folder.
export const subOwner = file => S.store?.sessions.find(s => { const root = s.sessionFile?.replace(/\.jsonl$/, ''); return root && file.startsWith(root) && /[\\/]/.test(file[root.length] || ''); }) || null;
// OMP's Agent Hub chat (TUI, Tern): the user talks to the subagent itself; the parent's OMP must be running to reach it.
export function renderSubComposer(file) {
  const owner = !subAdvisor(file) && subOwner(file), input = $('#input'), composer = $('.composer');
  if (!input || !composer) return;
  composer.hidden = !owner;
  if (!owner) return;
  const live = !['paused', 'done'].includes(owner.status), sending = S.sending.has(S.view);
  const placeholder = live ? 'Message this subagent…' : 'Continue the parent session to message this subagent';
  if (input.placeholder !== placeholder) input.placeholder = placeholder;
  input.readOnly = !live;
  $('#hint').textContent = live ? 'Enter sends to the subagent · Shift+Enter new line' : '';
  setIfChanged($('#buttons'), `<button class="btn primary" data-act="send" ${live && input.value.trim() && !sending ? '' : 'disabled'}>${sending ? 'Sending…' : 'Send' + composerIcons.enter}</button>`);
}
export function openSub(file) {
  const c = current();
  if (c.kind === 'session' || c.kind === 'native') {
    const title = c.kind === 'session' ? S.store?.sessions.find(x => x.id === c.id)?.title : (S.native.find(n => n.file === c.file)?.title || S.previews.get(c.file)?.title);
    S.subParent.set(file, { hash: location.hash, title: title || 'Parent session' });
  }
  location.hash = '#/sub/' + encodeURIComponent(file);
}
export async function stopSubagent(id, claude) {
  if (!await askConfirmation(claude ? `Stop subagent ${id}? Only this subagent stops; the main turn keeps going and gets told it was stopped. If Claude Code refuses, the whole turn is stopped instead. What it did so far stays in its transcript.` : `Stop subagent ${id}? What it did so far stays in its transcript.`)) return;
  try { const r = await sessionApi({ type: 'subagent_cancel', id }); toast(!r.cancelled ? 'That subagent had already finished' : r.scope === 'turn' ? 'Claude Code could not stop just the subagent, so the whole turn was stopped' : 'Subagent stopped'); }
  catch (e) { toast(e.message, 'err'); }
  loadBg(bgFile(), true);
}
export const openSubSteer = id => modal('Steer subagent', `<form data-substeer-form="${esc(id)}"><p class="muted">Sent to subagent <code>${esc(id)}</code> at its next step. The parent session keeps running.</p><textarea name="message" rows="3" maxlength="20000" required placeholder="What should it do differently?"${spell()}></textarea><div class="question-actions"><button class="btn sm primary" type="submit">Steer</button></div></form>`);

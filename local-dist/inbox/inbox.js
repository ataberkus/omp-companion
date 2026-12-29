// The inbox: what needs you, what works and what finished.
import { plural } from '../activity/format.js';
import { main } from '../app/router.js';
import { refresh } from '../app/sync.js';
import { api } from '../core/api.js';
import { $, STATUS, ago, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { engineView } from '../engines/views.js';
import { renderStart } from '../home/start-composer.js';
import { recLabel } from '../panel/usage.js';
import { boxQuestion, plainAsk } from '../questions/questions.js';
import { byUrgency, needsYou, openItem, reviewish, waitingLabel } from '../sessions/model.js';
import { pendingHide } from '../sidebar/organize.js';
import { setKeyed } from '../ui/dom-patch.js';
import { ICON_SIDEBAR, inboxIcons } from '../ui/icons.js';
import { SKEL_LIST } from '../ui/skeleton.js';
import { toast } from '../ui/toast.js';

const inboxLabels = { needs: 'Needs you', working: 'Working', recent: 'Recent' };
// One state per session, drawn the same in the sidebar, the inbox and the New session page.
export const rowState = it => it.needsReview ? 'ask' : it.working ? 'working' : it.status === 'error' || it.status === 'review' ? it.status : it.unseen ? 'unseen' : it.status === 'done' ? 'done' : 'idle';
const rowLabel = it => it.needsReview ? waitingLabel(it) : it.working ? it.task || (it.live?.status === 'busy' ? STATUS.cliBusy : it.status === 'queued' ? STATUS.queued : STATUS.running)
  : it.status === 'error' || it.status === 'review' ? STATUS[it.status] : it.unseen ? 'New activity' : it.live ? STATUS.cliIdle : it.status === 'history' ? 'History' : STATUS[it.status] || it.status;
export const rowTip = it => [it.title, it.cwd, rowLabel(it), it.model ? engineView(it).modelLabel(it.model, it.thinking) : engineView(it).name, it.live?.name && 'In terminal: ' + it.live.name].filter(Boolean).join('\n');
export function buildInbox() {
  main().innerHTML = `<section class="inbox" aria-labelledby="inboxTitle"><div id="inboxRows" class="inbox-rows"></div><div id="startBox" class="start-box" hidden></div></section>`;
}
// Opening a session works from what is already loaded; settling it needs the companion.
export const offlineOff = () => S.online === false ? ' disabled title="Available once the companion answers"' : '';
// What a row can answer in place: yes or no, or one short choice. A long or many-part question is read in its session.
function rowQuestion(q) {
  const x = plainAsk(q) ? q.questions[0] : null, title = x?.question || (q.method === 'ask' && q.questions?.[0]?.question) || q.title || '', note = (x ? x.context : q.method === 'ask' ? '' : q.message) || '';
  const options = x ? x.options.map((o, i) => ({ label: o.label, desc: o.description, rec: i === x.recommended, off: o.disabled }))
    : q.method === 'select' && !q.checked?.length ? q.options.map((label, i) => ({ label, desc: q.optionDetails?.[i]?.description, off: q.disabled?.includes(i) })) : [];
  const text = title + '\n' + note, short = text.length <= 240 && text.split('\n').length <= 5;
  const fits = short && (q.method === 'confirm' || (options.length > 0 && options.length <= 4 && options.every(o => !o.off && o.label.length <= 60)));
  const buttons = !fits ? '' : q.method === 'confirm'
    ? ['Yes', 'No'].map(label => `<button type="button" class="btn sm" data-uiconfirm="${esc(q.id)}" data-confirmed="${label === 'Yes'}"${offlineOff()}>${label}</button>`).join('')
    : options.map(o => `<button type="button" class="btn sm${o.rec ? ' rec' : ''}" data-uichoice="${esc(q.id)}" data-uivalue="${esc(o.label)}"${offlineOff() || (o.desc ? ` title="${esc(o.desc)}"` : '')}>${esc(recLabel(o.label, o.rec))}</button>`).join('');
  return { title, note: fits ? note : '', buttons, typed: !!x && !x.noOther, choices: options.length };
}
// A session that needs the user: what it needs, and the buttons that settle it. Opening it settles nothing.
function requestRow(it) {
  const s = it.key.startsWith('s:') ? S.store.sessions.find(x => x.id === it.id) : null, q = s?.uiRequests?.[0], state = it.needsReview ? 'ask' : reviewish(it) ? it.status : 'unseen';
  const open = (label, cls = '', reply = '') => `<button type="button" class="btn sm${cls}" data-open="${esc(it.key)}"${reply}>${label}</button>`;
  let title, sub = it.folder, note = '', acts;
  if (q) {
    const r = rowQuestion(q), more = s.uiRequests.length - 1;
    title = r.title || `${it.title} needs an answer`; note = r.note;
    sub = `${it.title}, ${it.folder}${more ? `, and ${plural(more, '1 more question', 'more questions')}` : ''}`;
    acts = r.buttons ? r.buttons + (r.typed ? open('Other answer', ' ghost', ' data-reply') : '') : open('Answer', '', !r.choices && boxQuestion(s) ? ' data-reply' : '');
  } else if (state === 'ask') { title = it.plan ? `${it.title} has a plan to review` : `${it.title} needs an answer`; acts = open(it.plan ? 'Review plan' : 'Answer'); }
  else if (state === 'error') { title = `${it.title} stopped with an error`; if (s?.error) sub += ': ' + s.error; acts = s ? `<button type="button" class="btn sm" data-act="retryRow" data-id="${esc(it.id)}"${offlineOff()}>Try again</button>${open('Open', ' ghost')}` : open('Open'); }
  else if (state === 'review') { title = `${it.title} is ready for review`; acts = open('Review') + (s ? `<button type="button" class="btn sm ghost" data-act="finishRow" data-id="${esc(it.id)}"${offlineOff()}>Mark as done</button>` : ''); }
  else { title = `${it.title} has new activity`; acts = open('Open'); }
  return [it.key, `<article class="req ${state}"${s ? ` data-session="${esc(it.id)}"` : ''}>
      <span class="row-state ${state}">${inboxIcons[state]}</span>
      <div class="req-text"><h3><button type="button" class="inbox-row" data-key="${esc(it.key)}" title="${esc(rowTip(it))}">${esc(title)}</button></h3><p class="req-sub">${esc(sub)}</p>${note ? `<p class="req-note">${esc(note)}</p>` : ''}</div>
      <span class="inbox-age">${esc(ago(it.at))}</span>${S.role === 'read' ? '' : `<div class="req-acts">${acts}</div>`}
    </article>`];
}
// Working and Recent: one quiet line. The text beside the name is there only when it adds something.
function lineRow(it) {
  const state = rowState(it), label = rowLabel(it), now = label !== STATUS.running && (state === 'working' || it.live) ? label : '';
  return [it.key, `<button type="button" class="inbox-row line" data-key="${esc(it.key)}" title="${esc(rowTip(it))}">
      <span class="row-state ${state}">${inboxIcons[state]}</span><span class="line-name">${esc(it.title)}</span>${now ? `<span class="line-now">${esc(now)}</span>` : `<span class="sr-only">${esc(label)}</span>`}<span class="line-where">${esc(it.folder)}</span><span class="inbox-age">${esc(ago(it.at))}</span>
    </button>`];
}
export function renderInbox(el, every) {
  const parts = [['title', `<header class="inbox-head"><button type="button" class="btn sm ghost menu-btn" data-act="nav" aria-label="Show sidebar" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button><h1 id="inboxTitle">Inbox</h1></header>`]];
  if (S.online === false) parts.push(['offline', '<p class="inbox-offline" role="status">Companion offline. Reconnecting…</p>']);
  if (!every) {
    if (S.online !== false) parts.push(['loading', SKEL_LIST]);
    setKeyed(el, parts);
    return;
  }
  // An open question takes precedence even when its session is running or archived.
  // Keep the inbox global: a sidebar search or a focused project must not hide a request.
  const groups = { needs: [], working: [], recent: [] };
  for (const it of every) {
    if (pendingHide.has(it.key)) continue;
    if (needsYou(it)) groups.needs.push(it);
    else if (it.working) groups.working.push(it);
    else if (!it.archived && !it.hiddenWs) groups.recent.push(it);
  }
  byUrgency(groups.needs);
  const total = groups.needs.length + groups.working.length + groups.recent.length;
  for (const [id, rows] of Object.entries(groups)) {
    if (!rows.length) {
      if (id === 'needs' && total) parts.push(['clear', '<p class="inbox-clear">Nothing needs you right now.</p>']);
      continue;
    }
    parts.push(['group:' + id, `<h2 class="inbox-group">${inboxLabels[id]} <span>${rows.length}</span></h2>`]);
    const end = Math.min(rows.length, S.inbox.limits[id] || 30);
    for (let i = 0; i < end; i++) parts.push(id === 'needs' ? requestRow(rows[i]) : lineRow(rows[i]));
    if (rows.length > end) parts.push(['more:' + id, `<button type="button" class="btn ghost inbox-more" data-act="moreInbox" data-queue="${id}" aria-label="Show more sessions in ${inboxLabels[id]}">Show more (${rows.length - end} left)</button>`]);
  }
  if (!total) {
    const action = S.role === 'read' ? '<p>Sessions will appear here when they start on the host.</p>' : `<p>Open a project folder to start your first session.</p>
        <form class="folder-head" id="pathForm"><input id="pathInput" aria-label="Folder path" placeholder="Folder path" spellcheck="false" required><button class="btn primary">Open</button></form>
        <a class="link" href="#/new">Browse folders</a>`;
    parts.push(['empty', `<div class="inbox-empty">${inboxIcons.folder}<h2>No sessions yet</h2>${action}</div>`]);
  }
  setKeyed(el, parts);
  if (S.inbox.scroll) { el.scrollTop = S.inbox.scroll; S.inbox.scroll = 0; }
  const start = $('#startBox');
  if (start && (!start.firstElementChild || start._offline !== (S.online === false))) renderStart();
}
// Try again, from the inbox: the session's last prompt once more. One with attachments is resent from the session itself.
export async function retryRow(id, btn) {
  btn.disabled = true;
  try {
    const page = await api(`/sessions/${encodeURIComponent(id)}/messages?limit=200`), last = page.messages.findLast(m => m.role === 'user');
    if (!last?.text || last.hasImage || last.pdfs?.length) { openItem('s:' + id); toast('Retry this one from its session.'); return; }
    const r = await api(`/sessions/${encodeURIComponent(id)}/command?lean=1`, { type: 'prompt', message: last.text });
    if (r.status === 'error') throw new Error(r.error || 'OMP could not send this message.');
    await refresh(); toast('Sent the last message again');
  } catch (e) { toast(e.message, 'err'); }
  btn.disabled = false;
}
export async function finishRow(id, btn) {
  btn.disabled = true;
  try { await api(`/sessions/${encodeURIComponent(id)}/command?lean=1`, { type: 'complete' }); await refresh(); toast('Marked done'); }
  catch (e) { toast(e.message, 'err'); }
  btn.disabled = false;
}

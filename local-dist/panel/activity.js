// The side panel: background jobs, subagents and plan.
import { fmtMs } from '../activity/format.js';
import { realFiles } from '../changes/diff.js';
import { api } from '../core/api.js';
import { $, ago, agoText, esc, trim } from '../core/format.js';
import { S } from '../core/state.js';
import { usd4 } from '../engines/labels.js';
import { modelLabel, modelName } from '../models/labels.js';
import { bgFile } from './advisor.js';
import { countTasks, planPhases } from './plan.js';
import { current } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { setIfChanged, touched } from '../ui/dom-patch.js';

// The viewed live session (null on native/history pages): its subagentList comes with every poll.
export const bgSession = () => { const c = current(); return c.kind === 'session' ? S.store?.sessions.find(x => x.id === c.id) || null : null; };
export async function loadBg(file, force) {
  if (!file) return;
  const e = S.bg.get(file) || {};
  const s = bgSession();
  const running = bgJobs(e.data, s).some(j => j.status === 'running');
  const live = ['running', 'queued'].includes(s?.status);
  const wait = live || running ? 3000 : 20000;
  // Conditional (e.etag): an unchanged reply is a 304 that keeps e.data. A hidden page waits until it is shown.
  if (e.loading || (!force && (document.hidden || e.at && Date.now() - e.at < wait))) return;
  e.loading = true; S.bg.set(file, e);
  try { const d = await api(file.startsWith('claude:') ? '/background?session=' + encodeURIComponent(file.slice(7)) : '/background?file=' + encodeURIComponent(file), undefined, { etag: e.etag ||= { tag: '' } }); if (d) e.data = d; e.error = ''; } catch (err) { e.error = err.message; }
  e.loading = false; e.at = Date.now();
  update();
}
// A running subagent's timer counts from its transcript's start; one not yet written counts from when we first saw it.
const seenAt = new Map();
export const firstSeen = id => { if (!seenAt.has(id)) { seenAt.set(id, new Date().toISOString()); trim(seenAt, 500); } return seenAt.get(id); };
// data: the /background reply for the session's file (null before the first one, after a failed one, or while the
// session has no file yet). s: the live session, whose subagentList (polled with the store) is the registry the
// reply's agents came from, and fresher: its entries fill in agents the reply lacks and update the status of those it
// has. Without a reply, a registry entry counts as running unless the session's OMP has stopped (paused, done).
export function bgJobs(data, s) {
  const live = data ? data.live : !!s && !['paused', 'done'].includes(s.status);
  const agents = (data?.agents || []).map(a => ({ ...a }));
  for (const r of s?.subagentList || []) { if (!r.id) continue; const a = agents.find(x => x.id === r.id); if (a) Object.assign(a, r); else agents.push({ ...r }); }
  const jobs = (data?.tasks || []).map(j => ({ ...j }));
  // Live registry entries carry progress for subagents that are still working.
  for (const a of agents) {
    const j = jobs.find(x => x.id === a.id);
    const status = /run|pend|start|queue/i.test(a.status) ? 'running' : /fail|error|abort/i.test(a.status) ? 'error' : /stop|cancel|kill/i.test(a.status) ? 'cancelled' : a.status ? 'done' : '';
    const p = a.progress || {};
    // A task's transcript not on this machine (a collab guest's: the host's) is the one its roster entry names.
    // For local subagents the scan usually finds it; registry sessionFile fills the gap when the scan hasn't yet.
    if (j) { if (status === 'running' && live) j.status = 'running'; j.live = a; if (!j.transcript && a.sessionFile) j.transcript = a.sessionFile; if (!j.model) { j.model = a.model || p.model; j.thinking = a.thinkingLevel || p.effort; } }
    else if (a.id) jobs.push({ id: a.id, type: 'task', agent: a.agent, title: a.description || a.id, status: live || (a.steerable === false && status && status !== 'running') ? status || 'running' : 'stale', startedAt: a.startedAt || p.startedAt || firstSeen(a.id), durationMs: a.durationMs || (status !== 'running' ? p.durationMs : undefined), transcript: a.sessionFile, model: a.model || p.model, thinking: a.thinkingLevel || p.effort, cost: a.cost || p.cost, costEstimated: !!p.costEstimated, summary: a.result || p.summary, live: a });
  }
  // A registry entry newer than the reply may already have its transcript listed there: one card per subagent.
  for (const x of data?.subagents || []) if (!x.advisor && !jobs.some(j => j.id === x.name)) jobs.push({ id: x.name, type: 'task', agent: 'subagent', title: x.name, status: 'done', transcript: x.file, model: x.model, thinking: x.thinking, cost: x.cost, summary: x.result, startedAt: x.updatedAt, finishedAt: x.updatedAt });
  return jobs;
}
const since = iso => { const ms = Date.now() - new Date(iso).getTime(); return isFinite(ms) ? fmtMs(Math.max(0, Math.round(ms / 1000) * 1000)) : ''; };
const firstLine = s => String(s || '').split('\n').map(l => l.trim()).find(l => l && !/^#/.test(l) && !(l.endsWith(':') && l.length < 48)) || '';
// Why a Claude Code subagent card has no Steer (shown on the card and in its transcript).
export const CLAUDE_NO_STEER = 'Claude Code has no way to send a message to a running subagent (its headless mode does not support send_task_message). Stop the subagent, or tell the main conversation what to change.';
function jobCard(j) {
  const running = j.status === 'running';
  const kind = j.type === 'bash' ? 'Bash' : j.agent && j.agent !== 'task' ? `Agent · ${j.agent}` : 'Subagent';
  const time = running ? since(j.startedAt) : fmtMs(j.durationMs) || (j.finishedAt ? agoText(j.finishedAt) : '');
  const live = j.live?.progress || {};
  const liveLine = running ? [live.currentTool && `▸ ${live.currentTool}`, live.lastIntent || live.intent, live.toolCount && `${live.toolCount} tools`].filter(Boolean).join(' · ') : '';
  const desc = j.type === 'bash' ? '' : firstLine(j.title !== j.id ? j.title : j.task).replace(/^#+\s*/, '');
  const output = j.output || j.summary || '';
  return `<div class="job ${esc(j.status)}" data-key="job:${esc(j.id)}">
      <div class="job-top"><span class="dot ${running ? 'running' : j.status === 'error' ? 'error' : j.status === 'stale' ? 'paused' : 'done'}"></span><b title="${esc(j.id)}">${esc(j.type === 'bash' ? (j.title || j.id) : j.id)}</b><span class="dur">${esc(time)}</span>${j.transcript ? `<button class="btn sm ghost job-watch" data-sub="${esc(j.transcript)}" aria-label="${running ? 'Watch' : 'Open'} subagent" title="${running ? 'Watch' : 'Open'} subagent transcript">${running ? 'Watch' : 'Open'} →</button>` : ''}</div>
      <div class="job-sub">${esc(kind)}${j.model ? ' · ' + esc(modelLabel(j.model, j.thinking)) : ''}${j.cost > 0 ? ' · ' + (j.costEstimated ? '≈' : '') + usd4(j.cost) : ''}${j.status === 'stale' ? ' · no longer tracked' : j.status === 'cancelled' ? ' · cancelled' : j.status === 'error' ? ' · failed' : ''}</div>
      ${desc ? `<div class="job-desc" title="${esc(desc.slice(0, 600))}">${esc(desc.slice(0, 220))}</div>` : ''}
      ${liveLine ? `<div class="job-live" title="${esc(liveLine)}">${esc(liveLine)}</div>` : ''}
      ${running && j.type !== 'bash' && j.live?.id && current().kind === 'session' ? (j.live.steerable === false
      ? `<div class="job-acts"><button class="btn sm ghost danger" data-substop="${esc(j.live.id)}" data-subclaude="1" aria-label="Stop subagent ${esc(j.id)}" title="Stops only this subagent; the main turn keeps going">Stop subagent</button><span class="muted job-note" title="${esc(CLAUDE_NO_STEER)}">No Steer: Claude Code can't message a running subagent</span></div>`
      : `<div class="job-acts"><button class="btn sm ghost" data-substeer="${esc(j.live.id)}" aria-label="Steer subagent ${esc(j.id)}">Steer…</button><button class="btn sm ghost danger" data-substop="${esc(j.live.id)}" aria-label="Stop subagent ${esc(j.id)}">Stop</button></div>`) : ''}
      ${running && j.live?.thinking ? `<details class="job-out job-thought" data-key="job-thought:${esc(j.id)}"><summary>Reasoning</summary><pre>${esc(j.live.thinking)}</pre></details>` : ''}
      ${j.command ? `<pre class="job-cmd">${esc(j.command.slice(0, 600))}${j.command.length > 600 ? `\n… ${j.command.length - 600} more characters` : ''}</pre>` : ''}
      ${output && !running ? `<details class="job-out"><summary>Output</summary><pre>${esc(output.slice(0, 6000))}${output.length > 6000 ? `\n… showing the first 6000 of ${output.length} characters${j.transcript ? '. Open the subagent for the full transcript.' : ''}` : ''}</pre></details>` : ''}
    </div>`;
}
export function renderSide(s) {
  const el = $('#tasks');
  if (!el) return;
  const file = bgFile();
  const e = file ? S.bg.get(file) : null;
  const jobs = bgJobs(e?.data, s);
  const advisors = (e?.data?.subagents || []).filter(x => x.advisor);
  // Latest activity first. startedAt only counts when nothing better is known: it can be when this page first saw the job.
  const lastActivity = j => j.status !== 'running' && Date.parse(j.finishedAt) || Math.max(Date.parse(j.updatedAt) || 0, j.live?.lastUpdate || 0) || Date.parse(j.startedAt) || 0;
  const byActivity = jobs.map(j => [lastActivity(j), j]).sort((a, b) => b[0] - a[0]).map(x => x[1]);
  const running = byActivity.filter(j => j.status === 'running');
  const finished = byActivity.filter(j => j.status !== 'running');
  const { total, done } = countTasks(s);
  // One source for the panel and its top-bar button (sideButton reads it right after): activity is anything the
  // Activity tab lists. A failed /background read keeps the last reply's jobs and the live registry's.
  const activity = !!(jobs.length || advisors.length);
  S.sideCounts = { running: running.length, jobs: jobs.length, advisors: advisors.length, total, activity };
  el.hidden = !(S.sideOpen && (total || activity));
  const tab = total && S.sideTab === 'plan' ? 'plan' : 'activity';
  // Finished splits into subagents and background tasks (bash jobs): the filter shows one kind, All shows both as
  // separate groups. The filter only appears when both kinds are there.
  const finKinds = [['subagent', 'Subagents', finished.filter(j => j.type !== 'bash')], ['bash', 'Background tasks', finished.filter(j => j.type === 'bash')]];
  const finKind = finKinds.some(([k, , list]) => k === S.finishedKind && list.length) ? S.finishedKind : 'all';
  const finList = list => { const shown = list.slice(0, 60); return shown.map(jobCard).join('') + (list.length > shown.length ? `<div class="side-empty">and ${list.length - shown.length} older</div>` : ''); };
  const bothKinds = finKinds.every(([, , list]) => list.length);
  const finFilter = bothKinds ? `<div class="side-tabs finished-filter" role="group" aria-label="Show finished">${[['all', 'All', finished], ...finKinds].map(([k, label, list]) => `<button type="button" class="${finKind === k ? 'on' : ''}" aria-pressed="${finKind === k}" data-act="finishedKind" data-kind="${k}">${label} <small>${list.length}</small></button>`).join('')}</div>` : '';
  const finBody = finKind === 'all'
    ? (bothKinds ? finKinds.map(([, label, list]) => `<div class="side-label finished-kind">${label} <span>${list.length}</span></div>${finList(list)}`).join('') : finList(finished))
    : finList(finKinds.find(([k]) => k === finKind)[2]);
  setIfChanged(el, `<div class="side-head"><div class="side-tabs" role="group" aria-label="Session panel"><button type="button" class="${tab === 'plan' ? 'on' : ''}" aria-pressed="${tab === 'plan'}" data-act="sideTab" data-tab="plan" ${total ? '' : 'disabled'}>Plan${total ? ` <small>${done}/${total}</small>` : ''}</button><button type="button" class="${tab === 'activity' ? 'on' : ''}" aria-pressed="${tab === 'activity'}" data-act="sideTab" data-tab="activity">Activity${running.length ? ` <small>${running.length}</small>` : ''}</button></div><button class="btn sm ghost" data-act="closeSide" aria-label="Close panel">✕</button></div>
      ${tab === 'plan' ? `<div class="side-plan"><div class="side-plan-progress"><span>${done} of ${total} complete</span><progress value="${done}" max="${total}"></progress></div>${planPhases(s, current().kind === 'session')}${current().kind === 'session' ? '<button class="btn sm ghost todo-clear" data-act="clearTodos">Clear task plan</button>' : ''}</div>` :
      `${jobs.length ? `${e?.error ? `<div class="side-sec"><div class="side-empty">Could not read background work: ${esc(e.error)}</div></div>` : ''}<div class="side-sec"><div class="side-label">Running <span>${running.length}</span></div>${running.map(jobCard).join('') || '<div class="side-empty">Nothing running right now.</div>'}</div>
      ${finished.length ? `<details class="side-sec" ${S.finishedOpen ? 'open' : ''} data-finished><summary class="side-label">Finished <span>${finished.length}</span></summary>${finFilter}${finBody}</details>` : ''}` : `<div class="side-sec"><div class="side-empty">${e?.error ? 'Could not read background work: ' + esc(e.error) : 'No background work yet.'}</div></div>`}
      ${advisors.length ? `<div class="side-sec"><div class="side-label">Advisors <span>${advisors.length}</span></div>${advisors.map(x => `<div class="job"><div class="job-top"><b>${esc(x.name === '__advisor' ? 'Default' : x.name.slice('__advisor.'.length))}</b><span class="dur">${esc(ago(x.updatedAt))}</span></div>${x.model ? `<div class="job-sub">${esc(modelName(x.model))}</div>` : ''}<button class="btn sm ghost job-open" data-sub="${esc(x.file)}">Open transcript →</button></div>`).join('')}</div>` : ''}`}`);
  // A live Reasoning box follows new text until the user scrolls it (swapHtml keeps it pinned while it sits at the bottom).
  el.querySelectorAll('.job-thought[open] pre').forEach(p => { if (!touched.has(p)) p.scrollTop = p.scrollHeight; });
}
export function changesButton(messages, key, partial) {
  const files = new Set();
  for (const m of messages) for (const f of realFiles(m.tool)) files.add(f.path);
  if (partial) return `<a class="btn sm ghost" href="#/changes/${encodeURIComponent(key)}" title="Review every file this session changed" aria-label="Changes">± <span class="lbl">Changes</span></a>`;
  if (!files.size) return '';
  return `<a class="btn sm ghost" href="#/changes/${encodeURIComponent(key)}" title="Review every file this session changed" aria-label="${files.size} ${files.size === 1 ? 'file' : 'files'} changed">± <span class="lbl">${files.size} ${files.size === 1 ? 'file' : 'files'} changed</span></a>`;
}
export function sideButton() {
  const c = S.sideCounts || {};
  if (!c.activity) return '';
  const bits = [c.running ? `<span class="badge live">${c.running} running</span>` : c.jobs ? `${c.jobs} background` : '', c.advisors ? `${c.advisors} advisor${c.advisors === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  return `<button class="btn sm ghost ${S.sideOpen && (S.sideTab === 'activity' || !c.total) ? 'on' : ''}" data-act="side" title="Background tasks and advisors" aria-label="Background tasks and advisors${bits ? ': ' + bits.replace(/<[^>]+>/g, '') : ''}">⧉ <span class="lbl">${bits}</span></button>`;
}

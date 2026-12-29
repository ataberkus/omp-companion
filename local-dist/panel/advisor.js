// The advisor: its notes, transcript and menu.
import { activityBlock, rowOpen, unreadSteer } from '../activity/rows.js';
import { md } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { composerIcons } from '../composer/queue.js';
import { api } from '../core/api.js';
import { clock, esc, fmtTokens } from '../core/format.js';
import { S } from '../core/state.js';
import { features } from '../engines/views.js';
import { splitSel } from '../models/catalog.js';
import { modelLabel } from '../models/labels.js';
import { closeThinkMenu, placeMenu } from '../models/thinking-menu.js';
import { current } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

export const bgFile = () => {
  const c = current();
  // A Claude Code or Codex CLI session has no OMP session file: its subagents come from /background?session=<id> (key "claude:<id>").
  if (c.kind === 'session') { const s = S.store?.sessions.find(x => x.id === c.id); return features(s).panelSubagents ? 'claude:' + s.id : s?.sessionFile || ''; }
  return c.kind === 'native' ? c.file : '';
};
S.advTx = new Map();
function advisorFiles(file) { return (S.bg.get(file)?.data?.subagents || []).filter(x => x.advisor); }
export async function loadAdvisorTx(file) {
  if (!S.advReviews || S.advHidden) return;
  for (const a of advisorFiles(file)) {
    const e = S.advTx.get(a.file) || {};
    if (e.loading || (e.updatedAt === a.updatedAt && e.data) || (e.at && Date.now() - e.at < 4000)) continue;
    e.loading = true; S.advTx.set(a.file, e);
    try { e.data = await api('/transcript?file=' + encodeURIComponent(a.file)); e.updatedAt = a.updatedAt; } catch { }
    e.loading = false; e.at = Date.now();
    S.lastSig = ''; update();
  }
}
export function withAdvisor(messages, file) {
  if (!file) return messages;
  if (!S.advReviews || S.advHidden) return messages;
  const extra = [];
  for (const a of advisorFiles(file)) {
    const name = a.name === '__advisor' || a.name === '__advisor.default' ? '' : a.name.slice('__advisor.'.length);
    for (const m of S.advTx.get(a.file)?.data?.messages || []) if (['thinking', 'tool', 'assistant'].includes(m.role)) extra.push({ ...m, adv: name || 'advisor', id: 'adv-' + m.id });
  }
  if (!extra.length) return messages;
  const t = m => new Date(m.at).getTime() || 0;
  const since = messages.length ? t(messages[0]) : 0;
  // Unread steers stay last: sorting by their send time would put them back into the middle of the live turn.
  let end = messages.length;
  while (end > 0 && unreadSteer(messages[end - 1])) end--;
  return [...messages.slice(0, end), ...extra.filter(m => t(m) >= since)].map((m, i) => [m, i]).sort((a, b) => t(a[0]) - t(b[0]) || a[1] - b[1]).map(x => x[0]).concat(messages.slice(end));
}
export function advisorReview(group) {
  if (!S.advReviews || S.advHidden) return '';
  const thoughts = group.filter(m => m.role === 'thinking').length, tools = group.filter(m => m.role === 'tool').length, replies = group.filter(m => m.role === 'assistant');
  const who = [...new Set(group.map(m => m.adv))].join(', ');
  const open = rowOpen.get('adv:' + group[0].id);
  const bits = [thoughts ? `${thoughts} thought${thoughts === 1 ? '' : 's'}` : '', tools ? `${tools} tool call${tools === 1 ? '' : 's'}` : '', replies.length ? `${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}` : ''].filter(Boolean).join(' · ');
  const body = [];
  for (let i = 0; i < group.length; i++) {
    if (group[i].role === 'assistant') { body.push(`<div class="adv-reply md">${md(group[i].text)}</div>`); continue; }
    const g = [];
    while (i < group.length && group[i].role !== 'assistant') g.push(group[i++]);
    i--;
    body.push(activityBlock(g, false));
  }
  return `<details class="advisor-review" data-remember="adv:${esc(group[0].id)}" ${open ? 'open' : ''}><summary><span class="adv-icon">⚑</span> Advisor review${who && who !== 'advisor' ? ' · ' + esc(who) : ''} <span class="muted">${esc(bits)}</span><time>${esc(clock(group[0].at))}</time></summary><div class="adv-body">${body.join('')}</div></details>`;
}
// OMP's /advisor status names only provider/id; the reasoning level lives in the configured role (provider/id:level).
function advisorModelLabel(sel) {
  const role = splitSel(S.advCfg?.model);
  return modelLabel(sel, role.sel === sel ? role.thinking : '');
}
export function advisorChip(s) {
  const a = s.advisor;
  const label = !a ? 'Advisor' : !a.enabled ? 'Advisor off' : a.noModel ? 'Advisor: no model' : 'Advisor' + (a.model ? ' · ' + advisorModelLabel(a.model.split(', ')[0]) : ' on');
  return `<button class="model-chip adv-chip ${a?.enabled && !a.noModel ? 'on' : ''}" data-act="advMenu" title="${esc(label)}: a second model that reviews each turn">${composerIcons.flag} <span>${esc(label)}</span> ${composerIcons.down}</button>`;
}
export async function openAdvMenu(btn) {
  closeThinkMenu();
  // Claim the menu before the await: a second click closes it instead of stacking another one.
  const el = document.createElement('div');
  el.id = 'advMenu'; el.className = 'think-menu adv-menu'; el._btn = btn; el.style.visibility = 'hidden';
  document.body.appendChild(el);
  const view = S.view;
  try { S.advCfg = await api('/advisor'); } catch { }
  const c = current();
  const s = c.kind === 'session' && S.store?.sessions.find(x => x.id === c.id);
  if (!s || !el.isConnected || S.view !== view || !btn.isConnected) { el.remove(); return; }
  const a = s.advisor || {};
  const role = S.advCfg?.model;
  const files = advisorFiles(s.sessionFile || '');
  const pct = a.contextWindow ? Math.round(a.contextTokens / a.contextWindow * 100) : null;
  el.innerHTML = `<div class="tm-head">Advisor</div>
      <label class="adv-toggle"><span>Hide all advisor output in chat (advisor keeps running)</span><span class="switch"><input type="checkbox" data-advhidden ${S.advHidden ? 'checked' : ''}><span></span></span></label>
      <label class="adv-toggle"><span>Show advisor reviews in chat</span><span class="switch"><input type="checkbox" data-advreviews ${S.advReviews ? 'checked' : ''} ${S.advHidden ? 'disabled' : ''}><span></span></span></label>
      <label class="adv-toggle"><span>Important notes only (concern + blocker)</span><span class="switch"><input type="checkbox" data-advimportant ${S.advImportant ? 'checked' : ''} ${S.advHidden ? 'disabled' : ''}><span></span></span></label>
      <label class="adv-toggle"><span>${a.enabled && !a.noModel ? 'On for this session' : a.noModel ? 'On, but no model set' : s.advisor ? 'Off for this session' : 'Status unknown'}</span><span class="switch"><input type="checkbox" data-advset ${a.enabled ? 'checked' : ''}><span></span></span></label>
      <div class="adv-info">${a.model ? `<div>Model <b title="${esc(a.model)}">${esc(a.model.split(', ').map(advisorModelLabel).join(', '))}</b></div>` : role ? `<div>Model <b title="${esc(role)}">${esc(advisorModelLabel(splitSel(role).sel))}</b> <span class="muted">from ${esc(S.advCfg.source)}</span></div>` : '<div>No advisor model set yet.</div>'}
        ${pct != null ? `<div>Context ${fmtTokens(a.contextTokens)} / ${fmtTokens(a.contextWindow)} (${pct}%)</div>` : ''}${typeof a.cost === 'number' ? `<div>Spend $${a.cost.toFixed(4)}</div>` : ''}${a.state && a.enabled ? `<div>State: ${esc(a.state)}</div>` : ''}</div>
      <button data-advact="model"><span aria-hidden="true">◆</span> Change advisor model…</button>
      <button data-advact="status"><span aria-hidden="true">↻</span> Refresh status</button>
      ${files.map(f => `<button data-sub="${esc(f.file)}"><span aria-hidden="true">▸</span> Open ${esc(f.name === '__advisor' ? 'advisor' : f.name.slice(10))} transcript</button>`).join('')}
      <div class="adv-note">Changing the model updates ${S.advCfg?.source === 'WATCHDOG.yml' ? 'your <code>WATCHDOG.yml</code>' : 'the <code>advisor</code> model role'} (all sessions) and restarts this session's OMP while it is idle.</div>`;
  placeMenu(el, btn);
  el.style.visibility = '';
  el.querySelector('input,button')?.focus();
}
export async function advisorAction(action, model) {
  const c = current();
  if (c.kind !== 'session') return;
  closeThinkMenu();
  try { await api(`/sessions/${c.id}/command?lean=1`, { type: 'advisor', action, model }); if (action === 'model') S.advCfg = null; await refresh(); }
  catch (err) { toast(err.message, 'err'); }
}

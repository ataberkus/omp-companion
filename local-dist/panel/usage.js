// The live usage panel.
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { current } from '../sessions/model.js';

// Polls /api/usage every 2 min while open and the tab is visible; one request in flight at most; errors keep the last good data.
const USAGE_POLL = 2 * 60 * 1000;
S.usage = { sid: '', q: '', data: null, error: '', at: '', busy: false, timer: 0 };
export function openUsage(btn) {
  closeUsage();
  // A Claude Code history row has no panel session: the account's last Claude windows (GET /api/usage?engine=claude).
  const c = current(); if (c.kind !== 'session' && c.kind !== 'native') return;
  const sid = c.kind === 'session' ? c.id : 'f:' + c.file;
  const q = c.kind === 'session' ? 'session=' + encodeURIComponent(c.id) : 'engine=' + encodeURIComponent(btn.dataset.engine || 'claude') + (btn.dataset.model ? '&model=' + encodeURIComponent(btn.dataset.model) : '');
  if (S.usage.sid !== sid) S.usage = { sid, q, data: null, error: '', at: '', busy: false, timer: 0 };
  const el = document.createElement('div');
  el.id = 'usagePanel'; el.className = 'usage-panel'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Plan usage limits');
  document.body.appendChild(el); el._btn = btn;
  const r = btn.getBoundingClientRect();
  // Right-align under the button, but never let the left edge leave the viewport (narrow screens).
  el.style.top = r.bottom + 6 + 'px'; el.style.right = Math.max(8, Math.min(innerWidth - r.right, innerWidth - el.offsetWidth - 8)) + 'px';
  renderUsage(); usagePoll(); el.querySelector('button')?.focus({ preventScroll: true });
}
export function closeUsage() {
  const el = $('#usagePanel'); if (!el) return;
  const back = el.contains(document.activeElement);
  clearTimeout(S.usage.timer); el.remove();
  if (back && el._btn?.isConnected) el._btn.focus({ preventScroll: true });
}
export async function usagePoll() {
  if (!$('#usagePanel')) return; // closeUsage already cleared the timer
  clearTimeout(S.usage.timer);
  if (document.hidden || S.usage.busy) return; // a running poll reschedules itself when it lands
  const u = S.usage; u.busy = true; renderUsage();
  // Server worst case: runner start (sessions without a model) + the 20 s `omp usage --json` limit.
  try { u.data = await api('/usage?' + u.q, undefined, { timeout: 70000 }); u.error = ''; u.at = u.data.updatedAt; }
  catch (e) { u.error = e.message; }
  u.busy = false;
  if (S.usage !== u) return; // the panel moved to another session meanwhile
  renderUsage();
  clearTimeout(u.timer);
  if ($('#usagePanel') && !document.hidden) u.timer = setTimeout(usagePoll, USAGE_POLL);
}
const usageReset = t => {
  const ms = t - Date.now();
  if (ms <= 0) return 'resetting';
  if (ms < 864e5) { const m = Math.round(ms / 6e4); return `resets in ${m >= 60 ? Math.floor(m / 60) + 'h ' : ''}${m % 60}m`; }
  return 'Resets ' + new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
};
function renderUsage() {
  const el = $('#usagePanel'); if (!el) return;
  const { data, error, at, busy } = S.usage;
  let rowIdx = 0;
  const warns = [];
  const row = l => {
    const pct = l.fraction === undefined ? undefined : Math.max(0, l.fraction * 100);
    const id = 'ul-row-' + (++rowIdx);
    if (pct !== undefined && pct >= 80) warns.push({ id, label: l.label, pct, resetsAt: l.resetsAt });
    return `<div class="ul-row" id="${id}" title="${esc(l.summary + (l.notes.length ? '\n' + l.notes.join('\n') : ''))}">
        <div class="ul-line"><span class="ul-name">${esc(l.label)}${l.detail ? ` <small>${esc(l.detail)}</small>` : ''}</span>
        <span class="ul-meta">${l.resetsAt !== undefined ? esc(usageReset(l.resetsAt)) + ' ' : ''}<b>${pct === undefined ? esc(l.summary) : Math.round(pct) + '%'}</b></span></div>
        <div class="ul-bar"><i class="${pct >= 90 ? 'hot' : ''}" style="--w:${Math.min(100, Math.max(0, pct || 0)) / 100}"></i></div></div>`;
  };
  const acct = a => `<section class="ul-acct"><div class="ul-head">${esc(a.name)}</div>${a.notes.map(n => `<div class="ul-note">${esc(n)}</div>`).join('')}
        ${a.unavailable ? `<div class="ul-note">Remaining quota unavailable: ${esc(a.unavailable)}.</div>` : a.limits.map(row).join('')}</section>`;
  // The session's provider comes first; the server already orders them.
  // A skeleton of the panel while the first reply is on its way (a Claude Code session's comes first, from Claude's own limits).
  const body = !data ? (error ? '' : '<div class="ul-skel" role="status" aria-label="Checking usage"><i></i><i></i><i></i><span class="sr-only">Checking usage…</span></div>')
    : data.providers.map(p => `<section class="ul-prov"><h3 class="ul-prov-name">${esc(p.provider)}</h3>
        ${p.unavailable ? `<div class="ul-note">Remaining quota unavailable: ${esc(p.unavailable)}.</div>` : ''}${p.accounts.map(acct).join('')}</section>`).join('');
  const warnHtml = warns.map(w => `<div class="quota-warn" role="status"><span>Quota running low: <b>${esc(w.label)}</b> (${Math.round(w.pct)}% used${w.resetsAt ? ', ' + esc(usageReset(w.resetsAt)) : ''})</span><a href="#${w.id}" onclick="event.preventDefault();document.getElementById('${w.id}')?.scrollIntoView({block:'nearest'})">View row</a></div>`).join('');
  el.innerHTML = `<div class="ul-top"><span>Usage${data ? ` · ${esc(data.provider)}/${esc(data.model)}` : ''}</span>
      ${S.usage.sid.startsWith('f:') ? '' : '<button class="btn-reset" data-act="usageChat" title="Post a /usage snapshot to the chat">/usage ↗</button>'}</div>${warnHtml}${body}
      ${error ? `<div class="ul-err">${esc(error)}</div>` : ''}
      <div class="ul-foot">${busy ? '<span class="spinner"></span> Refreshing…' : at ? 'Updated ' + esc(new Date(at).toLocaleTimeString()) + ' · every 2 min' : ''}</div>`;
}

// OMP's ask dialog: every question at once, checkboxes for multi-select, radios for single choice, free text for Other.
// The recommended option is outlined and tagged; a "(Recommended)" its label carries (Claude Code's and Antigravity's
// way of marking it) is shown once, as the tag. The value sent back stays the exact label.
export const recLabel = (label, rec) => rec ? label.replace(/^\s*\(recommended\)\s*|\s*\(recommended\)\s*$/i, '') || label : label;

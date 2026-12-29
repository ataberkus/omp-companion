// /btw side questions.
import { md } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { api } from '../core/api.js';
import { $, agoText, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { update } from '../thread/view.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

// OMP answers them from the session's context in a separate turn; nothing is added to the conversation.
// Per session: open, topic (record id; '' = a new question), history list shown, busy while asking.
S.btw = new Map();
export const btwState = id => S.btw.get(id) || S.btw.set(id, { open: false, topic: '', history: false, busy: false, loading: false }).get(id);
export const btwLatest = r => r.followUps?.at(-1) || r;
export function renderBtw(s) {
  const el = $('#btw');
  if (!el) return;
  const st = s ? S.btw.get(s.id) : null;
  el.hidden = !st?.open;
  if (el.hidden) return;
  const recs = s._btw || [], rec = st.topic ? recs.find(r => r.id === st.topic) : null, running = !!rec && btwLatest(rec).status === 'running';
  setIfChanged($('#btwHead'), `<b>Side question</b><span class="muted grow">Answered from this session’s context; not added to the conversation.</span><button class="btn sm ghost${st.history ? ' on' : ''}" data-act="btwHistory" aria-pressed="${st.history}">History</button>${rec || st.history ? '<button class="btn sm ghost" data-act="btwNew">New question</button>' : ''}<button class="btn sm ghost" data-act="btwClose" aria-label="Close side questions">✕</button>`);
  const turn = t => `<div class="btw-turn"><div class="btw-q">${esc(t.question)}</div><div class="btw-a md">${t.answer ? md(t.answer) : t.status === 'running' ? '<span class="spinner"></span> Thinking…' : ''}${t.status === 'error' ? `<div class="err">${esc(t.error || 'The side question failed.')}</div>` : t.status === 'cancelled' || t.status === 'interrupted' ? `<div class="muted">${t.status === 'cancelled' ? 'Cancelled' : 'Interrupted'}</div>` : ''}</div></div>`;
  setIfChanged($('#btwBody'), st.history ? (st.loading ? '<div class="working"><span class="spinner"></span> Loading…</div>' : recs.length ? `<div class="btw-list">${recs.map(r => `<button class="btw-topic" data-btwtopic="${esc(r.id)}"><span>${esc(r.question)}</span><small class="muted">${r.followUps.length ? `${r.followUps.length + 1} questions · ` : ''}${esc(agoText(new Date(r.createdAt).toISOString()))}</small></button>`).join('')}</div>` : '<div class="muted">No side questions in this session yet.</div>')
    : rec ? [rec, ...rec.followUps].map(turn).join('') : '');
  setIfChanged($('#btwForm'), st.history ? '' : `<form class="btw-form" data-btwform><input name="q" autocomplete="off" maxlength="20000" aria-label="${rec ? 'Follow-up question' : 'Side question'}" placeholder="${rec ? 'Ask a follow-up…' : 'Ask about this session without interrupting it…'}" ${running || st.busy ? 'disabled' : ''}>${running ? '<button class="btn sm ghost" type="button" data-act="btwCancel">Cancel</button>' : `<button class="btn sm primary" type="submit" ${st.busy ? 'disabled' : ''}>Ask</button>`}</form>`);
  const body = $('#btwBody');
  if (running && body) body.scrollTop = body.scrollHeight;
}
export async function askBtw(id, question, recordId) {
  const st = btwState(id);
  Object.assign(st, { open: true, history: false, busy: true }); update();
  try {
    const r = await api(`/sessions/${encodeURIComponent(id)}/command`, { type: 'btw', question, ...(recordId ? { recordId } : {}) }, { timeout: 70000 });
    if (r.record?.id) st.topic = r.record.id;
    await refresh(); return true;
  } catch (e) { toast(e.message, 'err'); return false; }
  finally { st.busy = false; update(); }
}
export async function btwHistory(id) {
  const st = btwState(id);
  st.history = !st.history;
  if (st.history) { st.loading = true; update(); try { await api(`/sessions/${encodeURIComponent(id)}/command`, { type: 'btw_history' }, { timeout: 60000 }); await refresh(); } catch (e) { toast(e.message, 'err'); } st.loading = false; }
  update();
}

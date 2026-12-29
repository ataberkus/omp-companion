// Questions a session asks, and answering them.
import { drafts } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { attached } from '../composer/images.js';
import { autosize } from '../composer/layout.js';
import { api } from '../core/api.js';
import { coarseMq } from '../core/device.js';
import { $, esc } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { recLabel } from '../panel/usage.js';
import { customPanel, panelSent, sizePanels } from './custom-panel.js';
import { current } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { keepFocus, setIfChanged } from '../ui/dom-patch.js';
import { inboxIcons } from '../ui/icons.js';
import { toast } from '../ui/toast.js';

// A form's questions (companion/omp/hosts/form-dialog.mjs) may come with text around them, preselected or unavailable options, no
// free text, or be a text field; none of them holds the answer back (novalidate).
const ASK_INPUT = new Set(['number', 'date', 'time', 'datetime-local', 'month', 'week', 'email', 'url', 'tel']);
const askField = (x, i) => {
  const attrs = `name="c${i}" class="ask-text" maxlength="20000" placeholder="${esc(x.text.placeholder)}" aria-label="${esc(x.question)}"`;
  return x.text.multiline ? `<textarea ${attrs} rows="3"${spell()}>${esc(x.text.value)}</textarea>`
    : `<input ${attrs} type="${ASK_INPUT.has(x.text.type) ? x.text.type : 'text'}"${x.text.type === 'number' ? ' step="any"' : ''} value="${esc(x.text.value)}">`;
};
const askForm = (q, cancel) => `<form data-askform="${esc(q.id)}" novalidate>${q.questions.map((x, i) => `<fieldset class="ask-q" data-qid="${esc(x.id)}">
      <legend>${x.header ? `<span class="ask-chip">${esc(x.header)}</span>` : ''}${esc(x.question)}${x.multi ? ' <span class="muted">· choose any</span>' : ''}${x.required ? ' <span class="muted">· required</span>' : ''}</legend>${x.context ? `<p class="ask-context">${esc(x.context)}</p>` : ''}
      ${x.options.length ? `<div class="question-options">${x.options.map((o, j) => `<label class="ask-opt${j === x.recommended ? ' rec' : ''}${o.disabled ? ' off' : ''}"><input type="${x.multi ? 'checkbox' : 'radio'}" name="q${i}" value="${esc(o.label)}"${o.checked ? ' checked' : ''}${o.disabled ? ' disabled' : ''}><span>${esc(recLabel(o.label, j === x.recommended))}${j === x.recommended ? ' <em class="ask-rec">Recommended</em>' : ''}</span>${o.description ? `<small>${esc(o.description)}</small>` : ''}${o.preview ? `<pre class="ask-preview">${esc(o.preview)}</pre>` : ''}</label>`).join('')}</div>` : ''}
      ${x.text ? askField(x, i) : x.noOther ? '' : `<input name="c${i}" class="ask-other" maxlength="20000" placeholder="Other (type your own)" aria-label="Other answer: ${esc(x.question)}"${x.multi ? '' : ' data-single'}>`}
    </fieldset>`).join('')}<div class="question-actions"><button class="btn sm primary" type="submit">${q.questions.length > 1 ? 'Submit answers' : 'Submit answer'}</button>${cancel}</div></form>`;
const formKey = f => f.dataset.uiform ?? f.dataset.askform ?? f.dataset.uitext;
// One short choice: its options answer at once, and any other answer is typed in the message box below it.
export const plainAsk = q => q.method === 'ask' && q.questions?.length === 1 && (x => !x.multi && !x.text && x.options.length > 0 && !x.options.some(o => o.preview || o.checked))(q.questions[0]);
export const askAnswer = (q, selectedOptions, customInput) => ({ answers: [{ id: q.questions[0].id, selectedOptions, customInput }] });
// The question the message box can answer: the first one, when it takes free text that is not a secret.
export const boxQuestion = s => { const q = s?.uiRequests?.[0]; return q && (plainAsk(q) ? !q.questions[0].noOther : q.method === 'input' && !q.secret) ? q : null; };
// Question id → true while a draft begun before the question came is still in the box: it stays a message, not an answer.
const askHeld = new Map();
export function answering(s, text) {
  const q = boxQuestion(s);
  if (!q) return null;
  if (!text) askHeld.set(q.id, false); else if (!askHeld.has(q.id)) askHeld.set(q.id, true);
  return askHeld.get(q.id) || attached().length || /^\/\S/.test(text) ? null : q;
}
const optionButton = (q, label, { n = 0, desc = '', rec = false, on = false, off = false } = {}) => `<button type="button" class="question-option${rec ? ' rec' : ''}${on ? ' checked' : ''}" data-uichoice="${esc(q.id)}" data-uivalue="${esc(label)}"${n ? ` data-n="${n}" aria-keyshortcuts="${n}"` : ''}${on ? ' aria-pressed="true"' : ''}${off ? ' disabled' : ''}><span class="qo-text"><span>${esc(recLabel(label, rec))}${rec ? ' <em class="ask-rec">Recommended</em>' : ''}</span>${desc ? `<small>${esc(desc)}</small>` : ''}</span>${n ? `<kbd aria-hidden="true">${n}</kbd>` : ''}</button>`;

export function renderQuestions(s) {
  const el = $('#questions'), questions = s?.uiRequests || [];
  el.hidden = !questions.length;
  if (!questions.length) { el.dataset.first = ''; setIfChanged(el, ''); return; }
  const first = el.dataset.first;
  // Answers typed or ticked in any pending question, and the focus, survive the re-render.
  const kept = [...el.querySelectorAll('form')].map(f => [formKey(f), [...f.elements].map(x => [x.value, x.checked])]);
  const html = questions.map((q, at) => {
    const plain = plainAsk(q), x = plain ? q.questions[0] : null, form = q.method === 'ask' && !plain, key = i => at === 0 && i < 9 ? i + 1 : 0;
    const cancel = `<button type="button" class="btn sm ghost question-cancel" data-uicancel="${esc(q.id)}"${q.method === 'custom' ? '>Close panel' : ' aria-label="Cancel question">Cancel'}</button>`;
    const note = x ? x.context : q.method === 'confirm' ? q.message : '';
    return `<section class="question" data-question="${esc(q.id)}" aria-label="OMP question">
      ${form ? askForm(q, cancel) : `<header class="question-head">${inboxIcons.ask}<strong>${esc(x ? x.question : q.title)}</strong>${cancel}</header>`}
      ${note ? `<p>${esc(note)}</p>` : ''}
      ${plain ? `<div class="question-options">${x.options.map((o, i) => optionButton(q, o.label, { n: key(i), desc: o.description, rec: i === x.recommended, off: o.disabled })).join('')}</div>` : ''}
      ${q.method === 'select' ? `<div class="question-options">${q.options.map((o, i) => optionButton(q, o, { n: key(i), desc: q.optionDetails?.[i]?.description, on: q.checked?.includes(i), off: q.disabled?.includes(i) })).join('')}</div>` : ''}
      ${q.method === 'confirm' ? `<div class="question-actions"><button type="button" class="btn sm primary" data-uiconfirm="${esc(q.id)}" data-confirmed="true">Yes</button><button type="button" class="btn sm" data-uiconfirm="${esc(q.id)}" data-confirmed="false">No</button></div>` : ''}
      ${(q.method === 'input' && q !== boxQuestion(s)) || q.method === 'editor' ? `<form data-uiform="${esc(q.id)}">${q.method === 'input' ? `<input name="answer" maxlength="20000"${q.secret ? ' type="password" autocomplete="off"' : ''} placeholder="${esc(q.placeholder || 'Your answer')}" aria-label="${esc(q.title)}">` : `<textarea name="answer" maxlength="200000" rows="3" aria-label="${esc(q.title)}"${spell()}>${esc(q.prefill || '')}</textarea>`}<div class="question-actions"><button class="btn sm primary" type="submit">Submit answer</button></div></form>` : ''}
      ${q.method === 'custom' ? customPanel(q) : ''}
    </section>`;
  }).join('');
  keepFocus(el, () => setIfChanged(el, html));
  if (S.role === 'read') for (const x of el.querySelectorAll('button,input,textarea')) x.disabled = true;
  for (const [key, values] of kept) {
    const f = [...el.querySelectorAll('form')].find(x => formKey(x) === key);
    if (!f || f.elements.length !== values.length) continue;
    [...f.elements].forEach((x, i) => { if (x.type === 'checkbox' || x.type === 'radio') x.checked = values[i][1]; else if (x.name && x.value !== values[i][0]) x.value = values[i][0]; });
  }
  el.dataset.first = questions[0].id;
  // A new question never takes the focus from where the user is; with the focus nowhere, it goes to the first answer.
  const a = document.activeElement, free = !a || a === document.body;
  if (first !== questions[0].id && free) el.querySelector('.question')?.querySelector('[data-uicustom],input,textarea,[data-uichoice]:not(:disabled),[data-uiconfirm]')?.focus({ preventScroll: true });
  for (const id of panelSent.keys()) if (!questions.some(q => q.id === id)) panelSent.delete(id);
  if (questions.some(q => q.method === 'custom')) sizePanels();
}

// Answers a session's question from its own view or from its inbox row (the row names its session).
export async function answerQuestion(id, answer, control) {
  const c = current(), sid = control.closest('[data-session]')?.dataset.session || (c.kind === 'session' ? c.id : '');
  if (!sid) return false;
  const box = control.closest('.question,.req'), held = box ? [...box.querySelectorAll('button,input,textarea')].filter(el => !el.disabled) : [];
  let ok = true;
  held.forEach(el => { el.disabled = true; });
  try { await api(`/sessions/${encodeURIComponent(sid)}/command?lean=1`, { type: 'answer', id, ...answer }); }
  catch (e) { ok = false; toast(e.message, 'err'); }
  await refresh();
  // A re-render replaces the section once the question clears; if it didn't, make it usable again.
  held.forEach(el => { el.disabled = false; });
  // The answered button is gone, and the focus with it: on to the next request, or the message box.
  const a = document.activeElement;
  if (ok && !coarseMq?.matches && (!a || a === document.body)) (current().kind === 'inbox' ? $('#inboxRows .req .inbox-row') : $('#questions [data-n]') || $('#input'))?.focus({ preventScroll: true });
  return ok;
}
// The message box's text as the answer to the question above it.
export async function answerTyped() {
  const c = current(), view = S.view, input = $('#input'), text = input?.value.trim();
  const s = c.kind === 'session' ? S.store?.sessions.find(x => x.id === c.id) : null, q = text ? answering(s, text) : null;
  if (!q) return;
  input.value = ''; drafts.delete(view); autosize(input); update();
  if (await answerQuestion(q.id, q.method === 'input' ? { value: text } : askAnswer(q, [], text), input)) return;
  drafts.set(view, text);
  if (S.view === view && !$('#input').value) { $('#input').value = text; autosize($('#input')); askHeld.set(q.id, false); update(); }
}

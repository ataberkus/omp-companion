// ui.formDialog: OMP's `ask` tool, extensions and MCP elicitations hand their host one HTML <form> (tools/html-form). The
// dashboard and the phone app already draw OMP's question card, so the form is parsed with OMP's own parser and shown as
// one: a question per named control (and per <booldeck> card), its prefilled values, and the text around it. No HTML the
// model wrote reaches a client. Without this member OMP asks a form's fields one dialog at a time.
import { sdkFile } from '../omp-compat.mjs';
export async function loadFormDialog(at) {
 const [parse, data] = await Promise.all([at(sdkFile.formParse), at(sdkFile.formData)]);
 const sdk = {
  parseHtmlForm: parse.parseHtmlForm, spansText: parse.spansText, defaultFormData: data.defaultFormData, fieldQuestions: data.fieldQuestions,
  fieldContexts: data.fieldContexts, formContext: data.formContext, cardQuestion: data.cardQuestion, cardContext: data.cardContext,
  choiceValue: data.choiceValue, textValue: data.textValue, isArrayChoice: data.isArrayChoice,
 };
 for (const [name, value] of Object.entries(sdk)) if (typeof value !== 'function') throw new Error(`OMP's ${name} was not found`);
 return html => formQuestions(sdk, html);
}

// Answers come back by label, so two options that read the same are told apart.
function labelled(options) {
 const seen = new Map();
 return options.map(o => {
  const n = (seen.get(o.label) ?? 0) + 1;
  seen.set(o.label, n);
  return n > 1 ? { ...o, label: `${o.label} (${n})` } : o;
 });
}

/** { questions, defaults, data(results) }: the form as question-card questions (see askQuestion in session-views.mjs), the
 *  data it submits untouched, and the data for a card's answers ([{ id, selectedOptions, customInput }]). */
function formQuestions(sdk, html) {
 const form = sdk.parseHtmlForm(html), titles = sdk.fieldQuestions(form), contexts = sdk.fieldContexts(form);
 const questions = [], readers = new Map();
 const add = (question, read) => { const id = `f${questions.length}`; questions.push({ id, optional: true, ...question }); readers.set(id, read); };
 for (const field of form.fields) {
  if (!field.name) continue;
  const base = { question: titles.get(field) || field.name, context: contexts.get(field) || undefined, ...(field.required ? { required: true } : {}) };
  if (field.kind === 'text') {
   add({ ...base, options: [], text: { type: field.type, multiline: field.multiline, value: field.value, placeholder: field.placeholder } },
    a => sdk.textValue(field, a.customInput ?? ''));
   continue;
  }
  const options = labelled(field.options.map(o => ({ label: sdk.spansText(o.label).trim() || o.value, ...(o.checked ? { checked: true } : {}), ...(o.disabled ? { disabled: true } : {}) })));
  // A lone checkbox is a yes/no the user can untick, so it is drawn as one.
  add({ ...base, multi: field.multi, options, ...(field.other ? {} : { noOther: true }) },
   a => sdk.choiceValue(field, new Set(options.flatMap((o, i) => a.selectedOptions.includes(o.label) ? [i] : [])), a.customInput));
 }
 for (const card of form.cards) {
  const options = labelled([{ label: card.yes }, { label: card.no }]);
  add({ question: sdk.cardQuestion(card) || card.name, context: sdk.cardContext(card) || undefined, options, noOther: true, name: card.name },
   a => a.selectedOptions.length ? a.selectedOptions[0] === options[0].label : undefined);
 }
 const names = [...form.fields.filter(f => f.name).map(f => f.name), ...form.cards.map(c => c.name)];
 // Text no field carries: a form of cards only, or one that asks nothing and is only to be read and submitted.
 const around = form.fields.some(f => f.name) ? '' : sdk.formContext(form).join('\n\n');
 if (!questions.length) add({ question: around || 'Continue?', options: [{ label: 'Continue', checked: true }], noOther: true }, () => undefined);
 else if (around) questions[0].context = [around, questions[0].context].filter(Boolean).join('\n\n');
 return {
  questions, defaults: sdk.defaultFormData(form),
  data(results) {
   // No prototype, as OMP builds it: a control may be named anything.
   const out = Object.create(null), byId = new Map(results.map(r => [r.id, r]));
   for (const [name, value] of form.hidden) out[name] = value;
   questions.forEach((q, i) => {
    const answer = byId.get(q.id), value = answer && readers.get(q.id)({ ...answer, selectedOptions: answer.selectedOptions ?? [] });
    if (names[i] && value !== undefined) out[names[i]] = value;
   });
   return out;
  },
 };
}

// Antigravity's questions: tool calls, MCP elicitations and options written in a reply, as the dashboard's question cards, and the answers back.


const txt = v => typeof v === 'string' ? v.trim() : '';
export const RECOMMENDED = /^\s*\(recommended\)|\(recommended\)\s*$/i;

// agy's ask_question input ({questions:[{question, options:[label], is_multi_select}]}) in AskUserQuestion's shape
// ({questions:[{question, header, options:[{label, description}], multiSelect}]}), so its tool card reads as Claude's does.
export function agyAskInput(raw) {
 const list = Array.isArray(raw?.questions) ? raw.questions.slice(0, 20) : [];
 return {
  questions: list.map(q => ({
   question: txt(q?.question) || txt(q?.header) || 'Question',
   ...(txt(q?.header) ? { header: txt(q.header) } : {}),
   options: (Array.isArray(q?.options) ? q.options : []).slice(0, 50)
    .map(o => typeof o === 'string' ? { label: o } : { label: txt(o?.label) || txt(o?.title), ...(txt(o?.description) ? { description: txt(o.description) } : {}) })
    .filter(o => o.label),
   multiSelect: q?.is_multi_select === true || q?.multiSelect === true || q?.multi_select === true,
  })),
 };
}

// What a question call asks, for its tool line: the questions' headers, else the questions.
export function agyAskIntent(input) {
 const text = (Array.isArray(input?.questions) ? input.questions : []).map(q => txt(q?.header) || txt(q?.question)).filter(Boolean).join(' · ');
 return text.length > 300 ? text.slice(0, 300) + '…' : text;
}

// Card labels are unique within a question (the answer names them back); a repeated one gets " (2)", " (3)"...
export function uniqueLabels(choices) {
 const seen = new Map();
 for (const c of choices) {
  const n = (seen.get(c.label) || 0) + 1;
  seen.set(c.label, n);
  if (n > 1) c.label = `${c.label} (${n})`;
 }
 return choices;
}

// An ACP form elicitation (elicitation/create, how `agy acp` puts its ask_question tool to a client that offers forms) as
// the panel's ask card. Each top-level property is one question: a string enum / oneOf / anyOf of {const, title} is a
// single choice, an array of those a multi-select, a boolean Yes / No, a plain string or number free text. A "<key>_other"
// property beside one is that question's write-in. Returns {questions, fields} or {error} for a payload no card can show.
export function agyElicitQuestions(params) {
 const mode = params?.mode ?? 'form';
 if (mode !== 'form') return { error: `OMP Control Room answers form elicitations only, not ${String(mode).slice(0, 40)}.` };
 const schema = params?.requestedSchema;
 const props = schema && typeof schema === 'object' && schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties) ? schema.properties : null;
 const keys = props ? Object.keys(props) : [];
 if (!keys.length) return { error: 'The question arrived without anything to answer (requestedSchema has no properties).' };
 const otherOf = new Map(), others = new Set();
 for (const k of keys) {
  const m = /^(.+?)[_-]?other$/i.exec(k);
  if (m && m[1] !== k && props[m[1]] && !others.has(m[1])) { otherOf.set(m[1], k); others.add(k); }
 }
 const main = keys.filter(k => !others.has(k));
 if (main.length > 30) return { error: `Too many questions at once (${main.length}); ask at most 30.` };
 const titled = list => list.filter(o => o && typeof o === 'object' && 'const' in o)
  .map(o => ({ value: o.const, label: txt(o.title) || String(o.const), ...(txt(o.description) ? { description: txt(o.description) } : {}) }));
 const listed = (values, names) => values.map((v, i) => ({ value: v, label: typeof names?.[i] === 'string' && names[i] ? names[i] : String(v) }));
 const fields = [], questions = [];
 for (const key of main) {
  const p = props[key];
  if (!p || typeof p !== 'object') return { error: `Question "${key}" has no schema.` };
  const type = Array.isArray(p.type) ? p.type.find(t => t !== 'null') : p.type;
  let multi = false, choices = [];
  if (type === 'array') {
   multi = true;
   const it = p.items && typeof p.items === 'object' ? p.items : {};
   choices = Array.isArray(it.anyOf) ? titled(it.anyOf) : Array.isArray(it.oneOf) ? titled(it.oneOf) : Array.isArray(it.enum) ? listed(it.enum, it.enumNames) : [];
  } else if (Array.isArray(p.oneOf)) choices = titled(p.oneOf);
  else if (Array.isArray(p.anyOf)) choices = titled(p.anyOf);
  else if (Array.isArray(p.enum)) choices = listed(p.enum, p.enumNames);
  else if (type === 'boolean') choices = [{ value: true, label: 'Yes' }, { value: false, label: 'No' }];
  else if (type !== undefined && !['string', 'number', 'integer'].includes(type)) return { error: `Question "${key}" has an unsupported answer type (${String(type).slice(0, 40)}).` };
  choices = uniqueLabels(choices.filter(c => c.label).slice(0, 50));
  const title = txt(p.title), description = txt(p.description);
  const question = description || title || (main.length === 1 ? txt(params?.message) : '') || key;
  const header = description && title && title !== description && title.length <= 60 ? title : '';
  const def = Array.isArray(p.default) ? p.default[0] : p.default;
  let recommended = def === undefined ? -1 : choices.findIndex(c => c.value === def);
  if (recommended < 0) recommended = choices.findIndex(c => RECOMMENDED.test(c.label));
  fields.push({ id: key, key, other: otherOf.get(key) || '', multi, numeric: type === 'number' || type === 'integer', choices });
  questions.push({
   id: key,
   question,
   ...(header ? { header } : {}),
   multi,
   options: choices.map(c => ({ label: c.label, ...(c.description ? { description: c.description } : {}) })),
   ...(recommended >= 0 ? { recommended } : {}),
  });
 }
 return { questions, fields };
}

// The card's answers ({id, selectedOptions, customInput}) as the elicitation's content: each picked label back to its
// exact const, a typed answer into the question's "_other" field when it has one, else into the question itself.
export function agyElicitContent(fields, answers) {
 const content = {};
 for (const f of fields) {
  const a = (Array.isArray(answers) ? answers : []).find(x => x?.id === f.id) || {};
  const picked = (Array.isArray(a.selectedOptions) ? a.selectedOptions : []).map(l => f.choices.find(c => c.label === l)).filter(Boolean).map(c => c.value);
  const custom = txt(a.customInput);
  const typed = f.numeric && custom && Number.isFinite(Number(custom)) ? Number(custom) : custom;
  if (f.multi) {
   const values = custom && !f.other ? [...picked, typed] : picked;
   if (values.length || !custom) content[f.key] = values;
  } else if (picked.length) content[f.key] = picked[0];
  else if (custom && !f.other) content[f.key] = typed;
  if (custom && f.other) content[f.other] = custom;
 }
 return content;
}

// What the user answered, one "question → answer" line each: the result shown on the question's tool card.
export function agyAnswerSummary(questions, answers) {
 return (Array.isArray(questions) ? questions : []).map(q => {
  const a = (Array.isArray(answers) ? answers : []).find(x => x?.id === q.id) || {};
  const parts = [...(Array.isArray(a.selectedOptions) ? a.selectedOptions : []), txt(a.customInput)].filter(Boolean);
  return `${q.question}\n→ ${parts.join(', ') || '(no answer)'}`;
 }).join('\n\n');
}

// agy asks in its reply text when the client takes no form (its "asking in chat instead" path), or a model writes its
// questions out itself: each question line followed by "- [1] option", "- [2] option"... When the reply ends on such a
// list, those questions become a card. Nothing else is read as one: options must be numbered 1, 2, 3... in order.
const OPTION_LINE = /^\s*(?:[-*•]\s+)?\[(\d{1,2})\]\s+(.+?)\s*$/;
const strip = s => s.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d{1,2}[.)]\s+)/, '').replace(/^\*\*(.+)\*\*$/, '$1').replace(/^__(.+)__$/, '$1').trim();
export function agyChatQuestions(text) {
 const lines = String(text || '').split(/\r?\n/);
 while (lines.length && !lines.at(-1).trim()) lines.pop();
 if (!lines.length || !OPTION_LINE.test(lines.at(-1))) return [];
 const groups = [];
 let cur = null, prose = '';
 for (const line of lines) {
  const m = OPTION_LINE.exec(line);
  if (m) {
   const n = Number(m[1]);
   if (!cur) {
    if (n !== 1 || !prose) return [];
    cur = { question: prose, options: [] };
    groups.push(cur);
   }
   if (n !== cur.options.length + 1) return [];
   cur.options.push(m[2]);
   continue;
  }
  if (!line.trim()) continue;
  cur = null;
  prose = strip(line);
 }
 if (!groups.length || groups.some(g => g.options.length < 2) || groups.length > 20) return [];
 return groups.map((g, i) => {
  const options = uniqueLabels(g.options.slice(0, 50).map(label => ({ label })));
  const rec = options.findIndex(o => RECOMMENDED.test(o.label));
  return {
   id: 'q' + (i + 1),
   question: g.question.slice(0, 2000),
   multi: /\b(select|choose|pick) (all|any|one or more|multiple)\b|\ball that apply\b|\bmulti(ple)?[- ]select\b/i.test(g.question),
   options,
   ...(rec >= 0 ? { recommended: rec } : {}),
  };
 });
}

// The card's answers to questions agy asked in its reply, sent back as the user's next message: each question with the
// option numbers and labels picked (as agy's own chat prompt asks for), or the typed answer.
export function agyChatAnswer(questions, answers) {
 return questions.map((q, i) => {
  const a = (Array.isArray(answers) ? answers : []).find(x => x?.id === q.id) || {};
  const picked = (Array.isArray(a.selectedOptions) ? a.selectedOptions : []).map(l => {
   const n = q.options.findIndex(o => o.label === l);
   return n >= 0 ? `[${n + 1}] ${l}` : l;
  });
  const parts = [...picked, txt(a.customInput)].filter(Boolean);
  return `${i + 1}. ${q.question}\n   → ${parts.join('; ')}`;
 }).join('\n\n');
}

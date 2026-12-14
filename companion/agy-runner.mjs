// Antigravity CLI sessions: one `agy acp` process per session, spoken to in ACP JSON-RPC (one NDJSON message per line
// on stdin and stdout). Mirrors claude-runner.mjs in shape (alive, ready, pid, prompt, steer, followUp, removeQueued, abort,
// kill, setModel, setThinkingLevel, setPermissionMode, setTodos, answer, state) and translates ACP session/update events into
// the frames runner.mjs event() already renders: agent_start, message_update deltas, message_end, tool_execution_start/end,
// prompt_result, extension_ui_request. Engine-specific frames start with "agy_".
//
// Steering: `agy acp` takes a session/prompt sent while a turn runs into that turn (the model reads it after its current
// step), answering the earlier prompt `end_turn` as it takes the new one over; the latest prompt's answer ends the turn.
// agy sends no event when the model reads a steer and has no way to take one back, so a steer is the panel's to edit or
// cancel only while it waits here: behind a permission or question card (agy refuses a prompt then), behind the steer
// before it (one at a time, so they arrive in order), or while agy refuses it. Once agy answers the prompt before it, the
// steer is agy's: the chat shows it there (message_start). A stopped, failed or timed-out turn drops the steers agy did
// not take (agy_undelivered).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { findAgy, agyEnv } from './agy-cli.mjs';
import { maxTimeMs } from './launch.mjs';
import { splitPdfRefs } from './pdfs.mjs';
import { error } from './util.mjs';
import { agyTool, agyToolName, agyEditDetails, agyCleanText, agyPermissionTitle, agyTodoList, agyTodoPhases } from './agy-tools.mjs';

export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const AGY_EFFORT_MAP = { off: 'low', minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
const MAX_LINE = 16 * 1024 * 1024;
const STARTUP_TIMEOUT_MS = 60_000;
const ABORT_GRACE_MS = 2500;
const ABORT_KILL_MS = 4000;
// A steer agy has not refused by then has joined the turn (agy answers a prompt it cannot add at once), so the next one
// may follow it.
const STEER_ACCEPT_MS = 1500;
// agy's refusal of a prompt sent while the turn waits on a permission or question answer (JSON-RPC -32603).
const AGY_STEER_BUSY = /waiting for a permission|question answer|can.t add this prompt/i;
const STEER_RETRY_MS = [250, 1000, 3000];
const agyItem = input => ({ id: input?.id || randomUUID(), message: input?.message ?? '', images: Array.isArray(input?.images) ? input.images : [] });

function killProcessTree(proc) {
 if (!proc) return;
 try { proc.stdin?.end(); } catch {}
 if (process.platform === 'win32' && proc.pid) {
  try {
   const tk = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
   tk.on('error', () => { try { proc.kill('SIGKILL'); } catch {} });
   tk.unref?.();
   return;
  } catch {}
 }
 try { proc.kill('SIGKILL'); } catch {}
}

export const AGY_COMMANDS = [
 { name: 'compact', description: 'Summarize the conversation so far to free context' },
 { name: 'clear', description: 'Start a fresh Antigravity CLI session in this panel entry' },
 { name: 'usage', description: 'Show Antigravity quota usage' },
 { name: 'plan', description: 'Switch to plan mode' },
 { name: 'review', description: 'Review the pending changes' },
];

export const AGY_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
const AGY_APPROVAL_TO_MODE = { 'always-ask': 'default', write: 'acceptEdits', yolo: 'bypassPermissions' };

export function agyPermissionMode(launch, first, mode) {
 if (AGY_PERMISSION_MODES.includes(mode)) return mode;
 if (launch?.planYolo && first) return 'plan';
 return AGY_APPROVAL_TO_MODE[launch?.approvalMode] || 'default';
}

const txt = v => typeof v === 'string' ? v.trim() : '';
const RECOMMENDED = /^\s*\(recommended\)|\(recommended\)\s*$/i;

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
function uniqueLabels(choices) {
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

// A todo list the companion saved for this session (s.todos), as the panel's phases: lists an older companion saved
// from agy's plan ({id, title} tasks) read as {content}; null when it holds no task.
export function agySavedTodos(v) {
 if (!Array.isArray(v)) return null;
 const phases = v.filter(p => p && Array.isArray(p.tasks)).map(p => ({
  name: typeof p.name === 'string' && p.name.trim() ? p.name : 'Todos',
  tasks: p.tasks.map(t => typeof t?.content === 'string' && t.content.trim() ? t : agyTodoList([t])?.[0]).filter(Boolean),
 })).filter(p => p.tasks.length);
 return phases.length ? phases : null;
}

// A todo list edited in the panel, told to agy with the next message (_startTurn) as Claude Code hears of one.
export function agyTodoReminder(phases) {
 const mark = { completed: '[x]', in_progress: '[/]' };
 const note = { blocked: ' (blocked)', abandoned: ' (dropped)' };
 const items = [];
 for (const ph of Array.isArray(phases) ? phases : []) {
  for (const t of Array.isArray(ph?.tasks) ? ph.tasks : []) {
   const text = String(t?.content || t?.title || '').trim();
   if (text) items.push(`- ${mark[t.status] || '[ ]'} ${text}${note[t.status] || ''}`);
  }
 }
 return items.length
  ? `<system-reminder>\nThe user updated the todo list in the panel. Keep it as your plan from now on (update_steps):\n${items.join('\n')}\n</system-reminder>\n\n`
  : '<system-reminder>\nThe user cleared the todo list in the panel.\n</system-reminder>\n\n';
}

export function agyError(text) {
 const msg = String(text || '').trim();
 if (!msg) return 'Antigravity CLI failed.';
 if (/RESOURCE_EXHAUSTED|429/i.test(msg)) return 'Antigravity CLI quota or rate limit reached (429 RESOURCE_EXHAUSTED).';
 if (/UNAUTHENTICATED|401|login|sign.?in/i.test(msg)) return 'Antigravity CLI is not signed in. Run `agy` in a terminal to sign in.';
 return msg.length > 500 ? msg.slice(0, 500) + '…' : msg;
}

// `agy acp` ended without an error of its own on stderr. The companion's own stops (Stop, pause, archive, a restart for
// a launch flag) never reach this: they end the turn as aborted or restart between turns. So the process crashed, or
// something outside the companion ended it (Task Manager, an antivirus, another tool's process-tree kill, the OS).
export function agyExitMessage(code, signal, { midTurn = false, undelivered = 0 } = {}) {
 const how = signal ? `was ended by ${signal}` : `exited with code ${code ?? 0}`;
 let msg = `Antigravity CLI stopped unexpectedly: its process ${how} without reporting an error, so it crashed or something outside the companion closed it.`;
 msg += midTurn
  ? ' The conversation so far is saved; press Retry last message to continue it.'
  : ' The conversation is saved; your next message starts it again.';
 if (undelivered > 0) msg += ` ${undelivered === 1 ? 'The message you sent during the turn was' : `The ${undelivered} messages you sent during the turn were`} not delivered; resend ${undelivered === 1 ? 'it' : 'them'}.`;
 return msg;
}

class AgySession {
 constructor({ cwd, s, first, onEvent, onExit, bin, abortGraceMs, abortKillMs, lastTodos }) {
  this.cwd = cwd;
  this.s = s;
  this.first = first;
  this.onEvent = onEvent;
  this.onExit = onExit;
  this._bin = bin || null;
  this._abortGraceMs = abortGraceMs ?? ABORT_GRACE_MS;
  this._abortKillMs = abortKillMs ?? ABORT_KILL_MS;
  this.proc = null;
  this.stopping = false;
  this._killing = false;
  this._alive = true;
  this._readyFlag = false;
  this._nextId = 1;
  this._pendingRpc = new Map();
  this._pendingUi = new Map();
  this._abortWaiters = [];
  this._exitWaiters = [];
  this._buf = '';
  this._sessionId = s.agySessionId || '';
  this._model = s.agyModel || s.model || 'gemini-4-carbon';
  this._effort = AGY_EFFORT_MAP[s.thinkingChoice || s.thinking] || 'medium';
  this._permMode = agyPermissionMode(s.launch, first, s.agyPermission || s.claudePermission);
  this._commands = AGY_COMMANDS;
  this._contextTokens = s.contextTokens || 0;
  this._contextWindow = s.contextWindow || 1048576;
  // The session's running cost agy reports (ACP usage_update `cost`, cumulative for its session, when it reports one), and
  // the total the last turn was charged up to: kept on the session (s.agyCost) so a reopened session that carries on from
  // its total is charged only what is new.
  this._costReported = null;
  this._costCharged = s.agyCost && typeof s.agyCost.sessionId === 'string' && Number.isFinite(s.agyCost.amount) ? s.agyCost : null;
  this._activeTurn = null;
  this._queue = [];
  // The steers being handled, one after another (steer).
  this._steering = Promise.resolve();
  // The todo list the panel shows (state().todoPhases), from agy's plan updates and the panel's edits; kept from the
  // saved session, so a companion restart or respawn does not lose it. A panel edit agy has not heard of yet waits in
  // _todoReminder (saved on the session) for the next message.
  this._todos = agySavedTodos(s.todos);
  this._replayTodos = null;
  this._lastTodos = typeof lastTodos === 'function' ? lastTodos : null;
  this._todoReminder = typeof s.agyTodoReminder === 'string' ? s.agyTodoReminder : '';
  this._toolCalls = new Map();
  // ask_question calls the user answered on their card: toolCallId → "question → answer" lines for the tool's result.
  this._askResults = new Map();
  // Tool calls whose permission the user refused: toolCallId → the error their card shows.
  this._denied = new Map();
  this._closed = false;
  this.ready = this._start();
  this.ready.catch(() => {});
 }

 get alive() { return this._alive && !this._closed; }
 get pid() { return this.proc?.pid ?? null; }

 async _start() {
  const bin = this._bin || findAgy();
  if (!bin) {
   this._alive = false;
   throw error('Antigravity CLI (`agy`) not found. Install it, then press Re-check in Settings.');
  }
  const args = ['acp'];
  if (this._permMode === 'bypassPermissions') args.push('--dangerously-skip-permissions');
  for (const d of this.s.launch?.addDirs || []) args.push('--add-dir', d);

  const proc = spawn(bin.command, [...(bin.prefix || []), ...args], {
   cwd: this.cwd,
   stdio: ['pipe', 'pipe', 'pipe'],
   windowsHide: true,
   env: agyEnv(),
  });
  this.proc = proc;
  this._procYolo = this._permMode === 'bypassPermissions';
  this._buf = '';
  this._alive = true;

  let stderrTail = '';
  proc.stderr?.setEncoding('utf8');
  proc.stderr?.on('data', chunk => {
   if (this.proc === proc) stderrTail = (stderrTail + chunk).slice(-4000);
  });

  proc.stdout?.setEncoding('utf8');
  proc.stdout?.on('data', chunk => {
   if (this.proc !== proc) return;
   this._buf += chunk;
   if (this._buf.length > MAX_LINE) {
    this._buf = '';
    return;
   }
   let nl;
   while ((nl = this._buf.indexOf('\n')) !== -1) {
    const line = this._buf.slice(0, nl).trim();
    this._buf = this._buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    this._onRpc(msg);
   }
  });

  proc.stdin?.on('error', () => {});

  const handleExit = (code, signal, err) => {
   if (proc.__done) return;
   proc.__done = true;
   proc.stdout?.removeAllListeners('data');
   proc.stderr?.removeAllListeners('data');
   if (this.proc === proc) this.proc = null;
   // Replaced between turns (_respawn): the session goes on in the next process; only this one's requests end. A kill()
   // that landed meanwhile still closes the session below.
   if (proc.__replaced && !this.stopping) {
    for (const { reject, timer } of this._pendingRpc.values()) {
     clearTimeout(timer);
     reject(new Error('Antigravity CLI is restarting.'));
    }
    this._pendingRpc.clear();
    return;
   }
   this._alive = false;
   this._readyFlag = false;
   const turn = this._activeTurn;
   const midTurn = !!turn && !turn.settled && !turn.aborting;
   const undelivered = midTurn ? this._queue.length : 0;
   const errMsg = this._startError || err?.message
    || (stderrTail.trim() ? agyError(stderrTail) + (midTurn ? ' The conversation so far is saved; press Retry last message to continue it.' : '') : agyExitMessage(code, signal, { midTurn, undelivered }));
   for (const { reject, timer } of this._pendingRpc.values()) {
    clearTimeout(timer);
    reject(new Error(errMsg));
   }
   this._pendingRpc.clear();
   const hadUi = this._pendingUi.size > 0;
   this._closePendingUi(false, true);
   this._queue.length = 0;
   const stopping = this.stopping || this._killing || !!turn?.aborting || (!turn && !hadUi && code === 0 && !err);
   if (turn && !turn.settled) {
    if (turn.aborting) {
     if (turn.timedOut) this._finishTurn('error', `Stopped: this turn ran past the ${this.s.launch?.maxTime || ''} time limit in the launch options.`);
     else this._finishTurn('aborted');
    } else {
     this._finishTurn('error', errMsg);
    }
   }
   for (const w of this._abortWaiters.splice(0)) w();
   for (const w of this._exitWaiters.splice(0)) w();
   if (!this._closed) {
    this._closed = true;
    try { this.onExit?.(new Error(errMsg), stopping); } catch {}
   }
  };

  proc.once('exit', (code, signal) => handleExit(code, signal));
  proc.once('error', err => handleExit(1, null, err));

  await this._rpc('initialize', {
   protocolVersion: 1,
   // Form elicitation: agy puts its ask_question tool to the client as elicitation/create (else it asks in its reply).
   clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
   clientInfo: { name: 'omp-control-room', version: '1.1.0' },
  }, STARTUP_TIMEOUT_MS);

  const sysPrompt = [this.s.launch?.systemPrompt, this.s.launch?.appendSystemPrompt].filter(Boolean).join('\n\n');
  const meta = sysPrompt ? { antigravity: { systemPrompt: { append: sysPrompt } } } : undefined;
  let sessionRes, resumed = false;
  if (this._sessionId) {
   try {
    sessionRes = await this._rpc('session/load', {
     sessionId: this._sessionId,
     cwd: this.cwd,
     mcpServers: [],
     ...(meta ? { _meta: meta } : {}),
    }, STARTUP_TIMEOUT_MS);
    resumed = true;
   } catch {
    this._sessionId = '';
   }
  }
  if (!this._sessionId) {
   sessionRes = await this._rpc('session/new', {
    cwd: this.cwd,
    mcpServers: [],
    ...(meta ? { _meta: meta } : {}),
   }, STARTUP_TIMEOUT_MS);
   this._sessionId = sessionRes?.sessionId || randomUUID();
  }

  await this._applyConfig();
  // A resumed conversation that never had its plan here (opened before its plan was kept, or by a companion that dropped
  // it): the plan agy replayed while loading it, else the last one its saved conversation holds. A list the panel took
  // from agy and the user then cleared (agyTodosSeen) stays cleared.
  if (!this._todos && !this.s.agyTodosSeen) {
   const phases = this._replayTodos || (resumed && this._lastTodos ? await Promise.resolve().then(() => this._lastTodos(this._sessionId)).catch(() => null) : null);
   if (phases && !this._todos) this._setPlan(phases);
  }
  this._replayTodos = null;
  this._readyFlag = true;
  this.onEvent({
   type: 'agy_session',
   sessionId: this._sessionId,
   model: this._model,
   thinking: this._effort,
   permissionMode: this._permMode,
   commands: this._commands,
  });
 }

 async _applyConfig() {
  if (!this._sessionId) return;
  if (this._model) {
   await this._rpc('session/set_config_option', {
    sessionId: this._sessionId,
    configId: 'model',
    value: this._model,
   }).catch(() => {});
  }
  if (this._effort) {
   await this._rpc('session/set_config_option', {
    sessionId: this._sessionId,
    configId: 'thought_level',
    value: this._effort,
   }).catch(() => {});
  }
  if (this._permMode === 'plan') {
   await this._rpc('session/set_mode', {
    sessionId: this._sessionId,
    modeId: 'plan',
   }).catch(() => {});
  }
 }

 _write(obj) {
  if (!this.proc?.stdin?.writable) return;
  try { this.proc.stdin.write(JSON.stringify(obj) + '\n'); } catch {}
 }

 _rpc(method, params, timeoutMs = 0) {
  if (!this.alive) return Promise.reject(new Error('Antigravity CLI is not running.'));
  const id = this._nextId++;
  return new Promise((resolve, reject) => {
   const timer = timeoutMs > 0 ? setTimeout(() => {
    this._pendingRpc.delete(id);
    reject(new Error(`Antigravity CLI timed out waiting for ${method}.`));
   }, timeoutMs) : null;
   this._pendingRpc.set(id, { resolve, reject, timer });
   this._write({ jsonrpc: '2.0', id, method, params });
  });
 }

 _notify(method, params) {
  this._write({ jsonrpc: '2.0', method, params });
 }

 _onRpc(msg) {
  if (msg.id !== undefined && !msg.method) {
   const p = this._pendingRpc.get(msg.id);
   if (!p) return;
   this._pendingRpc.delete(msg.id);
   clearTimeout(p.timer);
   // An answer of agy's own (it is still running): the code tells it from a transport failure or the process ending.
   if (msg.error) p.reject(Object.assign(new Error(msg.error.message || JSON.stringify(msg.error)), { rpcCode: msg.error.code ?? 0 }));
   else p.resolve(msg.result);
   return;
  }

  if (msg.method === 'session/update') {
   this._onUpdate(msg.params);
   return;
  }

  if (msg.method === 'session/request_permission' && msg.id !== undefined) {
   this._onPermissionRequest(msg.id, msg.params);
   return;
  }

  if (msg.method === 'elicitation/create' && msg.id !== undefined) {
   this._onElicitation(msg.id, msg.params);
   return;
  }

  // agy withdrawing a request it sent (its turn was cancelled): the card for it goes, unanswered.
  if (msg.method === '$/cancel_request') {
   const rid = msg.params?.requestId ?? msg.params?.id;
   for (const [uiId, p] of [...this._pendingUi.entries()]) {
    if (p.rpcId !== undefined && p.rpcId === rid) {
     this._pendingUi.delete(uiId);
     this.onEvent({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
    }
   }
   this._flushSteers();
   return;
  }

  if (msg.id !== undefined && msg.method) {
   this._write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unsupported method: ${msg.method}` } });
  }
 }

 _onUpdate(params) {
  const u = params?.update;
  if (!u || typeof u !== 'object') return;
  const turn = this._activeTurn;

  switch (u.sessionUpdate) {
   case 'agent_message_chunk': {
    const delta = u.content?.type === 'text' ? String(u.content.text || '') : '';
    if (!delta || !turn) return;
    turn.text += delta;
    this.onEvent({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } });
    return;
   }
   case 'agent_thought_chunk': {
    const delta = u.content?.type === 'text' ? String(u.content.text || '') : '';
    if (!delta || !turn) return;
    turn.thinking += delta;
    this.onEvent({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } });
    return;
   }
   case 'tool_call': {
    this._toolStart(String(u.toolCallId || randomUUID()), u, turn);
    return;
   }
   case 'tool_call_update': {
    const id = String(u.toolCallId || '');
    const tc = this._toolCalls.get(id);
    if (!tc && id) this._toolStart(id, u, turn);
    else if (tc) this._toolRefresh(tc, u, turn);
    if (u.status === 'completed' || u.status === 'failed') this._toolEnd(id, u);
    return;
   }
   case 'plan': {
    this._plan(agyTodoPhases(u.entries));
    return;
   }
   case 'available_commands_update': {
    if (Array.isArray(u.availableCommands)) {
     this._commands = u.availableCommands.map(c => ({ name: String(c.name || ''), description: String(c.description || '') })).filter(c => c.name);
     this.onEvent({ type: 'agy_commands', commands: this._commands });
    }
    return;
   }
   case 'usage_update': {
    if (Number.isFinite(u.used)) this._contextTokens = u.used;
    if (Number.isFinite(u.size) && u.size > 0) this._contextWindow = u.size;
    // Only a dollar cost: no rate converts another currency here.
    if (u.cost && Number.isFinite(u.cost.amount) && u.cost.amount >= 0 && (!u.cost.currency || String(u.cost.currency).toUpperCase() === 'USD')) this._costReported = { sessionId: this._sessionId, amount: u.cost.amount };
    return;
   }
   case 'session_info_update': {
    if (typeof u.title === 'string' && u.title.trim()) {
     this.onEvent({ type: 'agy_title', title: u.title.trim() });
    }
    return;
   }
  }
 }

 // A tool call's card, named and worded as the panel's own tools (agy-tools.mjs). ask_question's input reads as
 // AskUserQuestion's (what it asked, answered once the user replies); agy's think tool is thinking, not a card.
 _toolStart(id, u, turn) {
  const call = { title: u.title, kind: u.kind, rawInput: u.rawInput, locations: u.locations };
  const t = agyTool(call);
  const tc = { id, call, tool: t, name: t.name, args: {}, intent: '', started: true };
  this._toolCalls.set(id, tc);
  if (t.name === 'think') { this._toolThought(tc, turn); return; }
  this._toolCard(tc, turn);
 }

 // Emits (or re-emits, same id, same card) the card for a call's current input.
 _toolCard(tc, turn) {
  const t = tc.tool;
  tc.name = t.name;
  tc.args = t.name === 'ask' ? agyAskInput(tc.call.rawInput && typeof tc.call.rawInput === 'object' ? tc.call.rawInput : {}) : t.args;
  tc.intent = t.name === 'ask' ? agyAskIntent(tc.args) : t.intent;
  if (t.name === 'ask' && turn && tc.args.questions.length) turn.askInput = tc.args;
  const entry = { type: 'toolCall', id: tc.id, name: tc.name, arguments: tc.args, ...(tc.intent ? { intent: tc.intent } : {}) };
  if (turn) {
   const i = turn.toolCalls.findIndex(x => x.id === tc.id);
   if (i >= 0) turn.toolCalls[i] = entry; else turn.toolCalls.push(entry);
  }
  this.onEvent({ type: 'tool_execution_start', toolCallId: tc.id, toolName: tc.name, args: tc.args, ...(tc.intent ? { intent: tc.intent } : {}) });
  // agy plans with a tool (update_steps): its list is the plan, as an ACP plan update is.
  if (t.name === 'todo') this._plan(agyTodoPhases(tc.args.todos));
 }

 // A plan agy sent (ACP plan update or todo tool call): the panel's list, unless it names no task. While a resumed
 // conversation loads, agy replays its old plans: the last one counts only when this session kept none (_start).
 _plan(phases) {
  if (!phases) return;
  if (!this._readyFlag) { this._replayTodos = phases; return; }
  if (JSON.stringify(phases) === JSON.stringify(this._todos)) return;
  this._setPlan(phases);
 }

 _setPlan(phases) {
  this._todos = phases;
  this.onEvent({ type: 'agy_todos', phases });
 }

 _toolThought(tc, turn) {
  const thought = String(tc.tool.thought || '').trim();
  if (!thought || tc.thought === thought || !turn) return;
  const delta = thought.startsWith(tc.thought || '\0') ? thought.slice(tc.thought.length) : (turn.thinking ? '\n\n' : '') + thought;
  tc.thought = thought;
  turn.thinking += delta;
  this.onEvent({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } });
 }

 // An update bringing the call's input (or a new title) after the call itself: the card shows it.
 _toolRefresh(tc, u, turn) {
  const hadInput = tc.call.rawInput && typeof tc.call.rawInput === 'object' && Object.keys(tc.call.rawInput).length;
  const newInput = u.rawInput && typeof u.rawInput === 'object' && Object.keys(u.rawInput).length && JSON.stringify(u.rawInput) !== JSON.stringify(tc.call.rawInput);
  const newTitle = typeof u.title === 'string' && u.title && u.title !== tc.call.title;
  if (!newInput && !newTitle && !(u.locations?.length && !tc.call.locations?.length)) return;
  tc.call = { title: u.title ?? tc.call.title, kind: u.kind ?? tc.call.kind, rawInput: newInput ? u.rawInput : tc.call.rawInput, locations: u.locations?.length ? u.locations : tc.call.locations };
  tc.tool = agyTool(tc.call);
  if (tc.tool.name === 'think' || tc.name === 'think') { if (tc.tool.name === 'think') this._toolThought(tc, turn); return; }
  if (newInput || !hadInput || newTitle) this._toolCard(tc, turn);
 }

 // A finished call: its output with clean paths, the diff of each file it changed, and failures (including a refused
 // permission) as errors with agy's own message.
 _toolEnd(id, u) {
  const tc = this._toolCalls.get(id) || { id, tool: agyTool(u), name: agyToolName(u) };
  this._toolCalls.delete(id);
  if (tc.name === 'think') return;
  const t = tc.tool;
  const content = [], diffs = [];
  const answered = this._askResults.get(id);
  this._askResults.delete(id);
  const denied = this._denied.get(id);
  this._denied.delete(id);
  if (answered) content.push({ type: 'text', text: answered });
  else if (Array.isArray(u.content)) {
   for (const item of u.content) {
    const c = item?.type === 'content' ? item.content : item;
    if (c?.type === 'text') content.push({ type: 'text', text: agyCleanText(c.text || '') });
    // ACP image content, when agy sends the bytes (runner.mjs cardImages stores them; without them it reads the file).
    else if (c?.type === 'image' && typeof c.data === 'string') content.push({ type: 'image', data: c.data, mimeType: String(c.mimeType || '') });
    else if (item?.type === 'diff') diffs.push(item);
   }
  }
  if (!content.length && u.rawOutput !== undefined && u.rawOutput !== null && u.rawOutput !== '') {
   const out = u.rawOutput;
   const text = typeof out === 'string' ? out : typeof out?.error === 'string' ? out.error : typeof out?.output === 'string' ? out.output : JSON.stringify(out, null, 2);
   content.push({ type: 'text', text: agyCleanText(text) });
  }
  const failed = u.status === 'failed' || !!denied;
  if (denied) content.unshift({ type: 'text', text: denied });
  const changes = ['edit', 'write', 'delete', 'move'].includes(t.name) || diffs.length;
  const details = changes && !failed ? agyEditDetails(t, diffs, { readAfter: true }) : undefined;
  if (!content.length) {
   const files = details?.perFileResults || [];
   const verb = { create: 'Created', write: 'Wrote', edit: 'Edited', delete: 'Deleted', rename: 'Moved to' };
   if (failed) content.push({ type: 'text', text: `${t.name} failed.` });
   else if (files.length) content.push({ type: 'text', text: files.map(f => `${verb[f.op] || 'Changed'} ${f.path}`).join('\n') });
  }
  this.onEvent({ type: 'tool_execution_end', toolCallId: id, toolName: tc.name, result: { content, ...(details ? { details } : {}) }, isError: failed });
 }

 // agy's ask_question as a form elicitation: the user's question card. Questions always reach the user: no permission
 // mode or auto-approve answers them. Dismissed is `decline`; Stop, kill and the rest are `cancel`. A payload no card can
 // show is refused with why, and agy then asks in its reply instead (which _finishTurn offers as a card).
 _onElicitation(rpcId, params) {
  const reply = result => this._write({ jsonrpc: '2.0', id: rpcId, result });
  const parsed = agyElicitQuestions(params);
  if (parsed.error) {
   this._write({ jsonrpc: '2.0', id: rpcId, error: { code: -32602, message: parsed.error } });
   return;
  }
  const turn = this._activeTurn;
  if (turn) turn.elicited = true;
  const asked = String(params?.toolCallId || params?._meta?.toolCallId || '')
   || [...this._toolCalls.values()].reverse().find(t => t.name === 'ask')?.id || '';
  const uiId = `agy-ask-${rpcId}-${randomUUID().slice(0, 8)}`;
  const done = () => this._pendingUi.delete(uiId);
  this._pendingUi.set(uiId, {
   rpcId,
   cancel: send => { done(); if (send) reply({ action: 'cancel' }); },
   answer: response => {
    done();
    if (response?.cancelled) { reply({ action: 'decline' }); return; }
    if (asked) this._askResults.set(asked, agyAnswerSummary(parsed.questions, response?.answers));
    reply({ action: 'accept', content: agyElicitContent(parsed.fields, response?.answers) });
   },
  });
  this.onEvent({ type: 'extension_ui_request', id: uiId, method: 'ask', questions: parsed.questions });
 }

 _onPermissionRequest(rpcId, params) {
  const tc = params?.toolCall || {};
  const options = Array.isArray(params?.options) ? params.options : [];
  const kind = String(tc.kind || 'other');
  // The request may carry only the call's id: the call's input as it arrived earlier names the file or command.
  const known = this._toolCalls.get(String(tc.toolCallId || ''))?.call;
  const tool = agyTool(known ? { title: tc.title ?? known.title, kind: tc.kind ?? known.kind, rawInput: tc.rawInput && Object.keys(tc.rawInput).length ? tc.rawInput : known.rawInput, locations: tc.locations?.length ? tc.locations : known.locations } : tc);
  const pickOption = (preferredKinds) => {
   for (const k of preferredKinds) {
    const found = options.find(o => o.kind === k);
    if (found) return found.optionId;
   }
   return options[0]?.optionId;
  };

  // Asking the user is no risk to approve: the question itself still comes to the user's card (_onElicitation).
  if (tool.name === 'ask') {
   const optionId = pickOption(['allow_once', 'allow_always']);
   this._write({ jsonrpc: '2.0', id: rpcId, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
   return;
  }

  if (this._permMode === 'bypassPermissions' || this.s.autoApprove) {
   const optionId = pickOption(['allow_always', 'allow_once']);
   this._write({ jsonrpc: '2.0', id: rpcId, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
   return;
  }

  if (this._permMode === 'acceptEdits' && (['read', 'edit', 'search', 'think', 'fetch'].includes(kind) || ['read', 'edit', 'write', 'grep', 'glob', 'find', 'think'].includes(tool.name))) {
   const optionId = pickOption(['allow_once', 'allow_always']);
   this._write({ jsonrpc: '2.0', id: rpcId, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
   return;
  }

  const uiId = `agy-perm-${rpcId}-${randomUUID().slice(0, 8)}`;
  const title = agyPermissionTitle(tool);
  const callId = String(tc.toolCallId || '');
  // A refused call's card says so (_toolEnd), whatever agy reports back for it.
  const refused = opt => {
   if (!callId || (opt && !/^reject/.test(String(opt.kind || '')))) return;
   this._denied.set(callId, `Permission denied: you did not allow this ${tool.name === 'bash' ? 'command' : tool.name}.`);
  };
  const labels = options.map(o => o.name || o.kind || o.optionId);
  const resolve = outcome => {
   this._pendingUi.delete(uiId);
   this._write({ jsonrpc: '2.0', id: rpcId, result: outcome });
  };
  this._pendingUi.set(uiId, {
   rpcId,
   cancel: send => { if (send) resolve({ outcome: { outcome: 'cancelled' } }); else this._pendingUi.delete(uiId); },
   answer: response => {
    if (response?.cancelled) { refused(null); resolve({ outcome: { outcome: 'cancelled' } }); return; }
    const idx = typeof response?.selectedIndex === 'number'
     ? response.selectedIndex
     : options.findIndex(o => (o.name || o.kind || o.optionId) === response?.value);
    const opt = options[idx >= 0 ? idx : 0];
    refused(opt || null);
    resolve(opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } });
   },
  });
  this.onEvent({
   type: 'extension_ui_request',
   id: uiId,
   method: 'select',
   title,
   options: labels.length ? labels : ['Allow once', 'Always allow', 'Deny'],
  });
 }

 // Withdraws open cards. reply: agy hears each request it is still waiting on was cancelled; stopped: a question agy
 // asked in its reply (chat card) ends its turn as aborted, else as completed.
 _closePendingUi(reply = true, stopped = reply) {
  for (const [uiId, pending] of [...this._pendingUi.entries()]) {
   this._pendingUi.delete(uiId);
   this.onEvent({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
   pending.cancel(reply, stopped);
  }
 }

 answer(uiId, response) {
  const pending = this._pendingUi.get(uiId);
  if (!pending) return false;
  pending.answer(response);
  // The card no longer holds the turn: the steers waiting behind it go to agy.
  this._flushSteers();
  return true;
 }

 // Cancel or edit a steer (session-command.mjs): one still waiting here (not sent to agy yet) is taken back. agy has no
 // way to withdraw a prompt it was sent, so a steer sent to it cannot be. text is the steer's message as sent, its PDFs'
 // "Attached PDF:" lines included.
 async removeQueued(text, queue) {
  const turn = this._activeTurn;
  if (queue !== 'steering' || !turn || turn.settled) return { removed: false };
  const i = turn.held.findIndex(x => String(x.message ?? '') === String(text ?? ''));
  if (i < 0) return { removed: false };
  turn.held.splice(i, 1);
  return { removed: true };
 }

 // Waits out a restart in progress, and applies one a permission switch left for the next turn (setPermissionMode).
 async _whenReady() {
  for (;;) {
   const ready = this.ready;
   await ready;
   if (ready !== this.ready) continue;
   if (this._flagStale && !this._activeTurn && this.alive) { this._respawn(); continue; }
   break;
  }
  if (!this.alive) throw error('Antigravity CLI is not running.');
 }

 async prompt(input) {
  await this._whenReady();
  // A new message answers in place of a question card agy's reply asked: that card goes.
  if (!this._activeTurn) this._closeChatQuestions();
  const item = agyItem(input);
  if (this._activeTurn) {
   this._queue.push(item);
   return { id: item.id, agentInvoked: true };
  }
  this._startTurn(item);
  return { id: item.id, agentInvoked: true };
 }

 // A steer goes into the running turn (see the top of this file); steers are handled one after another, in the order sent.
 steer(input) {
  const run = this._steering.then(() => this._steer(input));
  this._steering = run.catch(() => {});
  return run;
 }

 async _steer(input) {
  await this._whenReady();
  const item = agyItem(input);
  const turn = this._activeTurn;
  // The turn ended meanwhile: the steer starts the next one, and the chat shows it as read.
  if (!turn) {
   this._closeChatQuestions();
   this._startTurn(item);
   this._emitUser(item);
   return { id: item.id, agentInvoked: true };
  }
  // A turn being stopped takes no steer: it is dropped when the stop lands (_finishTurn).
  turn.held.push(item);
  this._flushSteers(turn);
  return { id: item.id };
 }

 followUp(input) {
  return this.prompt(input);
 }

 // Stop & send: abort the running turn and start this prompt once it settles.
 async interrupt(input) {
  if (!this._activeTurn) return this.prompt(input);
  this._activeTurn.replaceWith = agyItem(input);
  await this.abort({ wait: false });
  return { id: input?.id, agentInvoked: true };
 }

 _startTurn(item) {
  const maxMs = maxTimeMs(this.s.launch?.maxTime);
  const turn = {
   id: item.id || randomUUID(),
   text: '',
   thinking: '',
   toolCalls: [],
   settled: false,
   aborting: false,
   timedOut: false,
   replaceWith: null,
   stopTimers: [],
   timer: null,
   // The turn's session/prompt requests in the order sent: its first prompt, then the steers agy took or may take.
   prompts: [],
   // Steers not sent yet (the panel can still edit or cancel them), and the one sent that agy may still refuse.
   held: [],
   joining: null,
   joinTimer: null,
   retryTimer: null,
   refusals: 0,
   // The model the turn runs on: its cost is charged to it, whatever is picked meanwhile.
   model: this._model,
  };
  if (maxMs > 0) {
   turn.timer = setTimeout(() => {
    if (this._activeTurn === turn) {
     turn.timedOut = true;
     void this.abort({ wait: false });
    }
   }, maxMs);
  }
  this._activeTurn = turn;
  this.onEvent({ type: 'agent_start' });
  this._sendPrompt(turn, item, false);
 }

 // One session/prompt of the turn: its first message, or a steer. Only the answer to the latest one agy took ends the turn.
 _sendPrompt(turn, item, steer) {
  const prefix = this._todoReminder;
  this._todoReminder = '';
  delete this.s.agyTodoReminder;
  let body = String(item.message || '');
  const handoff = this.s.agyHandoff;
  if (typeof handoff === 'string' && handoff) {
   body = handoff + '\n\n---\n\n' + body;
   delete this.s.agyHandoff;
  }
  const text = prefix + body;
  const blocks = [];
  if (text) blocks.push({ type: 'text', text });
  for (const img of item.images || []) {
   if (img?.data && img?.mimeType) blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType });
  }
  if (!blocks.length) blocks.push({ type: 'text', text: '' });

  const prev = turn.prompts.at(-1);
  const entry = { item, steer, prefix, settled: false, outcome: '', error: '', usage: undefined, taken: !steer };
  turn.prompts.push(entry);
  if (steer) {
   turn.joining = entry;
   clearTimeout(turn.joinTimer);
   turn.joinTimer = setTimeout(() => {
    if (turn.joining !== entry) return;
    turn.joining = null;
    this._flushSteers(turn);
   }, STEER_ACCEPT_MS);
   turn.joinTimer.unref?.();
  }

  void this._rpc('session/prompt', { sessionId: this._sessionId, prompt: blocks }).then(
   res => {
    if (this._activeTurn !== turn || entry.settled) return;
    entry.settled = true;
    entry.usage = res?.usage;
    entry.outcome = turn.aborting || res?.stopReason === 'cancelled' ? 'aborted' : 'completed';
    this._promptSettled(turn);
   },
   err => {
    if (this._activeTurn !== turn || entry.settled) return;
    // agy refused the steer (it is still running): it never joined the turn, which goes on without it.
    if (steer && !turn.aborting && err?.rpcCode !== undefined) {
     turn.prompts.splice(turn.prompts.indexOf(entry), 1);
     this._giveBack(prefix);
     if (turn.joining === entry) { turn.joining = null; clearTimeout(turn.joinTimer); }
     // Refused while the turn waits on a permission or question answer: it waits here (editable) and is sent again. With
     // no prompt of the turn still running at agy there is nothing to wait for: it was not delivered.
     if (AGY_STEER_BUSY.test(err.message) && turn.prompts.some(e => !e.settled)) { turn.held.unshift(item); this._retrySteers(turn); }
     else this._undelivered(item, `Antigravity CLI did not take this steer: ${agyError(err.message)}`);
     this._promptSettled(turn);
     return;
    }
    entry.settled = true;
    if (turn.aborting) entry.outcome = 'aborted';
    else {
     // The prompt never ran: the panel's todo edit it carried goes with the next one.
     this._giveBack(prefix);
     entry.outcome = 'error';
     entry.error = agyError(err?.message || err);
    }
    this._promptSettled(turn);
   },
  );
  // Nothing of the turn is running at agy (its last prompt was answered): agy starts this steer at once.
  if (steer && prev?.settled && prev.outcome === 'completed') this._taken(turn, entry);
  return entry;
 }

 // The todo reminder a message carried, back for the next one when that message never reached the model and no newer
 // reminder is waiting.
 _giveBack(prefix) {
  if (prefix && !this._todoReminder) this._todoReminder = this.s.agyTodoReminder = prefix;
 }

 // A prompt of the turn was answered. agy answers a prompt `end_turn` when it takes the next one (a steer) over, so that
 // steer is agy's now; the turn ends with the answer to its last prompt once every one is answered. Steers still waiting
 // here then start a prompt of their own in the same run.
 _promptSettled(turn) {
  if (this._activeTurn !== turn || turn.settled) return;
  const ps = turn.prompts;
  for (let i = 1; i < ps.length; i++) {
   if (!ps[i].taken && ps[i - 1].settled && ps[i - 1].outcome === 'completed') this._taken(turn, ps[i]);
  }
  if (ps.some(e => !e.settled)) return;
  const last = ps.at(-1);
  if (last.outcome === 'completed' && turn.held.length && !turn.aborting && this.alive) {
   // agy answered every prompt of the turn: the steer waiting here goes on with the run as a prompt of its own.
   this._sendPrompt(turn, turn.held.shift(), true);
   return;
  }
  if (last.outcome === 'completed' && !last.taken) this._taken(turn, last);
  if (last.outcome === 'aborted' && turn.timedOut) this._finishTurn('error', `Stopped: this turn ran past the ${this.s.launch?.maxTime || ''} time limit in the launch options.`, last.usage);
  else this._finishTurn(last.outcome, last.error, last.usage);
 }

 // agy took the steer: the chat shows it after what agy said before it, and the next steer may follow.
 _taken(turn, entry) {
  if (entry.taken) return;
  entry.taken = true;
  if (turn.joining === entry) { turn.joining = null; clearTimeout(turn.joinTimer); }
  if (turn.text || turn.thinking) {
   const content = [];
   if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking });
   if (turn.text) content.push({ type: 'text', text: turn.text });
   this.onEvent({ type: 'message_end', message: { role: 'assistant', content, provider: 'antigravity-cli', model: this._model, stopReason: 'stop' } });
   turn.text = '';
   turn.thinking = '';
  }
  this._emitUser(entry.item);
  this._flushSteers(turn);
 }

 // A steer in the chat where agy took it (runner.mjs moves it there and ends its Steering state).
 _emitUser(item) {
  this.onEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: splitPdfRefs(String(item?.message ?? '')).text }] } });
 }

 // A steer agy never took: the chat marks it not delivered, so the user can send it again.
 _undelivered(item, reason) {
  this.onEvent({ type: 'agy_undelivered', text: splitPdfRefs(String(item?.message ?? '')).text, ...(reason ? { reason } : {}) });
 }

 // An open permission or question card holds the turn: agy refuses a prompt until it is answered.
 _cardOpen() {
  for (const p of this._pendingUi.values()) if (!p.chat) return true;
  return false;
 }

 // Sends the next waiting steer when agy can take it: not while the turn is stopping, a card holds it, or the steer
 // before it may still be refused.
 _flushSteers(turn = this._activeTurn) {
  if (!turn || this._activeTurn !== turn || turn.settled || turn.aborting || turn.joining || !turn.held.length) return;
  if (!this.alive || this._cardOpen()) return;
  this._sendPrompt(turn, turn.held.shift(), true);
 }

 // agy refused a steer with no card here to wait on (one it approves by itself, or a request still on its way): tried
 // again a few times; after that it waits for the next card answer or the turn's last answer.
 _retrySteers(turn) {
  if (turn.retryTimer || turn.refusals >= STEER_RETRY_MS.length) return;
  const delay = STEER_RETRY_MS[turn.refusals++];
  turn.retryTimer = setTimeout(() => {
   turn.retryTimer = null;
   this._flushSteers(turn);
  }, delay);
  turn.retryTimer.unref?.();
 }

 _finishTurn(status, errorMessage, usage) {
  const turn = this._activeTurn;
  if (!turn || turn.settled) return;
  turn.settled = true;
  clearTimeout(turn.timer);
  for (const t of turn.stopTimers) clearTimeout(t);
  turn.stopTimers.length = 0;
  clearTimeout(turn.joinTimer);
  clearTimeout(turn.retryTimer);
  this._activeTurn = null;
  // Steers agy never took (stopped, failed, timed out or exited before it answered the prompt before them), and those
  // still waiting here: not delivered.
  for (const e of turn.prompts) if (!e.taken) this._undelivered(e.item);
  for (const item of turn.held.splice(0)) this._undelivered(item);
  // Calls agy never reported finished: their cards end as errors instead of spinning on.
  for (const [id, tc] of [...this._toolCalls]) {
   if (tc.name === 'think' || (tc.name === 'ask' && status === 'completed')) continue;
   const text = this._denied.get(id) || (status === 'aborted' ? 'Cancelled.' : status === 'error' ? 'Did not finish: the turn failed.' : 'Did not finish.');
   this._denied.delete(id);
   this._toolEnd(id, { status: 'failed', content: [{ type: 'content', content: { type: 'text', text } }] });
  }
  this._denied.clear();
  this._toolCalls.clear();
  this._askResults.clear();
  this._closePendingUi(false);

  const content = [];
  if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking });
  if (turn.text) content.push({ type: 'text', text: turn.text });
  for (const tc of turn.toolCalls) content.push(tc);

  const stopReason = status === 'completed' ? 'stop' : status === 'aborted' ? 'aborted' : 'error';
  if (content.length || status !== 'completed') {
   this.onEvent({
    type: 'message_end',
    message: {
     role: 'assistant',
     content,
     provider: 'antigravity-cli',
     model: turn.model || this._model,
     stopReason,
     ...(status === 'error' && errorMessage ? { errorMessage } : {}),
     ...(usage ? { usage } : {}),
    },
   });
  }
  // What the turn cost: how far agy's reported session total grew since the last charge (all of it for a total that started
  // over, or one this session was never charged from). A turn agy reported no cost for costs nothing here: none is made up.
  let cost = 0;
  const rep = this._costReported;
  if (rep && rep.sessionId && rep.sessionId === this._sessionId && rep !== this._costCharged) {
   const was = this._costCharged?.sessionId === rep.sessionId ? this._costCharged.amount : 0;
   cost = rep.amount >= was ? rep.amount - was : rep.amount;
   this._costCharged = rep;
  }
  this.onEvent({
   type: 'agy_result',
   contextTokens: this._contextTokens,
   contextWindow: this._contextWindow,
   usage,
   model: turn.model || this._model,
   cost,
   ...(this._costCharged ? { costState: this._costCharged } : {}),
  });
  if (status === 'completed') {
   // agy asked in its reply (no form, or one it could not send): the card waits for the answer, and the turn's
   // prompt_result with it (_offerChatQuestions). A queued or Stop & send message answers instead.
   if (!turn.replaceWith && !this._queue.length && this._offerChatQuestions(turn)) {
    for (const w of this._abortWaiters.splice(0)) w();
    return;
   }
   this.onEvent({ type: 'prompt_result', id: turn.id, status: 'completed', sessionSettled: true });
  } else if (status === 'aborted') {
   this.onEvent({ type: 'prompt_result', id: turn.id, status: 'aborted', sessionSettled: true });
  } else {
   this.onEvent({ type: 'prompt_result', id: turn.id, status: 'error', error: { message: errorMessage || 'Antigravity CLI turn failed.' } });
  }

  for (const w of this._abortWaiters.splice(0)) w();

  const next = !this.alive ? null : turn.replaceWith || (status === 'completed' && this._queue.length ? this._queue.shift() : null);
  if (this.alive && this._flagStale) {
   this._respawn(next);
   return;
  }
  if (next) this._startTurn(next);
 }

 // Questions agy put in its reply text instead of a card: from its ask_question call when that was the turn's last
 // step and no card was shown for it, else from a reply that ends on numbered options (agyChatQuestions). The answer
 // goes back as the user's next message, in this same prompt (so the panel sees one run); dismissing ends the turn.
 _offerChatQuestions(turn) {
  if (turn.elicited) return false;
  const last = turn.toolCalls.at(-1);
  const fromTool = last?.name === 'ask' && turn.askInput ? turn.askInput.questions.map((q, i) => {
   const options = uniqueLabels(q.options.map(o => ({ ...o })));
   const rec = options.findIndex(o => RECOMMENDED.test(o.label));
   return { id: 'q' + (i + 1), question: q.question, ...(q.header ? { header: q.header } : {}), multi: q.multiSelect, options, ...(rec >= 0 ? { recommended: rec } : {}) };
  }) : [];
  const questions = fromTool.length ? fromTool : agyChatQuestions(turn.text);
  if (!questions.length) return false;
  const uiId = `agy-chat-${randomUUID()}`;
  const ended = status => this.onEvent({ type: 'prompt_result', id: turn.id, status, sessionSettled: true });
  this._pendingUi.set(uiId, {
   chat: true,
   cancel: (_reply, stopped) => { this._pendingUi.delete(uiId); ended(stopped ? 'aborted' : 'completed'); },
   answer: response => {
    this._pendingUi.delete(uiId);
    if (response?.cancelled) { ended('completed'); return; }
    const message = agyChatAnswer(questions, response?.answers);
    this.onEvent({ type: 'message_start', mirrored: true, message: { role: 'user', content: [{ type: 'text', text: message }] } });
    void this.prompt({ id: turn.id, message }).catch(e => this.onEvent({ type: 'prompt_result', id: turn.id, status: 'error', error: { message: e.message } }));
   },
  });
  this.onEvent({ type: 'extension_ui_request', id: uiId, method: 'ask', questions });
  return true;
 }

 _closeChatQuestions() {
  for (const [uiId, pending] of [...this._pendingUi.entries()]) {
   if (!pending.chat) continue;
   this._pendingUi.delete(uiId);
   this.onEvent({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
  }
 }

 // The process's --dangerously-skip-permissions no longer matches the permission mode (switched during a turn).
 get _flagStale() {
  return this._procYolo !== undefined && this._procYolo !== (this._permMode === 'bypassPermissions');
 }

 // Restarts `agy acp` in place for a change only its command line takes (--dangerously-skip-permissions), never under a
 // running turn: the old process ends with its turn settled, the new one loads the same ACP session (session/load), and
 // `next` (the queued message or Stop & send prompt waiting behind that turn) starts there. The runner stays alive
 // throughout, so the panel sees no exit; a kill() meanwhile closes it as a stop.
 _respawn(next) {
  const old = this.proc;
  this._readyFlag = false;
  this._startError = '';
  this.ready = (async () => {
   if (old && !old.__done) {
    old.__replaced = true;
    await new Promise(resolve => {
     if (old.__done) return resolve();
     old.once('exit', resolve);
     old.once('error', resolve);
     try { old.stdin?.end(); } catch {}
     try { old.kill(); } catch {}
     const t = setTimeout(() => { if (!old.__done) killProcessTree(old); }, process.platform === 'win32' ? 300 : 1500);
     t.unref?.();
     const cap = setTimeout(resolve, 4000);
     cap.unref?.();
    });
   }
   if (this.stopping || this._closed) throw error('Antigravity CLI stopped.');
   try {
    await this._start();
   } catch (e) {
    if (this._closed) throw e;
    // Reported as the session's error: by the new process's exit, or here when none started (agy not found).
    this._startError = `Antigravity CLI could not restart with the new permission mode: ${agyError(e?.message || e)}`;
    const proc = this.proc;
    if (proc && !proc.__done) killProcessTree(proc);
    else {
     this._closed = true;
     this._alive = false;
     this._readyFlag = false;
     try { this.onExit?.(new Error(this._startError), false); } catch {}
    }
    throw e;
   }
  })();
  this.ready.then(() => {
   if (!next || !this.alive) return;
   if (this._activeTurn) this._queue.unshift(next);
   else this._startTurn(next);
  }, () => {});
 }

 // Stop: cancel queued work and pending permission prompts, send ACP `session/cancel`, then escalate to signal /
 // process-tree termination if `agy acp` does not settle within the grace period.
 abort({ wait = true } = {}) {
  this._queue.length = 0;
  this._closePendingUi(true);
  const turn = this._activeTurn;
  if (!turn) {
   // Stop clicked before the process finished initializing (e.g. during startup / session/new).
   if (!this._readyFlag && this.alive) return this.kill();
   return Promise.resolve();
  }
  if (!turn.aborting) {
   turn.aborting = true;
   if (this._sessionId && this.alive) {
    this._notify('session/cancel', { sessionId: this._sessionId });
   }
   const proc = this.proc;
   if (process.platform !== 'win32' && this._abortGraceMs > 0) {
    const tSig = setTimeout(() => {
     if (this._activeTurn === turn && this.proc === proc) {
      try { proc.kill('SIGINT'); } catch {}
     }
    }, this._abortGraceMs);
    tSig.unref?.();
    turn.stopTimers.push(tSig);
   }
   const killDelay = process.platform === 'win32' ? this._abortGraceMs : this._abortKillMs;
   const tKill = setTimeout(() => {
    if (this._activeTurn === turn && !turn.settled) {
     if (this.proc === proc && proc) {
      this._killing = true;
      killProcessTree(proc);
     }
     const tForce = setTimeout(() => {
      if (this._activeTurn === turn && !turn.settled) {
       if (turn.timedOut) this._finishTurn('error', `Stopped: this turn ran past the ${this.s.launch?.maxTime || ''} time limit in the launch options.`);
       else this._finishTurn('aborted');
      }
     }, 1000);
     tForce.unref?.();
     turn.stopTimers.push(tForce);
    }
   }, killDelay);
   tKill.unref?.();
   turn.stopTimers.push(tKill);
  }
  if (!wait) return Promise.resolve();
  return new Promise(resolve => {
   if (turn.settled || this._activeTurn !== turn) return resolve();
   this._abortWaiters.push(resolve);
   const cap = setTimeout(resolve, Math.max(killDelayMs(this._abortGraceMs, this._abortKillMs) + 1500, 1500));
   cap.unref?.();
  });
 }

 // The companion's own stop (pause, archive, hide, workspace removal, engine or launch change): a running turn ends as
 // aborted, never as a failure of the CLI.
 kill() {
  this.stopping = true;
  const turn = this._activeTurn;
  if (turn && !turn.settled) turn.aborting = true;
  this._queue.length = 0;
  // Questions it still waits on hear they were cancelled before its input closes.
  this._closePendingUi(true, true);
  const proc = this.proc;
  if (!proc) {
   if (this._activeTurn && !this._activeTurn.settled) this._finishTurn('aborted');
   if (!this._closed) {
    this._closed = true;
    this._alive = false;
    this._readyFlag = false;
    try { this.onExit?.(new Error('Antigravity CLI stopped.'), true); } catch {}
   }
   return Promise.resolve();
  }
  return new Promise(resolve => {
   this._exitWaiters.push(resolve);
   try { proc.stdin?.end(); } catch {}
   try { proc.kill(); } catch {}
   const tKill = setTimeout(() => {
    if (this.proc === proc) killProcessTree(proc);
   }, process.platform === 'win32' ? 300 : 1500);
   tKill.unref?.();
   const cap = setTimeout(() => {
    if (this.proc === proc) killProcessTree(proc);
    resolve();
   }, 4000);
   cap.unref?.();
  });
 }

 async setModel(model, effort) {
  this._model = model || this._model;
  if (effort) this._effort = AGY_EFFORT_MAP[effort] || effort;
  if (this._readyFlag) await this._applyConfig();
 }

 async setThinkingLevel(effort) {
  this._effort = AGY_EFFORT_MAP[effort] || effort;
  if (this._readyFlag) await this._applyConfig();
 }

 // `--dangerously-skip-permissions` is a command-line flag: switching into or out of bypass restarts `agy acp` with the
 // session loaded back. Never under a running turn (it ended that turn as "exited (SIGTERM)"): the restart waits for the
 // turn to end (_finishTurn), while permission prompts follow the new mode at once (_onPermissionRequest).
 async setPermissionMode(mode) {
  if (!AGY_PERMISSION_MODES.includes(mode)) throw error('Invalid permission mode.');
  this._permMode = mode;
  if (this._readyFlag && mode === 'plan') {
   await this._rpc('session/set_mode', { sessionId: this._sessionId, modeId: 'plan' }).catch(() => {});
  }
  if (!this._flagStale) return { mode };
  if (this._activeTurn || !this._readyFlag) return { mode, deferred: true };
  this._respawn();
  await this.ready;
  return { mode };
 }

 // A companion restart resumes a paused session (runner.mjs resumeAfterRestart): Antigravity CLI has no subagent turns to
 // restore, so the resume prompt goes on with the conversation.
 async restore() { return {}; }

 setTodos(phases) {
  this._todos = phases;
  this._todoReminder = this.s.agyTodoReminder = agyTodoReminder(phases);
  return { todoPhases: phases };
 }

 async state() {
  const busy = !!this._activeTurn;
  const win = this._contextWindow, tokens = this._contextTokens;
  return {
   isSettled: !busy && !this._pendingUi.size,
   isStreaming: busy,
   isCompacting: false,
   model: { id: this._model, provider: 'antigravity-cli' },
   thinkingLevel: this._effort,
   contextUsage: { tokens, contextWindow: win, percent: win && tokens ? Math.min(100, tokens / win * 100) : undefined },
   contextTokens: tokens,
   contextWindow: win,
   commands: this._commands,
   agySessionId: this._sessionId,
   permissionMode: this._permMode,
   ...(this._todos ? { todoPhases: this._todos } : {}),
  };
 }
}

function killDelayMs(grace, kill) {
 return process.platform === 'win32' ? grace : kill;
}

export function createAgyRunner(opts = {}) {
 return {
  start({ cwd, s, first, onEvent, onExit }) {
   return new AgySession({ cwd, s, first, onEvent, onExit, ...opts });
  },
 };
}

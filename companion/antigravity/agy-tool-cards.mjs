// Antigravity's tool calls as the panel's tool cards: started, refreshed, ended.
import { agyTool, agyToolName, agyEditDetails, agyCleanText, agyTodoPhases } from './agy-tools.mjs';
import { agyAskInput, agyAskIntent } from './agy-questions.mjs';

export class AgyToolCards {
 #session;
 calls = new Map();
 // ask_question calls the user answered on their card: toolCallId → "question → answer" lines for the tool's result.
 askResults = new Map();
 // Tool calls whose permission the user refused: toolCallId → the error their card shows.
 denied = new Map();
 constructor(session) { this.#session = session; }


 // A tool call's card, named and worded as the panel's own tools (agy-tools.mjs). ask_question's input reads as
 // AskUserQuestion's (what it asked, answered once the user replies); agy's think tool is thinking, not a card.
 start(id, u, turn) {
  const call = { title: u.title, kind: u.kind, rawInput: u.rawInput, locations: u.locations };
  const t = agyTool(call);
  const tc = { id, call, tool: t, name: t.name, args: {}, intent: '', started: true };
  this.calls.set(id, tc);
  if (t.name === 'think') { this.#thought(tc, turn); return; }
  this.#card(tc, turn);
 }

 // Emits (or re-emits, same id, same card) the card for a call's current input.
 #card(tc, turn) {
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
  this.#session.onEvent({ type: 'tool_execution_start', toolCallId: tc.id, toolName: tc.name, args: tc.args, ...(tc.intent ? { intent: tc.intent } : {}) });
  // agy plans with a tool (update_steps): its list is the plan, as an ACP plan update is.
  if (t.name === 'todo') this.#session._plan(agyTodoPhases(tc.args.todos));
 }

 #thought(tc, turn) {
  const thought = String(tc.tool.thought || '').trim();
  if (!thought || tc.thought === thought || !turn) return;
  const delta = thought.startsWith(tc.thought || '\0') ? thought.slice(tc.thought.length) : (turn.thinking ? '\n\n' : '') + thought;
  tc.thought = thought;
  turn.thinking += delta;
  this.#session.onEvent({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } });
 }

 // An update bringing the call's input (or a new title) after the call itself: the card shows it.
 refresh(tc, u, turn) {
  const hadInput = tc.call.rawInput && typeof tc.call.rawInput === 'object' && Object.keys(tc.call.rawInput).length;
  const newInput = u.rawInput && typeof u.rawInput === 'object' && Object.keys(u.rawInput).length && JSON.stringify(u.rawInput) !== JSON.stringify(tc.call.rawInput);
  const newTitle = typeof u.title === 'string' && u.title && u.title !== tc.call.title;
  if (!newInput && !newTitle && !(u.locations?.length && !tc.call.locations?.length)) return;
  tc.call = { title: u.title ?? tc.call.title, kind: u.kind ?? tc.call.kind, rawInput: newInput ? u.rawInput : tc.call.rawInput, locations: u.locations?.length ? u.locations : tc.call.locations };
  tc.tool = agyTool(tc.call);
  if (tc.tool.name === 'think' || tc.name === 'think') { if (tc.tool.name === 'think') this.#thought(tc, turn); return; }
  if (newInput || !hadInput || newTitle) this.#card(tc, turn);
 }

 // A finished call: its output with clean paths, the diff of each file it changed, and failures (including a refused
 // permission) as errors with agy's own message.
 end(id, u) {
  const tc = this.calls.get(id) || { id, tool: agyTool(u), name: agyToolName(u) };
  this.calls.delete(id);
  if (tc.name === 'think') return;
  const t = tc.tool;
  const content = [], diffs = [];
  const answered = this.askResults.get(id);
  this.askResults.delete(id);
  const denied = this.denied.get(id);
  this.denied.delete(id);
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
  this.#session.onEvent({ type: 'tool_execution_end', toolCallId: id, toolName: tc.name, result: { content, ...(details ? { details } : {}) }, isError: failed });
 }
}

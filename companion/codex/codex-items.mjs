// Codex thread items (commands, edits, MCP calls, thinking, replies) as the panel's tool cards and messages.
import { codexTool, codexToolResult, codexUserText, codexStripReminders } from './codex-tools.mjs';
import { str } from '../core/util.mjs';

// A Computer Use call that could not reach the Codex desktop app's pipe (node_repl's own wording).
const CUA_PIPE_ERROR = /Computer Use native pipe (?:is unavailable|closed before response|connection timed out)/i;

export class CodexItems {
 #session;
 open = new Map();
 constructor(session) { this.#session = session; }


 started(item, turn) {
  if (!item?.id) return;
  if (item.type === 'contextCompaction') { this.#session._emit({ type: 'auto_compaction_start' }); return; }
  if (item.type === 'enteredReviewMode') { this.#session._emit({ type: 'notice', level: 'info', message: `Codex is reviewing: ${str(item.review).slice(0, 300) || 'the changes'}` }); return; }
  const card = codexTool(item);
  if (!card || !turn) { if (card) this.open.set(item.id, { card, item }); return; }
  // What Codex said before this call ends there, so the card follows it in the chat.
  this.#session._flushText(turn);
  this.open.set(item.id, { card, item });
  this.#session._emit({ type: 'tool_execution_start', toolCallId: item.id, toolName: card.name, args: card.args, ...(card.intent ? { intent: card.intent } : {}) });
  if (item.type === 'collabAgentToolCall') this.#session._subagents.toolCall(item);
 }

 completed(item, turn) {
  if (!item?.id) return;
  switch (item.type) {
   case 'userMessage': {
    if (!turn) return;
    const said = codexStripReminders(codexUserText(item.content).text).trim();
    const i = turn.steers.findIndex(st => st.sent && (st.message.trim() === said || said.endsWith(st.message.trim())));
    if (i >= 0) { const [st] = turn.steers.splice(i, 1); this.#session._flushText(turn); this.#session._userShown(st); }
    return;
   }
   case 'agentMessage': {
    if (!turn) return;
    // The full text, when deltas were missed (or none came).
    if (!turn.text && str(item.text)) turn.text = item.text;
    this.#session._flushText(turn);
    return;
   }
   case 'plan': {
    if (!turn) return;
    if (!turn.text && str(item.text)) turn.text = item.text;
    this.#session._flushText(turn);
    return;
   }
   case 'reasoning': {
    const it = this.open.get(item.id);
    this.open.delete(item.id);
    if (turn && !it && Array.isArray(item.summary) && item.summary.length) turn.thinking += (turn.thinking ? '\n\n' : '') + item.summary.join('\n\n');
    return;
   }
   case 'contextCompaction': this.#session._emit({ type: 'auto_compaction_end' }); return;
   case 'exitedReviewMode': {
    if (!turn) return;
    if (str(item.review)) { turn.text += (turn.text ? '\n\n' : '') + item.review; this.#session._flushText(turn); }
    return;
   }
   case 'enteredReviewMode': return;
  }
  const known = this.open.get(item.id);
  const card = known?.card || codexTool(item);
  if (!card) return;
  this.open.delete(item.id);
  if (!known && turn) {
   this.#session._flushText(turn);
   this.#session._emit({ type: 'tool_execution_start', toolCallId: item.id, toolName: card.name, args: card.args, ...(card.intent ? { intent: card.intent } : {}) });
  }
  const r = codexToolResult(item);
  const denied = known?.denied;
  if (denied) r.content.unshift({ type: 'text', text: denied });
  // Computer Use could not reach the Codex desktop app: what that means and what to do, on the card and once a turn as an error.
  if (item.type === 'mcpToolCall' && r.isError && r.content.some(c => CUA_PIPE_ERROR.test(str(c?.text)))) {
   const hint = this.#session._computerUse.hint();
   r.content.unshift({ type: 'text', text: hint });
   if (turn && !turn.cuaHinted) { turn.cuaHinted = true; this.#session._emit({ type: 'notice', level: 'error', message: hint }); }
  }
  this.#session._emit({ type: 'tool_execution_end', toolCallId: item.id, toolName: card.name, result: { content: r.content, ...(r.details ? { details: r.details } : {}) }, isError: r.isError || !!denied });
  if (item.type === 'collabAgentToolCall') this.#session._subagents.toolCall(item);
 }
}

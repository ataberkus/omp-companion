// What Antigravity asks the user: elicitations, permissions and options written in a reply, as cards on the panel, and the answers back.
import { randomUUID } from 'node:crypto';
import { agyTool, agyPermissionTitle } from './agy-tools.mjs';
import { RECOMMENDED, uniqueLabels, agyElicitQuestions, agyElicitContent, agyAnswerSummary, agyChatQuestions, agyChatAnswer } from './agy-questions.mjs';

export class AgyRequests {
 #session;
 open = new Map();
 constructor(session) { this.#session = session; }


 // agy's ask_question as a form elicitation: the user's question card. Questions always reach the user: no permission
 // mode or auto-approve answers them. Dismissed is `decline`; Stop, kill and the rest are `cancel`. A payload no card can
 // show is refused with why, and agy then asks in its reply instead (which _finishTurn offers as a card).
 elicitation(rpcId, params) {
  const reply = result => this.#session._write({ jsonrpc: '2.0', id: rpcId, result });
  const parsed = agyElicitQuestions(params);
  if (parsed.error) {
   this.#session._write({ jsonrpc: '2.0', id: rpcId, error: { code: -32602, message: parsed.error } });
   return;
  }
  const turn = this.#session._activeTurn;
  if (turn) turn.elicited = true;
  const asked = String(params?.toolCallId || params?._meta?.toolCallId || '')
   || [...this.#session._tools.calls.values()].reverse().find(t => t.name === 'ask')?.id || '';
  const uiId = `agy-ask-${rpcId}-${randomUUID().slice(0, 8)}`;
  const done = () => this.open.delete(uiId);
  this.open.set(uiId, {
   rpcId,
   cancel: send => { done(); if (send) reply({ action: 'cancel' }); },
   answer: response => {
    done();
    if (response?.cancelled) { reply({ action: 'decline' }); return; }
    if (asked) this.#session._tools.askResults.set(asked, agyAnswerSummary(parsed.questions, response?.answers));
    reply({ action: 'accept', content: agyElicitContent(parsed.fields, response?.answers) });
   },
  });
  this.#session.onEvent({ type: 'extension_ui_request', id: uiId, method: 'ask', questions: parsed.questions });
 }

 permission(rpcId, params) {
  const tc = params?.toolCall || {};
  const options = Array.isArray(params?.options) ? params.options : [];
  const kind = String(tc.kind || 'other');
  // The request may carry only the call's id: the call's input as it arrived earlier names the file or command.
  const known = this.#session._tools.calls.get(String(tc.toolCallId || ''))?.call;
  const tool = agyTool(known ? { title: tc.title ?? known.title, kind: tc.kind ?? known.kind, rawInput: tc.rawInput && Object.keys(tc.rawInput).length ? tc.rawInput : known.rawInput, locations: tc.locations?.length ? tc.locations : known.locations } : tc);
  const pickOption = (preferredKinds) => {
   for (const k of preferredKinds) {
    const found = options.find(o => o.kind === k);
    if (found) return found.optionId;
   }
   return options[0]?.optionId;
  };

  // Asking the user is no risk to approve: the question itself still comes to the user's card (elicitation).
  if (tool.name === 'ask') {
   const optionId = pickOption(['allow_once', 'allow_always']);
   this.#session._write({ jsonrpc: '2.0', id: rpcId, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
   return;
  }

  if (this.#session._permMode === 'bypassPermissions' || this.#session.s.autoApprove) {
   const optionId = pickOption(['allow_always', 'allow_once']);
   this.#session._write({ jsonrpc: '2.0', id: rpcId, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
   return;
  }

  if (this.#session._permMode === 'acceptEdits' && (['read', 'edit', 'search', 'think', 'fetch'].includes(kind) || ['read', 'edit', 'write', 'grep', 'glob', 'find', 'think'].includes(tool.name))) {
   const optionId = pickOption(['allow_once', 'allow_always']);
   this.#session._write({ jsonrpc: '2.0', id: rpcId, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
   return;
  }

  const uiId = `agy-perm-${rpcId}-${randomUUID().slice(0, 8)}`;
  const title = agyPermissionTitle(tool);
  const callId = String(tc.toolCallId || '');
  // A refused call's card says so (_tools.end), whatever agy reports back for it.
  const refused = opt => {
   if (!callId || (opt && !/^reject/.test(String(opt.kind || '')))) return;
   this.#session._tools.denied.set(callId, `Permission denied: you did not allow this ${tool.name === 'bash' ? 'command' : tool.name}.`);
  };
  const labels = options.map(o => o.name || o.kind || o.optionId);
  const resolve = outcome => {
   this.open.delete(uiId);
   this.#session._write({ jsonrpc: '2.0', id: rpcId, result: outcome });
  };
  this.open.set(uiId, {
   rpcId,
   cancel: send => { if (send) resolve({ outcome: { outcome: 'cancelled' } }); else this.open.delete(uiId); },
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
  this.#session.onEvent({
   type: 'extension_ui_request',
   id: uiId,
   method: 'select',
   title,
   options: labels.length ? labels : ['Allow once', 'Always allow', 'Deny'],
  });
 }

 // Withdraws open cards. reply: agy hears each request it is still waiting on was cancelled; stopped: a question agy
 // asked in its reply (chat card) ends its turn as aborted, else as completed.
 closeAll(reply = true, stopped = reply) {
  for (const [uiId, pending] of [...this.open.entries()]) {
   this.open.delete(uiId);
   this.#session.onEvent({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
   pending.cancel(reply, stopped);
  }
 }

 answer(uiId, response) {
  const pending = this.open.get(uiId);
  if (!pending) return false;
  pending.answer(response);
  // The card no longer holds the turn: the steers waiting behind it go to agy.
  this.#session._messages.flushSteers();
  return true;
 }

 // Questions agy put in its reply text instead of a card: from its ask_question call when that was the turn's last
 // step and no card was shown for it, else from a reply that ends on numbered options (agyChatQuestions). The answer
 // goes back as the user's next message, in this same prompt (so the panel sees one run); dismissing ends the turn.
 offerChat(turn) {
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
  const ended = status => this.#session.onEvent({ type: 'prompt_result', id: turn.id, status, sessionSettled: true });
  this.open.set(uiId, {
   chat: true,
   cancel: (_reply, stopped) => { this.open.delete(uiId); ended(stopped ? 'aborted' : 'completed'); },
   answer: response => {
    this.open.delete(uiId);
    if (response?.cancelled) { ended('completed'); return; }
    const message = agyChatAnswer(questions, response?.answers);
    this.#session.onEvent({ type: 'message_start', mirrored: true, message: { role: 'user', content: [{ type: 'text', text: message }] } });
    void this.#session.prompt({ id: turn.id, message }).catch(e => this.#session.onEvent({ type: 'prompt_result', id: turn.id, status: 'error', error: { message: e.message } }));
   },
  });
  this.#session.onEvent({ type: 'extension_ui_request', id: uiId, method: 'ask', questions });
  return true;
 }

 closeChat() {
  for (const [uiId, pending] of [...this.open.entries()]) {
   if (!pending.chat) continue;
   this.open.delete(uiId);
   this.#session.onEvent({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
  }
 }
}

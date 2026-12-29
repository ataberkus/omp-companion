// Messages on their way to Antigravity: sent, confirmed, retried while a card is open, or handed back when it never took them.
import { randomUUID } from 'node:crypto';
import { splitPdfRefs } from '../media/pdfs.mjs';
import { agyError } from './agy-errors.mjs';

// A steer agy has not refused by then has joined the turn (agy answers a prompt it cannot add at once), so the next one
// may follow it.
const STEER_ACCEPT_MS = 1500;
// agy's refusal of a prompt sent while the turn waits on a permission or question answer (JSON-RPC -32603).
const AGY_STEER_BUSY = /waiting for a permission|question answer|can.t add this prompt/i;
const STEER_RETRY_MS = [250, 1000, 3000];
export const agyItem = input => ({ id: input?.id || randomUUID(), message: input?.message ?? '', images: Array.isArray(input?.images) ? input.images : [] });

export class AgyMessages {
 #session;
 constructor(session) { this.#session = session; }


 // Cancel or edit a steer (session-command.mjs): one still waiting here (not sent to agy yet) is taken back. agy has no
 // way to withdraw a prompt it was sent, so a steer sent to it cannot be. text is the steer's message as sent, its PDFs'
 // "Attached PDF:" lines included.
 async removeQueued(text, queue) {
  const turn = this.#session._activeTurn;
  if (queue !== 'steering' || !turn || turn.settled) return { removed: false };
  const i = turn.held.findIndex(x => String(x.message ?? '') === String(text ?? ''));
  if (i < 0) return { removed: false };
  turn.held.splice(i, 1);
  return { removed: true };
 }

 async steer(input) {
  await this.#session._whenReady();
  const item = agyItem(input);
  const turn = this.#session._activeTurn;
  // The turn ended meanwhile: the steer starts the next one, and the chat shows it as read.
  if (!turn) {
   this.#session._requests.closeChat();
   this.#session._startTurn(item);
   this.#emitUser(item);
   return { id: item.id, agentInvoked: true };
  }
  // A turn being stopped takes no steer: it is dropped when the stop lands (_finishTurn).
  turn.held.push(item);
  this.flushSteers(turn);
  return { id: item.id };
 }

 // One session/prompt of the turn: its first message, or a steer. Only the answer to the latest one agy took ends the turn.
 sendPrompt(turn, item, steer) {
  const prefix = this.#session._todoReminder;
  this.#session._todoReminder = '';
  delete this.#session.s.agyTodoReminder;
  let body = String(item.message || '');
  const handoff = this.#session.s.agyHandoff;
  if (typeof handoff === 'string' && handoff) {
   body = handoff + '\n\n---\n\n' + body;
   delete this.#session.s.agyHandoff;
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
    this.flushSteers(turn);
   }, STEER_ACCEPT_MS);
   turn.joinTimer.unref?.();
  }

  void this.#session._rpc('session/prompt', { sessionId: this.#session._sessionId, prompt: blocks }).then(
   res => {
    if (this.#session._activeTurn !== turn || entry.settled) return;
    entry.settled = true;
    entry.usage = res?.usage;
    entry.outcome = turn.aborting || res?.stopReason === 'cancelled' ? 'aborted' : 'completed';
    this.#promptSettled(turn);
   },
   err => {
    if (this.#session._activeTurn !== turn || entry.settled) return;
    // agy refused the steer (it is still running): it never joined the turn, which goes on without it.
    if (steer && !turn.aborting && err?.rpcCode !== undefined) {
     turn.prompts.splice(turn.prompts.indexOf(entry), 1);
     this.#giveBack(prefix);
     if (turn.joining === entry) { turn.joining = null; clearTimeout(turn.joinTimer); }
     // Refused while the turn waits on a permission or question answer: it waits here (editable) and is sent again. With
     // no prompt of the turn still running at agy there is nothing to wait for: it was not delivered.
     if (AGY_STEER_BUSY.test(err.message) && turn.prompts.some(e => !e.settled)) { turn.held.unshift(item); this.#retrySteers(turn); }
     else this.undelivered(item, `Antigravity CLI did not take this steer: ${agyError(err.message)}`);
     this.#promptSettled(turn);
     return;
    }
    entry.settled = true;
    if (turn.aborting) entry.outcome = 'aborted';
    else {
     // The prompt never ran: the panel's todo edit it carried goes with the next one.
     this.#giveBack(prefix);
     entry.outcome = 'error';
     entry.error = agyError(err?.message || err);
    }
    this.#promptSettled(turn);
   },
  );
  // Nothing of the turn is running at agy (its last prompt was answered): agy starts this steer at once.
  if (steer && prev?.settled && prev.outcome === 'completed') this.#taken(turn, entry);
  return entry;
 }

 // The todo reminder a message carried, back for the next one when that message never reached the model and no newer
 // reminder is waiting.
 #giveBack(prefix) {
  if (prefix && !this.#session._todoReminder) this.#session._todoReminder = this.#session.s.agyTodoReminder = prefix;
 }

 // A prompt of the turn was answered. agy answers a prompt `end_turn` when it takes the next one (a steer) over, so that
 // steer is agy's now; the turn ends with the answer to its last prompt once every one is answered. Steers still waiting
 // here then start a prompt of their own in the same run.
 #promptSettled(turn) {
  if (this.#session._activeTurn !== turn || turn.settled) return;
  const ps = turn.prompts;
  for (let i = 1; i < ps.length; i++) {
   if (!ps[i].taken && ps[i - 1].settled && ps[i - 1].outcome === 'completed') this.#taken(turn, ps[i]);
  }
  if (ps.some(e => !e.settled)) return;
  const last = ps.at(-1);
  if (last.outcome === 'completed' && turn.held.length && !turn.aborting && this.#session.alive) {
   // agy answered every prompt of the turn: the steer waiting here goes on with the run as a prompt of its own.
   this.sendPrompt(turn, turn.held.shift(), true);
   return;
  }
  if (last.outcome === 'completed' && !last.taken) this.#taken(turn, last);
  if (last.outcome === 'aborted' && turn.timedOut) this.#session._finishTurn('error', `Stopped: this turn ran past the ${this.#session.s.launch?.maxTime || ''} time limit in the launch options.`, last.usage);
  else this.#session._finishTurn(last.outcome, last.error, last.usage);
 }

 // agy took the steer: the chat shows it after what agy said before it, and the next steer may follow.
 #taken(turn, entry) {
  if (entry.taken) return;
  entry.taken = true;
  if (turn.joining === entry) { turn.joining = null; clearTimeout(turn.joinTimer); }
  if (turn.text || turn.thinking) {
   const content = [];
   if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking });
   if (turn.text) content.push({ type: 'text', text: turn.text });
   this.#session.onEvent({ type: 'message_end', message: { role: 'assistant', content, provider: 'antigravity-cli', model: this.#session._model, stopReason: 'stop' } });
   turn.text = '';
   turn.thinking = '';
  }
  this.#emitUser(entry.item);
  this.flushSteers(turn);
 }

 // A steer in the chat where agy took it (runner.mjs moves it there and ends its Steering state).
 #emitUser(item) {
  this.#session.onEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: splitPdfRefs(String(item?.message ?? '')).text }] } });
 }

 // A steer agy never took: the chat marks it not delivered, so the user can send it again.
 undelivered(item, reason) {
  this.#session.onEvent({ type: 'agy_undelivered', text: splitPdfRefs(String(item?.message ?? '')).text, ...(reason ? { reason } : {}) });
 }

 // An open permission or question card holds the turn: agy refuses a prompt until it is answered.
 #cardOpen() {
  for (const p of this.#session._requests.open.values()) if (!p.chat) return true;
  return false;
 }

 // Sends the next waiting steer when agy can take it: not while the turn is stopping, a card holds it, or the steer
 // before it may still be refused.
 flushSteers(turn = this.#session._activeTurn) {
  if (!turn || this.#session._activeTurn !== turn || turn.settled || turn.aborting || turn.joining || !turn.held.length) return;
  if (!this.#session.alive || this.#cardOpen()) return;
  this.sendPrompt(turn, turn.held.shift(), true);
 }

 // agy refused a steer with no card here to wait on (one it approves by itself, or a request still on its way): tried
 // again a few times; after that it waits for the next card answer or the turn's last answer.
 #retrySteers(turn) {
  if (turn.retryTimer || turn.refusals >= STEER_RETRY_MS.length) return;
  const delay = STEER_RETRY_MS[turn.refusals++];
  turn.retryTimer = setTimeout(() => {
   turn.retryTimer = null;
   this.flushSteers(turn);
  }, delay);
  turn.retryTimer.unref?.();
 }
}

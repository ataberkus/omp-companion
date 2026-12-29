// /schedule: OMP runs it only in its terminal UI (slash-commands/builtin-session.ts handleScheduleTui), and its scheduler
// (session/scheduled-prompts.ts) sends nothing until a host starts it. The companion starts it in every session it hosts,
// so prompts scheduled here or in a terminal go out on time, and reports the pending ones ({ type: 'schedule_state' }):
// the companion keeps them on the session, shows them on every client, and reopens the session when one is due while its
// OMP is not running (schedule.mjs).
import { sdkFile } from '../omp-compat.mjs';
import { builtinEntry } from './command-hosts.mjs';

// OMP's own limit on asking the provider for its reset time (SCHEDULE_RESET_LOOKUP_MS).
const RESET_LOOKUP_MS = 10000;
const START_MS = 2000;
const USAGE = 'Usage: /schedule <2h30m|14:05|reset> <prompt>, /schedule list, /schedule cancel <id|all>';

export const host = {
 name: 'schedule',
 async load({ optional, m }) {
  const sdk = await optional(sdkFile.scheduledPrompts);
  if (!sdk) return null;
  for (const name of ['parseScheduleCommand', 'resolveScheduleWhen', 'formatScheduledList', 'formatScheduledConfirmation']) if (typeof sdk[name] !== 'function') throw new Error(`OMP's ${name} was not found`);
  const entry = builtinEntry(m.builtinRegistry, 'schedule');
  return io => io.session.scheduledPrompts ? new ScheduleCommand(io, sdk, entry) : null;
 },
};

class ScheduleCommand {
 names = ['schedule'];
 #io; #sdk; #entry; #off; #pending = new Map(); #sent = []; #shown = new Set(); #canceling = false; #starting;
 constructor(io, sdk, entry) {
  this.#io = io; this.#sdk = sdk; this.#entry = entry;
  const scheduler = io.session.scheduledPrompts;
  this.#off = scheduler.subscribe(() => this.#changed());
  // A due prompt the session refused is handed back like the TUI does: into the composer, with OMP's reason.
  io.session.setPromptDropped?.(({ text, reason }) => {
   if (!/^Scheduled prompt #/.test(reason ?? '')) return;
   io.ui.setEditorText(text);
   io.notice('error', `${reason} It is back in the composer.`);
  });
  this.#changed();
  // Overdue prompts go out as soon as it starts: only once what the user just sent (often what opened the session) is
  // OMP's, so the scheduled one queues behind it instead of making OMP refuse it as busy.
  this.#start();
 }
 #blocked = false;
 #start() {
  this.#starting = setTimeout(() => {
   if (!this.#blocked) this.#io.inputPending() ? this.#start() : this.#io.session.scheduledPrompts.start();
  }, START_MS);
 }
 setBudgetBlocked(blocked) {
  if (this.#blocked === blocked) return;
  this.#blocked = blocked;
  clearTimeout(this.#starting);
  if (blocked) this.#io.session.scheduledPrompts.stop();
  else this.#start();
 }
 commands() { return [this.#entry]; }
 #list() { return this.#io.session.scheduledPrompts.prompts.map(({ id, text, dueAt }) => ({ id, text, dueAt })); }
 state() { return { scheduled: this.#list() }; }

 #changed() {
  const list = this.#list(), left = new Set(list.map(p => p.id)), now = Date.now();
  // Gone while due and not cancelled: the session took it, and its message is still to come.
  if (!this.#canceling) for (const p of this.#pending.values()) if (!left.has(p.id) && p.dueAt <= now && !this.#shown.has(p.id)) this.#sent.push(p);
  this.#pending = new Map(list.map(p => [p.id, p]));
  this.#io.emit({ type: 'schedule_state', prompts: list });
 }
 // The scheduler prompts the session itself, so its user message is unknown to the companion: announced as it starts.
 observe(event) {
  if (event.type !== 'message_start' || event.message?.role !== 'user' || event.message.synthetic) return;
  const said = textOf(event.message).trim(), now = Date.now();
  const due = [...this.#sent, ...[...this.#pending.values()].filter(p => p.dueAt <= now && !this.#shown.has(p.id))];
  // A scheduled /skill or file command arrives expanded.
  const p = due.find(x => x.text.trim() === said) ?? due.find(x => x.text.startsWith('/'));
  if (!p) return;
  this.#shown.add(p.id);
  this.#sent = this.#sent.filter(x => x !== p);
  this.#io.emit({ type: 'scheduled_prompt', text: p.text, timestamp: event.message.timestamp });
 }

 async run(parsed, { images }) {
  const { output, session } = this.#io, sdk = this.#sdk, scheduler = session.scheduledPrompts, command = sdk.parseScheduleCommand(parsed.args);
  if (command.kind === 'list') { output(sdk.formatScheduledList(scheduler.prompts, Date.now())); return { consumed: true }; }
  if (command.kind === 'cancel') { output(this.#cancel(command.target)); return { consumed: true }; }
  if (images?.length) throw new Error('Scheduled prompts cannot carry images; nothing was scheduled.');
  if (!command.text) throw new Error(`Write the prompt after the time, on the same or following lines. ${USAGE}`);
  const when = await sdk.resolveScheduleWhen(command.when, Date.now(), () => session.resolveRateLimitResetAt(AbortSignal.timeout(RESET_LOOKUP_MS)));
  if ('message' in when) throw new Error(when.message);
  output(sdk.formatScheduledConfirmation(scheduler.add(command.text, when.dueAt), Date.now()));
  return { consumed: true };
 }
 #cancel(target) {
  const scheduler = this.#io.session.scheduledPrompts, value = target.trim().toLowerCase();
  this.#canceling = true;
  try {
   if (value === 'all') { const n = scheduler.cancelAll(); return n ? `Cancelled ${n} scheduled ${n === 1 ? 'prompt' : 'prompts'}.` : 'No scheduled prompts to cancel.'; }
   const id = /^#?(\d+)$/.exec(value)?.[1];
   if (!id) throw new Error('Usage: /schedule cancel <id|all>');
   if (!scheduler.cancel(Number(id))) throw new Error(`No scheduled prompt #${id}.`);
   return `Cancelled scheduled prompt #${id}.`;
  } finally { this.#canceling = false; }
 }
 // The scheduler reads the new session's prompts itself; a message still owed by the old one never comes.
 afterSwitch() { this.#sent = []; this.#shown.clear(); }
 dispose() { clearTimeout(this.#starting); this.#off?.(); this.#off = undefined; this.#io.session.scheduledPrompts.stop(); }
}

const textOf = m => typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.filter(c => c?.type === 'text').map(c => c.text).join('') : '';

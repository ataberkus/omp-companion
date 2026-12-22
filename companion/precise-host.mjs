// /precise: OMP runs it only in its terminal UI (InteractiveMode.handlePreciseModeCommand). The mode itself lives in the
// session (OMP sends a correction turn when a reply cut a corner), so the companion runs the TUI's calls around it: the
// refusals, the toggle with its journal entry, and the reconcile on resume and across session switches.
import { builtinEntry } from './command-hosts.mjs';

export const host = {
 name: 'precise',
 load({ m }) {
  if (!m.builtinRegistry.BUILTIN_SLASH_COMMANDS_INTERNAL.some(c => c.name === 'precise')) return null;
  const entry = builtinEntry(m.builtinRegistry, 'precise');
  return io => {
   if (typeof io.session.setPreciseModeState !== 'function') return null;
   const h = new PreciseCommand(io, entry);
   h.reconcile();
   return h;
  };
 },
};

class PreciseCommand {
 names = ['precise'];
 #io; #entry;
 constructor(io, entry) { this.#io = io; this.#entry = entry; }
 commands() { return [this.#entry]; }
 get #enabled() { return !!this.#io.session.getPreciseModeState()?.enabled; }
 state() { return { preciseMode: { enabled: this.#enabled } }; }

 #set(enabled) {
  this.#io.session.setPreciseModeState(enabled ? { enabled: true } : undefined);
  this.#io.ui.setStatus('precise', enabled ? 'Precise mode: OMP corrects its own cut corners (/precise to exit)' : undefined);
 }

 async run(parsed, { images }) {
  const s = this.#io.session, prompt = parsed.args.trim();
  if (this.#enabled) {
   this.#set(false);
   s.sessionManager.appendModeChange('none');
   this.#io.output('Precise mode disabled.');
   return { consumed: true };
  }
  if (this.#io.planMode?.enabled || s.getPlanModeState()?.enabled) throw new Error('Exit plan mode first.');
  if (s.getVibeModeState?.()?.enabled) throw new Error('Exit vibe mode first.');
  const goal = s.getGoalModeState();
  if (goal?.enabled || goal?.goal?.status === 'paused') throw new Error('Exit goal mode first.');
  this.#set(true);
  s.sessionManager.appendModeChange('precise');
  this.#io.output('Precise mode enabled.');
  if (!prompt) return { consumed: true };
  // The prompt is the mode's first turn; while a turn runs it steers that turn, as in the TUI.
  if (s.isStreaming) { await s.prompt(prompt, { streamingBehavior: 'steer', images: images?.length ? images : undefined }); return { consumed: true }; }
  return { prompt };
 }

 /** The mode the open session recorded (InteractiveMode#reconcileModeFromSession). */
 reconcile() {
  const recorded = this.#io.session.sessionManager.buildSessionContext().mode === 'precise';
  if (recorded !== this.#enabled) this.#set(recorded);
 }
 afterSwitch() { this.reconcile(); }
}

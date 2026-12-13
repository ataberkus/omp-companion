// An InteractiveModeContext (OMP src/modes/types.ts) for terminal-UI commands the companion hosts: OMP's own TUI controllers
// run against it, with the dashboard standing in for the terminal.
//   showStatus / showWarning / showError     → toasts (io.notice); inside ctx.command(fn) errors are thrown instead
//   showHookSelector / Input / Confirm / Editor → dashboard dialogs (io.ui), cancelled together by ctx.cancelDialogs()
//   showSessionSelector(_, onSelect), showModelSelector({ selectOnly }) → pick-only dashboard dialogs
//   shell.dock.slot(name) / shell.dismissDock(name) → the dock slot's view painted (ANSI stripped) into the dashboard
//                                              widget `name` whenever what it shows changes, as the terminal repaints it
// Hosts add the members their controller needs that have no dashboard meaning through `extra` (property descriptors are
// kept, so getters stay live): tuiContext(io, kit, { get statusLine() { … } }).
const WIDTH = 100, MAX_LINES = 40, RENDER_MS = 200;
const message = e => e instanceof Error ? e.message : String(e);
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pi-tui and SDK pieces the context needs, from the SDK copy being loaded (call from a host's load). */
export async function loadTuiKit({ pkg, at }) {
 const [tui, paint, render, runtime, themes, views, hints, panels, sessions] = await Promise.all([
  pkg('@oh-my-pi/pi-tui'), pkg('@oh-my-pi/pi-tui/term/paint'), pkg('@oh-my-pi/pi-tui/term/render'), pkg('@oh-my-pi/pi-tui/theme/runtime'),
  at('ui/theme/service.ts'), at('ui/shell/views.ts'), at('ui/keys/hints.ts'), at('ui/styles/panels/common.ts'), at('session/session-manager.ts'),
 ]);
 const kit = {
  createRoot: tui.createRoot, effect: tui.effect, untrack: tui.untrack, resolveChildren: tui.resolveChildren,
  staticEnvironment: paint.staticEnvironment, renderBlock: render.renderBlock, currentTheme: runtime.currentTheme, ensureTheme: themes.ensureTheme,
  Slot: views.Slot, interruptKbd: hints.interruptKbd, kbdGlyph: panels.kbdGlyph, SessionManager: sessions.SessionManager,
 };
 for (const [k, v] of Object.entries(kit)) if (typeof v !== 'function') throw new Error(`this OMP build has no ${k}`);
 return kit;
}

/** A still paint environment at the current time (spinners drawn at rest, no links), as OMP's printRows paints. */
function environment(kit) {
 kit.ensureTheme();
 return kit.staticEnvironment(kit.currentTheme(), { now: Date.now(), reduceMotion: true, spinnerInterval: 0, hyperlinks: false });
}

/**
 * Painted rows as plain lines for a dashboard widget or chat: ANSI stripped, the interrupt-key hints (Esc in the
 * terminal) worded for the dashboard's Stop button, and at most `max` lines (the head line and the newest tail).
 */
export function panelLines(rows, kit, { max = MAX_LINES } = {}) {
 // The interrupt key as panels draw their hint strips (`⎋` for Escape by default).
 const esc = escapeRe(kit.kbdGlyph(kit.interruptKbd()));
 const cancel = new RegExp(`${esc} cancel (/\\S+)`), dismiss = new RegExp(`(?: · )?${esc} dismiss`);
 const lines = rows.map(raw => {
  const line = Bun.stripANSI(raw).trimEnd(), hinted = line.replace(cancel, 'Stop cancels $1').replace(dismiss, '');
  if (hinted === line) return line;
  const boxed = /^│(.*)│$/.exec(hinted);
  return boxed ? `│${boxed[1].trimEnd().padEnd(WIDTH - 2)}│` : hinted.trimEnd();
 });
 while (lines.length && !lines.at(-1).trim()) lines.pop();
 return lines.length > max ? [lines[0], '│ …', ...lines.slice(-(max - 2))] : lines;
}

/** Lines as a fenced plain-text block for chat output. */
export function fenced(lines) {
 const text = lines.join('\n'), longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(r => r.length));
 const fence = '`'.repeat(longest + 1);
 return `${fence}text\n${text}\n${fence}`;
}

export function tuiContext(io, kit, extra = {}) {
 const docks = new Map();
 let sink, timer, rendered = 0, dialogs = new AbortController();
 const say = (level, text) => sink ? sink.push({ level, text: String(text) }) : io.notice(level, String(text));
 const scoped = d => ({ ...d, signal: d?.signal ? AbortSignal.any([d.signal, dialogs.signal]) : dialogs.signal });
 const render = () => {
  timer = undefined; rendered = Date.now();
  for (const [key, d] of docks) {
   const lines = d.rows.length ? panelLines(d.rows, kit) : undefined, text = lines?.join('\n');
   if (d.shown === text) continue;
   d.shown = text;
   io.ui.setWidget(key, lines);
  }
 };
 // Docked panels repaint whenever a signal they read changes (a streamed rule, a checker starting): sent to the dashboard
 // at most every RENDER_MS.
 const requestRender = () => { timer ??= setTimeout(render, Math.max(0, rendered + RENDER_MS - Date.now())); };
 // One dock slot: OMP's Slot, painted inside an effect so every change repaints it; watchers run after each paint.
 const dock = name => {
  let d = docks.get(name);
  if (d) return d;
  const slot = new kit.Slot(), watchers = new Set();
  docks.set(name, d = { slot, watchers, rows: [], shown: undefined, root: undefined });
  kit.createRoot(() => kit.effect(() => {
   try {
    const occupied = slot.occupied();
    const nodes = occupied ? kit.resolveChildren(slot.view)() : [];
    d.root = nodes[0];
    d.rows = nodes.flatMap(node => kit.renderBlock(node, WIDTH, { env: kit.untrack(() => environment(kit)) }).rows);
   } catch (e) {
    d.rows = [`/${name}: the panel could not be shown (${message(e)})`];
   }
   kit.untrack(() => { requestRender(); for (const w of [...watchers]) w(); });
  }));
  return d;
 };
 const ctx = {
  // OMP 19's UI shell, as far as the hosted controllers use it: the dock's slots.
  shell: {
   dock: { slot: name => dock(name).slot },
   dismissDock: name => dock(name).slot.clear(),
  },
  get session() { return io.session; },
  get sessionManager() { return io.session.sessionManager; },
  get settings() { return io.session.settings; },
  get agent() { return io.session.agent; },
  get mcpManager() { return io.mcpManager; },
  get eventBus() { return io.buses.eventBus; },
  get subagentEventBus() { return io.buses.subagentEventBus; },

  /**
   * The dock slot `name` as the host sees it: whether a view is mounted, its root node, its current plain lines, and
   * watch(fn) (fn runs after every repaint, untracked; returns the unwatch).
   */
  docked(name) {
   const d = dock(name);
   return {
    occupied: () => kit.untrack(d.slot.occupied),
    root: () => d.root,
    lines: options => panelLines(d.rows, kit, options),
    watch(fn) { d.watchers.add(fn); return () => d.watchers.delete(fn); },
   };
  },
  /** Sends pending widget changes now (a settled panel before it is snapshotted or removed). */
  flush() { clearTimeout(timer); render(); },

  showStatus: text => say('info', text),
  showWarning: text => say('warning', text),
  showError: text => say('error', text),
  showHookSelector: (title, options, dialog) => io.ui.select(title, options, scoped(dialog)),
  showHookInput: (title, placeholder, dialog) => io.ui.input(title, placeholder, scoped(dialog)),
  showHookConfirm: (title, text, dialog) => io.ui.confirm(title, text, scoped(dialog)),
  showHookEditor: (title, prefill, dialog) => io.ui.editor(title, prefill, scoped(dialog)),
  /** Closes the dialogs this context has open (the user stopped the command). */
  cancelDialogs() { dialogs.abort(); dialogs = new AbortController(); },

  // OMP's session picker in its pick-only form (`onSelect`). The TUI's opens on this folder's sessions and Tab switches
  // to every project's (SessionManager.listAllForPicker); here a last option switches scope. Dashboard pickers list at
  // most 100 options: the newest 99 sessions of the scope (pinned first, as OMP sorts them) plus that option.
  // Like the TUI's it may be left running by its caller: the pick and onSelect are tracked and their errors shown.
  showSessionSelector(source, onSelect) {
   if (source || !onSelect) throw new Error('Only picking a saved session is available here; use the session’s ⋯ menu to switch sessions.');
   const task = (async () => {
    const sm = io.session.sessionManager, current = sm.getSessionFile();
    for (let all = false; ;) {
     const sessions = (await (all ? kit.SessionManager.listAllForPicker() : kit.SessionManager.listForPicker(sm.getCwd(), sm.getSessionDir()))).slice(0, 99);
     const labels = sessions.map(s => `${oneLine(s.title || s.firstMessage || s.id, 80)} · ${new Date(s.modified).toLocaleString()}${s.path === current ? ' (this session)' : ''}`);
     for (const [i, l] of labels.entries()) if (labels.indexOf(l) !== i) labels[i] = `${l} #${i + 1}`;
     const toggle = all ? 'This folder…' : 'All projects…';
     const empty = sessions.length ? '' : all ? 'No sessions found. ' : 'No sessions in this folder. ';
     const picked = await io.ui.select(all ? 'Select a Session to Consult (all projects)' : 'Select a Session to Consult', [
      ...sessions.map((s, i) => ({ label: labels[i], description: `${s.messageCount} messages · ${s.cwd || s.path}` })),
      { label: toggle, description: empty + (all ? 'Show only this folder’s sessions' : 'Show sessions of every project') },
     ], scoped());
     if (picked === toggle) { all = !all; continue; }
     const session = sessions[labels.indexOf(picked)];
     if (session) await onSelect(session);
     return;
    }
   })().catch(e => say('error', message(e)));
   io.track(task);
   return task;
  },
  // OMP's model picker in its select-only form: a one-off `provider/id` for the caller, the session's model unchanged.
  // Returns at once like the TUI's; the pick and the caller's onSelect run on (tracked, their errors shown).
  showModelSelector(options) {
   const selectOnly = options?.selectOnly;
   if (!selectOnly) throw new Error('Change the session’s model with the model chip under the composer.');
   const task = (async () => {
    const all = io.session.modelRegistry.getAvailable();
    let models = all;
    // Dashboard pickers list at most 100 options: a longer list is narrowed by provider first.
    if (models.length > 100) {
     const providers = [...new Set(all.map(m => m.provider))];
     if (providers.length <= 100) {
      const provider = await io.ui.select('Select a provider', providers.map(p => ({ label: p, description: `${all.filter(m => m.provider === p).length} models` })), scoped());
      if (!provider) return;
      models = all.filter(m => m.provider === provider);
     }
    }
    const picked = models.length > 100
     ? (await io.ui.input('Model (provider/id)', selectOnly.currentSelector, scoped()))?.trim()
     : await io.ui.select('Select a model', models.map(m => ({ label: `${m.provider}/${m.id}`, description: m.name && m.name !== m.id ? m.name : '' })), scoped());
    if (picked) await selectOnly.onSelect(picked);
   })().catch(e => say('error', message(e)));
   io.track(task);
  },

  // OMP 19 sends the display messages a session appends without a turn as message_start/message_end session events,
  // which the dashboard already shows: there is no transcript to rebuild here.
  rebuildChatFromMessages() {},

  /** Runs a controller step; its error messages become the thrown error, its other messages toasts. */
  async command(fn) {
   const said = [], prev = sink;
   sink = said;
   try { await fn(); } finally { sink = prev; }
   for (const m of said) if (m.level !== 'error') io.notice(m.level, m.text);
   const errors = said.filter(m => m.level === 'error');
   if (errors.length) throw new Error(errors.map(m => m.text).join('\n'));
  },
  /** Work that outlives the command's run: shown as running (with a Stop control), awaited by shutdown. */
  background(key, label, task) {
   io.emit({ type: 'command_run', key, label, active: true });
   io.track(Promise.resolve(task).catch(e => io.notice('error', `${label} failed: ${message(e)}`)).finally(() => io.emit({ type: 'command_run', key, active: false })));
  },
 };
 return Object.defineProperties(ctx, Object.getOwnPropertyDescriptors(extra));
}

const oneLine = (text, n) => { const t = String(text).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

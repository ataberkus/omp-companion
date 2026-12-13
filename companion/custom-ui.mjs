// ctx.ui.custom() for the dashboard. OMP's TUI (ExtensionUiController.showHookCustom) calls the caller's factory with
// (ui: ExtensionUiHost, theme, keybindings, done); the view it returns (pi-tui nodes, or an ExtensionRows object drawn as a
// canvas that takes raw key input through handleInput) is mounted in place of the composer, or as an overlay when
// options.overlay (the whole screen with options.fullscreen), with keyboard focus; it settles with the value passed to
// done(), an aborted options.signal rejects, and closing disposes the view. Extensions use it for their own panels, and the
// bash tool for `pty: true` commands (its PTY console).
// The companion does the same on a headless pi-tui host, set up like OMP's own `omp render`: the terminal renderer on an
// in-memory terminal (pi-tui's memoryTerminal) that never touches a TTY, sized like the dashboard's panel. Every frame it
// presents goes to the dashboard as an extension_ui_request `custom` frame (the viewport's rows, SGR styling kept),
// repeated under the same id while the view lives (nodes repaint when the signals they read change, a rows object when
// ui.requestRender() is called or after a key it handles) and withdrawn with a `cancel` frame. The dashboard's keys are
// decoded as the terminal driver decodes stdin and routed by the host to the focused node, so focus, widget keys and
// key matching behave as in a terminal. Close in the dashboard, Stop and session shutdown abort it like an aborted signal
// does in the TUI: the view is disposed and the promise rejects with an AbortError.
import { randomUUID } from 'node:crypto';

// The terminal a view starts with until the dashboard reports its panel's size, and the sizes a panel may take.
const COLUMNS = 100, ROWS = 30;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v)));
const panelSize = ({ columns, rows }) => ({ columns: clamp(columns, 20, 300), rows: clamp(rows, 5, 100) });

export async function loadCustomUI({ at, pkg }) {
 const [tui, { memoryTerminal }, { decodeInput }, { currentTheme }, { KeybindingsManager }, output, { extensionOverlay }] = await Promise.all([
  pkg('@oh-my-pi/pi-tui'), pkg('@oh-my-pi/pi-tui/testing/memory-terminal'), pkg('@oh-my-pi/pi-tui/driver/input/decoder'),
  pkg('@oh-my-pi/pi-tui/theme/runtime'), at('config/keybindings/keybindings.ts'), at('ui/extensions/render-output.tsx'),
  at('modes/controllers/extension-ui-blocks.tsx'),
 ]);
 // Every terminal look OMP registers (the PTY console's, dialogs' and panels' painters). OMP's shell loads them when its
 // terminal renderer first starts; the companion when its first view opens, so sessions that never open one skip them.
 let styles;
 const loadStyles = () => styles ??= at('ui/styles/index.ts').catch(e => { styles = undefined; throw e; });
 return {
  signal: tui.signal, createSurface: tui.createSurface, startHost: tui.startHost, memoryTerminal, decodeInput, currentTheme,
  KeybindingsManager, extensionOutput: output.extensionOutput, isExtensionRows: output.isExtensionRows, singleNode: output.singleNode,
  extensionOverlay, loadStyles,
 };
}

// A painted row as the dashboard shows it: SGR (colors, bold, inverse) kept; every other escape and control character dropped.
const ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[P_^X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]|[\x00-\x08\x0a-\x1a\x1c-\x1f\x7f]/g;
const SGR = /^\x1b\[[0-9;:]*m$/;
const row = r => String(r).replace(ESCAPE, m => SGR.test(m) ? m : '').replace(/\t/g, '  ');
const blank = r => !r.replace(/\x1b\[[0-9;:]*m/g, '').trim();
function rows(viewport) {
 const out = viewport.map(row);
 let a = 0, b = out.length;
 while (a < b && blank(out[a])) a++;
 while (b > a && blank(out[b - 1])) b--;
 return out.slice(a, b);
}
const abortError = reason => reason ?? new DOMException('Dialog aborted', 'AbortError');
const message = e => e instanceof Error ? e.message : String(e);

/** The session's custom() surface; `emit` sends frames to the dashboard, `theme()` is OMP's current ExtensionTheme. */
export function customUI(kit, theme, emit) {
 const { signal, createSurface, startHost, memoryTerminal, decodeInput, currentTheme, KeybindingsManager, extensionOutput, isExtensionRows, singleNode, extensionOverlay, loadStyles } = kit;
 const open = new Map();
 // The size the dashboard last reported: the next panel opens at it.
 let size = { columns: COLUMNS, rows: ROWS };
 // OMP shows a view's render failure as a warning (ExtensionUiController#reportRenderError).
 const warn = e => emit({ type: 'extension_ui_request', id: randomUUID(), method: 'notify', message: `Extension custom view failed to render: ${message(e)}`, notifyType: 'warning' });
 return {
  show(factory, options) {
   const { promise, resolve, reject } = Promise.withResolvers();
   const abort = options?.signal;
   if (abort?.aborted) { reject(abortError(abort.reason)); return promise; }
   const id = randomUUID(), revision = signal(0), panel = signal({ ...size });
   const term = memoryTerminal({ columns: size.columns, rows: size.rows });
   // Keys the dashboard sends before the host started wait for it, in order.
   const queued = [];
   let output, surface, host, closed = false, shown;
   const finish = settle => {
    if (closed) return;
    closed = true; open.delete(id);
    abort?.removeEventListener('abort', onAbort);
    try {
     // The view (and a rows object's dispose) lives in the surface; settled while the factory ran, it never mounted.
     if (host) host.stop().catch(e => console.error('Custom view host failed to stop:', e));
     if (surface) surface.dispose();
     else if (isExtensionRows(output)) output.dispose?.();
    } finally { emit({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: id }); settle(); }
   };
   const fail = e => finish(() => reject(e));
   const onAbort = () => fail(abortError(abort.reason));
   const done = result => finish(() => resolve(result));
   abort?.addEventListener('abort', onAbort, { once: true });
   const deliver = keys => {
    for (const key of keys) {
     // A key can finish the view (done()); the rest of the batch has nothing left to reach.
     if (closed) return;
     if (typeof key === 'string' && key) for (const event of decodeInput(key)) if (!closed) host.dispatch(event);
    }
    // Paint now, so the reply to this input already shows its effect; later changes arrive with the next frames.
    if (!closed) host.presentNow();
   };
   open.set(id, {
    fail,
    input: keys => host ? deliver(keys) : queued.push(...keys),
    resize(next) {
     const now = panel.peek();
     if (next.columns === now.columns && next.rows === now.rows) return;
     panel.set({ ...next });
     term.resize(next.columns, next.rows);
     host?.presentNow();
    },
   });
   // What the factory gets in place of OMP's shell: the panel's size, a repaint for rows objects, and no terminal to hand
   // over (the dashboard keeps drawing the panel while `run` runs).
   const ui = {
    requestRender: () => revision.set(revision.peek() + 1),
    size: () => panel(),
    suspend: run => Promise.try(run),
   };
   Promise.try(() => factory(ui, theme(), KeybindingsManager.inMemory(), done))
    .then(async out => {
     output = out;
     if (closed) { if (isExtensionRows(out)) out.dispose?.(); return; }
     await loadStyles();
     if (closed) { if (isExtensionRows(out)) out.dispose?.(); return; }
     let view;
     surface = createSurface(() => {
      view = singleNode(extensionOutput(out, { revision, input: true, onError: warn }) ?? []);
      return options?.overlay ? { layer: extensionOverlay(view, options.fullscreen === true, false) } : { dock: view };
     });
     surface.focus(view);
     // The dashboard's keys reach the view through host.dispatch; what the in-memory terminal itself feeds the driver
     // (its replies to the driver's probes: a late cursor report decodes as F3) is no input of the user's.
     const started = await startHost({ surface, theme: currentTheme, native: false, driver: term.options, intercept: () => true });
     if (closed) { started.stop().catch(e => console.error('Custom view host failed to stop:', e)); return; }
     host = started;
     host.onFrame(frame => {
      if (closed) return;
      const lines = rows(frame.viewport), key = lines.join('\n');
      if (key === shown) return;
      shown = key;
      emit({ type: 'extension_ui_request', id, method: 'custom', lines });
     });
     // As in OMP, closing the overlay through its handle removes the view without settling the promise.
     if (options?.overlay) options.onHandle?.({
      get closed() { return closed; },
      close: () => finish(() => {}),
      isFocused: () => !closed && surface.focused() !== null,
     });
     host.requestFrame();
     if (queued.length) deliver(queued.splice(0));
     else host.presentNow();
    })
    .catch(fail);
   return promise;
  },
  has: id => open.has(id),
  /**
   * Dashboard input for an open view: `{ input }` is terminal input, one key (or bracketed paste) per string, as the
   * terminal driver splits stdin; `{ resize: { columns, rows } }` is the panel's size in cells, applied like a terminal
   * resize (the view re-renders at the new size, ui.size() follows it, the bash PTY with it); `{ cancelled }` closes it.
   */
  reply(id, r) {
   const c = open.get(id);
   if (!c) return;
   if (r.cancelled) { c.fail(abortError()); return; }
   if (r.resize) { size = panelSize(r.resize); c.resize(size); return; }
   c.input([].concat(r.input ?? []));
  },
  /** Stop and shutdown: every open view is closed as an aborted signal would close it. */
  closeAll(reason) { for (const c of [...open.values()]) c.fail(abortError(reason ? new DOMException(reason, 'AbortError') : undefined)); },
 };
}

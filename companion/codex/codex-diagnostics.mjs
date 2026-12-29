// Codex's configuration warnings, gathered for a moment and shown as one card.
import { codexConfigFile, codexDiagGroups, codexDiagSummary } from './codex-cli.mjs';

// Causes already told in this companion run (codexDiagnostic keys, or a warning's text): every session reads the same
// config.toml, so a new session, a restart or a resume does not tell them again; the session's header keeps them listed.
export const DIAG_SHOWN = new Set();
// Codex reports its startup diagnostics as a burst of notifications: they are gathered for this long, then told as one.
const DIAG_SETTLE_MS = 1500;

export class CodexDiagnostics {
 #session;
 found = new Map();
 #timer = null;
 constructor(session) { this.#session = session; }


 // ── startup diagnostics ────────────────────────────────────────────────────────────────────────────────────────────
 add(item) {
  if (!item) return;
  this.found.set(item.key, item);
  this.flushSoon();
 }
 flushSoon() {
  clearTimeout(this.#timer);
  this.#timer = setTimeout(() => this.#flush(), DIAG_SETTLE_MS);
  this.#timer.unref?.();
 }
 // The session's list (its header's "Codex config" indicator), and one warning for the causes this companion run has not
 // told yet: a toast and a phone banner, kept out of the transcript.
 #flush() {
  this.#timer = null;
  if (this.#session._closed) return;
  const items = [...this.found.values()];
  const groups = codexDiagGroups(items);
  this.#session._emit({ type: 'codex_diag', count: items.length, groups, config: codexConfigFile(), summary: codexDiagSummary(groups) });
  const fresh = items.filter(i => !DIAG_SHOWN.has(i.key));
  if (!fresh.length) return;
  for (const i of fresh) DIAG_SHOWN.add(i.key);
  this.#session._emit({ type: 'notice', level: 'warning', kind: 'codex-config', chat: false, message: codexDiagSummary(codexDiagGroups(fresh)) });
 }
}

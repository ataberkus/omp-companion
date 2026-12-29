// Warnings about OMP and Codex configuration.
import { plural } from '../activity/format.js';
import { askConfirmation, closeModal, modal } from '../app/services.js';
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { toast } from '../ui/toast.js';

// The header's "OMP config: N warnings": what OMP reports wrong with its own configuration (its terminal UI's header).
export const ompWarnPill = s => s._configWarnings?.length ? `<button type="button" class="btn-reset pill warn" data-act="ompWarnings" aria-haspopup="dialog" title="Problems in your OMP configuration">OMP config: ${plural(s._configWarnings.length, '1 warning', 'warnings')}</button>` : '';
export function openOmpWarnings(id) {
  const list = S.store?.sessions.find(x => x.id === id)?._configWarnings;
  if (!list?.length) { toast('OMP reports no config problems for this session.'); return; }
  modal(`OMP config: ${plural(list.length, '1 warning', 'warnings')}`, `<div class="cdiag"><p>OMP keeps running: these come from your own OMP configuration, not from this session.</p>${list.map(w => `<section class="cdiag-group"><p>${esc(w)}</p></section>`).join('')}<p class="muted">Fix them in Settings or in OMP's config files; sessions started afterwards use the change.</p></div>`);
}
// Card texts an older companion wrote for each Codex config diagnostic (before they were grouped and kept out of the chat).
export const LEGACY_CODEX_DIAG = /^(?:Codex: Ignoring malformed agent role definition|MCP server \S+ did not start)/;
// The header's "Codex config: N warnings": Codex's startup diagnostics for this session (codex-runner.mjs), on demand.
export const codexDiagPill = s => {
  const d = s._codexDiag;
  if (!d?.count) return '';
  return `<button type="button" class="btn-reset pill warn" data-act="codexDiag" aria-haspopup="dialog" title="${esc(d.summary || 'Problems in your Codex config')}">Codex config: ${d.count === 1 ? '1 warning' : d.count + ' warnings'}</button>`;
};
function codexDiagHtml(d) {
  const fileRow = (label, p, file) => p ? `<div class="cdiag-file"><span class="muted">${label}</span><code title="${esc(p)}">${esc(p)}</code><span class="cdiag-acts"><button type="button" class="btn sm ghost" data-copy-text="${esc(p)}" aria-label="Copy ${esc(p)}">Copy</button>${file ? `<button type="button" class="btn sm ghost" data-open-file="${esc(p)}" aria-label="Open ${esc(p)}">Open</button>` : ''}</span></div>` : '';
  const group = g => `<section class="cdiag-group"><h3>${esc(g.title)}</h3>${g.detail ? `<p class="muted">${esc(g.detail)}</p>` : ''}`
    + (g.names?.length ? `<p class="cdiag-names">${g.names.map(n => `<code>${esc(n)}</code>`).join(' ')}</p>` : '')
    + (g.kind === 'roles' ? fileRow('Agents folder', g.path, false) : '')
    + (g.kind === 'mcp' ? `<div class="cdiag-acts"><button type="button" class="btn sm" data-act="codexDiagMcp">Manage Codex MCP servers</button><button type="button" class="btn sm ghost" data-act="codexDiagRemove" data-name="${esc(g.name)}">Remove ${esc(g.name)}</button></div>` : '')
    + '</section>';
  return `<div class="cdiag"><p>Codex started without these and keeps running: they come from your own Codex setup, not from this session.</p>${fileRow('Config file', d.config, true)}${(d.groups || []).map(group).join('')}<p class="muted">Changes apply to Codex sessions started after them.</p></div>`;
}
export function openCodexDiag(id) {
  const s = S.store?.sessions.find(x => x.id === id);
  if (!s?._codexDiag?.count) { toast('Codex reported no config problems for this session.'); return; }
  modal(`Codex config: ${s._codexDiag.count === 1 ? '1 warning' : s._codexDiag.count + ' warnings'}`, codexDiagHtml(s._codexDiag));
}
export async function removeCodexMcpFromDiag(name) {
  if (!await askConfirmation(`Remove the MCP server ${name} from Codex CLI? Every Codex session, in the panel or a terminal, stops loading it.`)) return;
  try { S.codexMcp = await api('/codex/mcp', { action: 'remove', name }, { timeout: 100000 }); closeModal(); toast(`Removed MCP server ${name}. Codex sessions started from now on no longer load it.`); }
  catch (e) { toast(e.message, 'err'); }
}

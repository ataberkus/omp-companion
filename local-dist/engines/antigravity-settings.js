// Settings › Antigravity.
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { AGY_EFFORTS, AGY_MODEL_RE, AGY_MODES, agyEffortOf } from './labels.js';
import { loadAgy } from './status.js';
import { current } from '../sessions/model.js';
import { matchesQuery, renderSettings, rowShown, settingsQuery } from '../settings/page.js';
import { toast } from '../ui/toast.js';

export function agySection() {
  const q = settingsQuery(), a = S.agy, p = a?.prefs || {};
  if (!a) { loadAgy(); return !q.length || matchesQuery('antigravity cli agy third engine', q) ? '<section class="set-group" id="sg-agy"><h2>Antigravity CLI <small>third engine</small></h2><div class="working"><span class="spinner"></span> Looking for the Antigravity CLI…</div></section>' : ''; }
  const row = (id, name, desc, ctl, keys = '', opts = {}) => rowShown(`agy antigravity ${name} ${opts.text ?? desc} ${keys}`, opts.changed) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="ag-${id}-name">${name}</div><div class="set-desc">${desc}</div></div><div class="set-ctl">${ctl}</div></div>` : '';
  const login = a.login ? (a.login.loggedIn ? 'Signed in' + (a.login.account ? ' · ' + esc(a.login.account) : '') + (a.login.method ? ' · ' + esc(a.login.method) : '') : 'Not signed in. Run <code>agy</code> once in a terminal to sign in.') : 'Unknown';
  const mcpList = S.agyMcp?.servers || null, last = a.mcp;
  const mcp = mcpList ? (mcpList.length ? '<ul class="claude-mcp">' + mcpList.map(m => `<li><span class="dot ${m.ok ? 'done' : 'error'}" aria-hidden="true"></span><b>${esc(m.name)}</b> <span class="muted" title="${esc(m.target || '')}">${esc(m.status || '')}</span></li>`).join('') + '</ul>' : 'No MCP servers are configured for Antigravity CLI.')
    : Array.isArray(last) && last.length ? '<ul class="claude-mcp">' + last.map(m => `<li><span class="dot ${m.ok ? 'done' : 'error'}" aria-hidden="true"></span><b>${esc(m.name)}</b> <span class="muted" title="${esc(m.target || '')}">${esc(m.status || '')}</span></li>`).join('') + '</ul>'
    : last?.servers?.length ? `Loaded by <i>${esc(last.title || 'the last Antigravity CLI session')}</i>: ${last.servers.map(m => `<span class="tag">${esc(m.name)}${m.status && m.status !== 'connected' ? ' · ' + esc(m.status) : ''}</span>`).join(' ')}`
    : 'Which MCP servers an Antigravity CLI session loads (agy mcp list).';
  const mcpNames = 'Which MCP servers an Antigravity CLI session loads. ' + (mcpList || (Array.isArray(last) ? last : last?.servers) || []).map(m => m.name + ' ' + (m.status || '')).join(' ');
  const models = a.models || [];
  const rows = [
    row('cli', 'Antigravity CLI', a.found ? `<code class="ellipsis" title="${esc(a.path || '')}">${esc(a.path || '')}</code>${a.version ? ' · ' + esc(a.version) : ''}` : 'Antigravity CLI (<code>agy</code>) not found. Install it, then press Re-check.', '<button class="btn sm" data-act="agyRecheck">Re-check</button>', 'cli version path re-check recheck install binary agy', { changed: false }),
    row('login', 'Sign in', login, '', 'login signed account method', { changed: false }),
    row('engine', 'Default engine', 'The engine New session starts with until you pick another there (it remembers your last pick).', `<select data-agypref="defaultEngine" aria-labelledby="ag-engine-name"><option value="omp" ${p.defaultEngine === 'omp' || !p.defaultEngine ? 'selected' : ''}>OMP</option><option value="claude" ${p.defaultEngine === 'claude' ? 'selected' : ''}>Claude Code</option><option value="agy" ${p.defaultEngine === 'agy' ? 'selected' : ''}>Antigravity CLI</option><option value="codex" ${p.defaultEngine === 'codex' ? 'selected' : ''}>Codex CLI</option></select>`, 'engine default omp claude agy antigravity new session', { changed: p.defaultEngine === 'agy' || p.defaultEngine === 'claude' }),
    row('model', 'Default model', 'Antigravity model id for new Antigravity CLI sessions.', `<input data-agypref="model" aria-labelledby="ag-model-name" list="agyModels" value="${esc(p.model || 'gemini-4-carbon')}" spellcheck="false" autocomplete="off" maxlength="80"><datalist id="agyModels">${models.map(m => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`).join('')}</datalist>`, 'model gemini claude gpt', { changed: p.model && p.model !== 'gemini-4-carbon' }),
    row('effort', 'Default effort', 'Reasoning effort for sessions that have not picked one in their model menu.', `<select data-agypref="effort" aria-labelledby="ag-effort-name"><option value="" ${agyEffortOf(p.effort) ? '' : 'selected'}>Antigravity’s default</option>${AGY_EFFORTS.map(e => `<option value="${e}" ${agyEffortOf(p.effort) === e ? 'selected' : ''}>${e}</option>`).join('')}</select>`, 'effort reasoning thinking ' + AGY_EFFORTS.join(' '), { changed: !!p.effort }),
    row('mode', 'Default permission mode', 'What Antigravity CLI may do without asking. Launch options’ tool approvals win for a session that sets them; Shift+Tab in a session’s composer cycles it.', `<select data-agypref="permissionMode" aria-labelledby="ag-mode-name"><option value="" ${!p.permissionMode ? 'selected' : ''}>Follow tool approvals (accept edits)</option>${AGY_MODES.map(([m, l]) => `<option value="${m}" ${p.permissionMode === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'permission mode approvals ' + AGY_MODES.flat().join(' '), { changed: !!p.permissionMode }),
    row('mcp', 'MCP servers', mcp, `<button class="btn sm" data-act="agyMcp" ${S.agyMcp?.loading || !a.found ? 'disabled' : ''}>${S.agyMcp?.loading ? 'Checking…' : 'Check servers'}</button>`, 'mcp servers agy mcp list check status', { text: mcpNames }),
  ].join('');
  if (!rows) return '';
  return `<section class="set-group" id="sg-agy"><h2>Antigravity CLI <small>third engine · <code>agy</code> CLI</small></h2>${rows}</section>`;
}
export async function saveAgyPref(key, value) {
  if (key === 'model' && !AGY_MODEL_RE.test(value)) { toast('Invalid Antigravity model id.', 'err'); renderSettings(); return; }
  try { const p = await api('/agy/prefs', { [key]: value }); S.agy = { ...S.agy, prefs: p }; if (S.claude?.prefs && key === 'defaultEngine') S.claude.prefs.defaultEngine = p.defaultEngine; toast('Saved Antigravity CLI settings'); }
  catch (e) { toast(e.message, 'err'); }
  renderSettings();
}
export async function checkAgyMcp() {
  S.agyMcp = { ...S.agyMcp, loading: true }; renderSettings();
  try { S.agyMcp = await api('/agy/mcp', undefined, { timeout: 100000 }); } catch (e) { S.agyMcp = null; toast(e.message, 'err'); }
  if (current().kind === 'settings') renderSettings();
}

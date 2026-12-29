// Settings › Codex.
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { CODEX_EFFORTS, CODEX_MODEL_RE, CODEX_MODES, codexEffortOf, codexModelLabel } from './labels.js';
import { loadCodex } from './status.js';
import { current } from '../sessions/model.js';
import { matchesQuery, renderSettings, rowShown, settingsQuery } from '../settings/page.js';
import { toast } from '../ui/toast.js';

// Settings › Codex CLI: the panel's defaults for new Codex sessions (store.codex), the CLI itself, and Codex's own
// config.toml (shared with `codex` in a terminal), written through Codex's own writer with a backup; a file changed
// underneath since it was read is refused (409) and read again.
const CODEX_CFG = [
  ['model', 'Model', 'The model Codex uses when a session has not picked one (top-level model).', 'text'],
  ['model_reasoning_effort', 'Reasoning effort', 'Codex’s own default effort.', ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']],
  ['model_reasoning_summary', 'Reasoning summaries', 'How much of its reasoning Codex summarizes into the transcript.', ['auto', 'concise', 'detailed', 'none']],
  ['model_verbosity', 'Verbosity', 'How long Codex’s replies run (models that take it).', ['low', 'medium', 'high']],
  ['approval_policy', 'Approval policy', 'In a terminal: when Codex asks before running a command. Panel sessions follow their mode (Ask, Auto, Plan, Full access).', ['untrusted', 'on-request', 'on-failure', 'never']],
  ['sandbox_mode', 'Sandbox', 'In a terminal: what commands may touch. Panel sessions follow their mode.', ['read-only', 'workspace-write', 'danger-full-access']],
  ['sandbox_workspace_write.network_access', 'Network in the sandbox', 'Whether sandboxed commands may use the network (panel sessions too).', 'bool'],
  ['web_search', 'Web search', 'Codex’s web search tool.', ['disabled', 'cached', 'live']],
  ['tools.view_image', 'View images', 'Whether Codex may look at image files in the workspace.', 'bool'],
  ['hide_agent_reasoning', 'Hide reasoning', 'Leaves reasoning out of Codex’s event stream (the panel shows none then).', 'bool'],
  ['show_raw_agent_reasoning', 'Raw reasoning', 'Shows the model’s raw reasoning where it provides one.', 'bool'],
  ['file_opener', 'File links open in', 'The editor Codex links cited files to.', ['vscode', 'vscode-insiders', 'windsurf', 'cursor', 'none']],
];
export function codexSection() {
  const q = settingsQuery(), c = S.codex, p = c?.prefs || {};
  if (!c) { loadCodex(); return !q.length || matchesQuery('codex cli openai fourth engine', q) ? '<section class="set-group" id="sg-codex"><h2>Codex CLI <small>fourth engine</small></h2><div class="working"><span class="spinner"></span> Looking for the Codex CLI…</div></section>' : ''; }
  const row = (id, name, desc, ctl, keys = '', opts = {}) => rowShown(`codex openai ${name} ${opts.text ?? desc} ${keys}`, opts.changed) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="cx-${id}-name">${name}</div><div class="set-desc">${desc}</div></div><div class="set-ctl">${ctl}</div></div>` : '';
  const lg = c.login || {};
  const login = !c.found ? 'Unknown: the Codex CLI was not found.' : lg.loggedIn ? 'Signed in' + (lg.method ? ' with ' + esc(lg.method) : '') + (lg.plan ? ' · ' + esc(lg.plan) + ' plan' : '') + (lg.account ? ' · ' + esc(lg.account) : '') : lg.loggedIn === false ? 'Not signed in. Run <code>codex login</code> in a terminal, then press Re-check.' : 'Could not confirm: ' + esc(lg.error || 'codex login status did not answer');
  const mcpList = S.codexMcp?.servers || (Array.isArray(c.mcp) ? c.mcp : null);
  const mcp = (mcpList?.length ? '<ul class="claude-mcp">' + mcpList.map(m => `<li><span class="dot ${m.ok ? 'done' : 'error'}" aria-hidden="true"></span><b>${esc(m.name)}</b> <span class="muted" title="${esc(m.target || '')}">${esc(m.type ? m.type + ' · ' : '')}${esc(m.status || '')}${m.auth && m.auth !== 'unsupported' ? ' · ' + esc(m.auth) : ''}</span> <button type="button" class="btn-reset link" data-act="codexMcpRemove" data-name="${esc(m.name)}" aria-label="Remove MCP server ${esc(m.name)}">Remove</button></li>`).join('') + '</ul>' : 'No MCP servers are configured for Codex CLI.')
    + `<form class="codex-mcp-add" id="codexMcpAdd"><input name="name" aria-label="Server name" placeholder="Name" maxlength="64" pattern="[A-Za-z0-9][\\w.\\-]{0,63}" required spellcheck="false" autocomplete="off"><input name="target" aria-label="Command or URL" placeholder="npx -y @scope/server  or  https://…/mcp" maxlength="1000" required spellcheck="false" autocomplete="off"><button class="btn sm" type="submit" ${!c.found || S.codexMcp?.loading ? 'disabled' : ''}>Add</button></form>`;
  const mcpNames = 'Which MCP servers a Codex CLI session loads. ' + (mcpList || []).map(m => m.name + ' ' + (m.status || '')).join(' ');
  const models = c.models || [], cfg = S.codexCfg || c.config || {}, vals = cfg.values || {}, eff = cfg.effective || {};
  const cfgRow = ([key, name, desc, kind]) => {
    const set = Object.hasOwn(vals, key), cur = set ? vals[key] : undefined, shown = eff[key];
    const def = shown !== undefined && !set ? ` (${String(shown)})` : '';
    const id = 'cfg-' + key.replace(/\W/g, '-'), lab = `aria-labelledby="cx-${id}-name"`, busy = S.codexCfgBusy ? 'disabled' : '';
    let ctl;
    if (kind === 'text') ctl = `<input data-codexcfg="${esc(key)}" ${lab} list="codexModels" value="${esc(set ? String(cur) : '')}" placeholder="${esc(shown !== undefined ? String(shown) : 'Codex default')}" spellcheck="false" autocomplete="off" maxlength="120" ${busy}>`;
    else { const opts = kind === 'bool' ? [['true', 'On'], ['false', 'Off']] : kind.map(v => [v, v]);
      ctl = `<select data-codexcfg="${esc(key)}" data-kind="${kind === 'bool' ? 'bool' : 'str'}" ${lab} ${busy}><option value="" ${set ? '' : 'selected'}>Codex default${esc(def)}</option>${opts.map(([v, l]) => `<option value="${v}" ${set && String(cur) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`; }
    const reset = set ? `<button type="button" class="btn sm ghost" data-act="codexCfgReset" data-key="${esc(key)}" title="Remove ${esc(key)} from config.toml: Codex’s default applies" ${busy}>Reset</button>` : '';
    return row(id, name, `${desc} <code>${esc(key)}</code>`, ctl + reset, 'config.toml config toml ' + key, { changed: set });
  };
  const rows = [
    row('cli', 'Codex CLI', c.found ? `<code class="ellipsis" title="${esc(c.path || '')}">${esc(c.path || '')}</code>${c.version ? ' · ' + esc(c.version) : ''}${c.outdated ? ` · <b>too old</b>: needs ${esc(c.minVersion || '')} or newer (<code>codex update</code>)` : ''}` : 'Codex CLI (<code>codex</code>) not found on PATH or in the usual install folders. Install it (<code>npm install -g @openai/codex</code>) or set CODEX_BIN, then press Re-check.', '<button class="btn sm" data-act="codexRecheck">Re-check</button>', 'cli version path re-check recheck install binary update codex_bin', { changed: false }),
    row('login', 'Sign in', login, '', 'login signed account plan chatgpt api key', { changed: false }),
    row('home', 'Codex home', `<code class="ellipsis" title="${esc(c.home || '')}">${esc(c.home || '~/.codex')}</code> · sessions, config.toml and auth (CODEX_HOME)`, '', 'home codex_home folder sessions', { changed: false }),
    row('engine', 'Default engine', 'The engine New session starts with until you pick another there (it remembers your last pick).', `<select data-codexpref="defaultEngine" aria-labelledby="cx-engine-name"><option value="omp" ${p.defaultEngine === 'omp' || !p.defaultEngine ? 'selected' : ''}>OMP</option><option value="claude" ${p.defaultEngine === 'claude' ? 'selected' : ''}>Claude Code</option><option value="agy" ${p.defaultEngine === 'agy' ? 'selected' : ''}>Antigravity CLI</option><option value="codex" ${p.defaultEngine === 'codex' ? 'selected' : ''}>Codex CLI</option></select>`, 'engine default omp claude agy codex new session', { changed: p.defaultEngine && p.defaultEngine !== 'omp' }),
    row('model', 'Default model', 'The model new Codex CLI sessions start on. Empty: Codex’s own default (config.toml’s model, else the account’s).', `<input data-codexpref="model" aria-labelledby="cx-model-name" list="codexModels" value="${esc(p.model || '')}" placeholder="${esc(codexModelLabel(''))}" spellcheck="false" autocomplete="off" maxlength="120"><datalist id="codexModels">${models.map(m => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`).join('')}</datalist>`, 'model gpt ' + models.map(m => m.id).join(' '), { changed: !!p.model }),
    row('effort', 'Default effort', 'Reasoning effort for sessions that have not picked one in their model menu; a level a model does not take becomes the nearest it does.', `<select data-codexpref="effort" aria-labelledby="cx-effort-name"><option value="" ${codexEffortOf(p.effort) ? '' : 'selected'}>Codex’s default</option>${CODEX_EFFORTS.map(e => `<option value="${e}" ${codexEffortOf(p.effort) === e ? 'selected' : ''}>${e}</option>`).join('')}</select>`, 'effort reasoning thinking ' + CODEX_EFFORTS.join(' '), { changed: !!p.effort }),
    row('mode', 'Default mode', 'What Codex may do without asking: its approval policy and sandbox. Launch options’ tool approvals win for a session that sets them; Shift+Tab in a session’s composer cycles it.', `<select data-codexpref="permissionMode" aria-labelledby="cx-mode-name"><option value="" ${!p.permissionMode ? 'selected' : ''}>Follow tool approvals (Auto)</option>${CODEX_MODES.map(([m, l, tip]) => `<option value="${m}" title="${esc(tip)}" ${p.permissionMode === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'permission mode approvals sandbox ' + CODEX_MODES.flat().join(' '), { changed: !!p.permissionMode }),
    row('mcp', 'MCP servers', mcp, `<button class="btn sm" data-act="codexMcp" ${S.codexMcp?.loading || !c.found ? 'disabled' : ''}>${S.codexMcp?.loading ? 'Checking…' : 'Check servers'}</button>`, 'mcp servers codex mcp list add remove', { text: mcpNames }),
  ].join('');
  const cfgRows = c.found ? CODEX_CFG.map(cfgRow).join('') : '';
  const cfgHead = cfgRows ? `<h3 class="set-sub">config.toml <small class="muted"><code class="ellipsis" title="${esc(cfg.file || '')}">${esc(cfg.file || '')}</code>${cfg.exists === false ? ' · not created yet' : ''} · shared with <code>codex</code> in a terminal; each change keeps a copy as config.toml.omp-backup</small></h3>${cfg.invalid ? `<div class="msg err" role="alert">${esc(cfg.invalid)}</div>` : ''}${cfg.note ? `<p class="muted">${esc(cfg.note)}</p>` : ''}` : '';
  if (!rows && !cfgRows) return '';
  return `<section class="set-group" id="sg-codex"><h2>Codex CLI <small>fourth engine · <code>codex</code> CLI</small></h2>${rows}${cfgHead}${cfgRows}</section>`;
}
export async function saveCodexPref(key, value) {
  if (key === 'model' && value && !CODEX_MODEL_RE.test(value)) { toast('Invalid Codex model id.', 'err'); renderSettings(); return; }
  try { const p = await api('/codex/prefs', { [key]: value }); S.codex = { ...S.codex, prefs: p }; if (key === 'defaultEngine') { if (S.claude?.prefs) S.claude.prefs.defaultEngine = p.defaultEngine; if (S.agy?.prefs) S.agy.prefs.defaultEngine = p.defaultEngine; } toast('Saved Codex CLI settings'); }
  catch (e) { toast(e.message, 'err'); }
  renderSettings();
}
// One config.toml key: a value, or null to remove it (Codex's default). Refused when the file changed since it was read.
export async function saveCodexConfig(key, value) {
  const cfg = S.codexCfg || S.codex?.config;
  if (!cfg?.base && cfg?.base !== '') { toast('Reload Settings: config.toml was not read yet.', 'err'); return; }
  if (key === 'model' && value !== null && !CODEX_MODEL_RE.test(value)) { toast('Invalid model id.', 'err'); renderSettings(); return; }
  S.codexCfgBusy = true; renderSettings();
  try { S.codexCfg = await api('/codex/settings', { base: cfg.base, set: { [key]: value } }, { timeout: 30000 }); toast(value === null ? `Reset ${key} to Codex’s default` : `Saved ${key} in config.toml`); }
  catch (e) { toast(e.message, 'err'); if (/changed since/i.test(e.message)) S.codexCfg = await api('/codex/settings').catch(() => S.codexCfg); }
  finally { S.codexCfgBusy = false; if (current().kind === 'settings') renderSettings(); }
}
export async function checkCodexMcp() {
  S.codexMcp = { ...S.codexMcp, loading: true }; renderSettings();
  try { S.codexMcp = await api('/codex/mcp', undefined, { timeout: 100000 }); } catch (e) { S.codexMcp = null; toast(e.message, 'err'); }
  if (current().kind === 'settings') renderSettings();
}
export async function codexMcpChange(body) {
  S.codexMcp = { ...S.codexMcp, loading: true }; renderSettings();
  try { S.codexMcp = await api('/codex/mcp', body, { timeout: 100000 }); toast(body.action === 'add' ? `Added MCP server ${body.name}` : `Removed MCP server ${body.name}`); }
  catch (e) { S.codexMcp = { ...S.codexMcp, loading: false }; toast(e.message, 'err'); }
  if (current().kind === 'settings') renderSettings();
}

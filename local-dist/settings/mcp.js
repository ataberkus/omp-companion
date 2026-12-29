// Settings › MCP servers.
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { current } from '../sessions/model.js';
import { renderSettings, setId, settingsQuery } from './page.js';
import { toast } from '../ui/toast.js';

// A server is keyed by project id (empty for user-level configs) and name: a project can define a name the user config has too.
const mcpKey = x => `${x.project?.id || ''}|${x.name}`;
export function mcpSection() {
  const m = S.set.mcp;
  let inner;
  if (!m) inner = S.set.mcpError ? `<div class="msg system err"><div class="bubble">${esc(S.set.mcpError)}</div></div>` : '<div class="working"><span class="spinner"></span> Reading OMP MCP servers…</div>';
  else if (!m.servers.length) inner = `<div class="history-note"><span>No MCP servers configured. Add one with <code>/mcp add</code> in a session, or in <code>${esc(m.userFile || '~/.omp/agent/mcp.json')}</code> or a project's <code>.mcp.json</code>.</span></div>`;
  else {
    const q = settingsQuery();
    const match = x => !q.length || q.every(w => [x.name, x.command, ...(x.args || []), x.url, x.source.path, x.source.providerName, x.project?.name].filter(Boolean).join(' ').toLowerCase().includes(w));
    const groups = new Map();
    for (const x of m.servers.filter(match)) { const g = x.project ? `Project ${x.project.name}` : 'User'; (groups.get(g) || groups.set(g, []).get(g)).push(x); }
    inner = [...groups].map(([g, list]) => `<div class="section-label" style="margin-top:10px">${esc(g)}</div>${list.map(x => mcpRow(x, m)).join('')}`).join('') || '<div class="history-note">No MCP servers match.</div>';
    if (!m.projectConfig && m.servers.some(x => x.project)) inner = '<p class="set-desc"><code>mcp.enableProjectConfig</code> is off, so OMP does not load the project servers below.</p>' + inner;
  }
  const warn = m?.warnings?.length ? `<div class="set-desc">${m.warnings.map(w => esc(w)).join('<br>')}</div>` : '';
  return `<section class="set-group" id="sg-mcp-servers"><h2>MCP servers</h2><p class="set-desc">Servers OMP finds in its own <code>mcp.json</code> files, a project's <code>.mcp.json</code> and configs of other tools it imports. Each shows the file it comes from. Switching one off or on writes that file when it is OMP's own (<code>mcp.json</code>, <code>.omp/mcp.json</code>, <code>.mcp.json</code>); for another tool's file it goes to the <code>disabledServers</code> / <code>enabledServers</code> lists in the user <code>mcp.json</code>. Changes apply to new or restarted sessions.</p>${warn}${inner}</section>`;
}
function mcpRow(x, m) {
  const key = mcpKey(x), id = setId(key) + '-mcp';
  const tag = x.state === 'active' ? '' : `<span class="tag mod" title="${esc(x.reason)}">${x.state === 'shadowed' ? 'overridden' : x.enabled ? 'not loaded' : 'disabled'}</span>`;
  const target = x.writable ? x.source.path : (m.userFile || 'the user mcp.json');
  const conn = x.transport === 'stdio' ? [x.command, ...(x.args || [])].filter(Boolean).join(' ') : x.url || '';
  const facts = [
    x.cwd && `cwd ${x.cwd}`,
    x.env && `env: ${x.env.join(', ')}`,
    x.headers && `headers: ${x.headers.join(', ')}`,
    x.timeout !== undefined && `timeout ${x.timeout} ms`,
    x.auth && `auth: ${x.auth}`,
    x.oauth && 'OAuth client settings',
    x.requestIdFormat && `request ids: ${x.requestIdFormat}`,
    x.instructions === false && 'server instructions off',
  ].filter(Boolean);
  const ctl = x.state === 'shadowed'
    ? '<span class="set-desc">overridden</span>'
    : `<label class="switch" title="${x.enabled ? 'Disable' : 'Enable'} (saved to ${esc(target)})"><input type="checkbox" data-mcp-toggle="${esc(key)}" aria-labelledby="${id}" ${x.enabled ? 'checked' : ''}><span></span></label>`;
  return `<div class="set-row${x.state === 'active' ? '' : ' mod'}${S.set.mcpSaving.has(key) ? ' saving' : ''}" data-mcp="${esc(key)}"><div class="set-info"><div class="set-name" id="${id}">${esc(x.name)}${tag}</div><button type="button" class="btn-reset" data-copy-text="${esc(x.source.path)}" title="Copy config path" aria-label="Copy config path ${esc(x.source.path)}"><code class="set-key">${esc(x.source.providerName)} · ${esc(x.source.path)}</code></button><div class="set-desc"><code>${esc(x.transport)}</code> ${esc(conn)}</div>${facts.length ? `<div class="set-desc">${esc(facts.join(' · '))}</div>` : ''}${x.reason ? `<div class="set-desc">${x.state === 'shadowed' ? 'Overridden: ' : 'Not loaded: '}${esc(x.reason)}</div>` : ''}${x.writable || x.state === 'shadowed' ? '' : `<div class="set-desc">Another tool's file: on/off is saved to <code>${esc(target)}</code></div>`}</div><div class="set-ctl">${ctl}</div></div>`;
}
export async function saveMcp(key, enabled) {
  const x = S.set.mcp?.servers.find(s => mcpKey(s) === key);
  if (!x || S.set.mcpSaving.has(key)) return;
  S.set.mcpSaving.add(key);
  document.querySelector(`[data-mcp="${CSS.escape(key)}"]`)?.classList.add('saving');
  try {
    S.set.mcp = await api('/mcp', { action: enabled ? 'enable' : 'disable', name: x.name, ...(x.project ? { project: x.project.id } : {}) });
    S.set.mcpError = '';
    toast(`${enabled ? 'Enabled' : 'Disabled'} ${x.name} · applies to new or restarted sessions`);
  } catch (e) { toast(e.message, 'err'); }
  S.set.mcpSaving.delete(key);
  if (current().kind === 'settings') renderSettings();
}

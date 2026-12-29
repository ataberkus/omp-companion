// Settings › Plugins.
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { current } from '../sessions/model.js';
import { renderSettings, setId, settingsQuery } from './page.js';
import { toast } from '../ui/toast.js';

function pluginBase(id) { return String(id).split('@')[0]; }
export function pluginsSection() {
  const p = S.set.plugins;
  let inner;
  if (!p) inner = S.set.pluginError ? `<div class="msg system err"><div class="bubble">${esc(S.set.pluginError)}</div></div>` : '<div class="working"><span class="spinner"></span> Reading OMP plugins…</div>';
  else {
    const q = settingsQuery();
    const match = x => !q.length || q.every(w => (x.id + ' ' + (x.description || '') + ' ' + (x.version || '')).toLowerCase().includes(w));
    const installed = p.plugins.filter(match);
    const known = new Set(p.plugins.map(x => pluginBase(x.id).toLowerCase()));
    const avail = (p.available || []).filter(a => match(a) && !known.has(pluginBase(a.id).toLowerCase()));
    inner = `<form class="mm-add" data-plugininstall style="max-width:1000px;margin-bottom:10px"><input aria-label="Install a plugin" placeholder="Install a plugin… (e.g. owner/repo or name@version)" spellcheck="false" autocomplete="off"><button class="btn sm">Install</button></form>`
      + (installed.map(pluginRow).join('') || '<div class="history-note">No installed plugins match.</div>')
      + (avail.length ? '<div class="section-label" style="margin-top:10px">Available</div>' + avail.map(a => `<div class="set-row${S.set.pluginSaving.has(a.id) ? ' saving' : ''}" data-plugin="${esc(a.id)}"><div class="set-info"><div class="set-name" id="${setId(a.id)}-plugin">${esc(pluginBase(a.id))}</div><code class="set-key" title="Plugin id">${esc(a.id)}</code>${a.description ? `<div class="set-desc">${esc(a.description)}</div>` : ''}</div><div class="set-ctl"><button class="btn sm" data-pluginaction="install" data-plugin="${esc(a.id)}" aria-label="Install ${esc(pluginBase(a.id))}">Install</button></div></div>`).join('') : '');
  }
  return `<section class="set-group" id="sg-plugins"><h2>Plugins</h2><p class="set-desc">Turning a plugin off doesn't affect copies of its skills installed elsewhere, such as <code>~/.agents/skills</code>. To turn a skill off everywhere, add its name to <code>skills.ignoredSkills</code>. Run <code>/reload-plugins</code> or restart sessions to apply changes.</p>${inner}</section>`;
}
function pluginRow(x) {
  return `<div class="set-row${x.enabled ? '' : ' mod'}${S.set.pluginSaving.has(x.id) ? ' saving' : ''}" data-plugin="${esc(x.id)}"><div class="set-info"><div class="set-name" id="${setId(x.id)}-plugin">${esc(pluginBase(x.id))}${x.enabled ? '' : '<span class="tag mod">disabled</span>'}</div><button type="button" class="btn-reset" data-copy-text="${esc(x.id)}" title="Copy plugin id" aria-label="Copy plugin id ${esc(x.id)}"><code class="set-key">${esc(x.id)}${x.version ? ` · ${esc(x.version)}` : ''}</code></button>${x.description ? `<div class="set-desc">${esc(x.description)}</div>` : ''}</div><div class="set-ctl"><label class="switch" title="${x.enabled ? 'Disable' : 'Enable'}"><input type="checkbox" data-plugin-toggle="${esc(x.id)}" aria-labelledby="${setId(x.id)}-plugin" ${x.enabled ? 'checked' : ''}><span></span></label><button class="btn sm ghost" data-pluginaction="uninstall" data-plugin="${esc(x.id)}" title="Uninstall this plugin" aria-label="Remove ${esc(pluginBase(x.id))}">Remove</button></div></div>`;
}
export async function savePlugin(action, id) {
  if (S.set.pluginSaving.has(id)) return;
  S.set.pluginSaving.add(id);
  document.querySelector(`[data-plugin="${CSS.escape(id)}"]`)?.classList.add('saving');
  try {
    S.set.plugins = await api('/plugins', { action, id });
    S.set.pluginError = '';
    toast(action === 'install' ? `Installed ${id}` : action === 'uninstall' ? `Removed ${id}` : action === 'enable' ? `Enabled ${id}` : `Disabled ${id}`);
  } catch (e) { toast(e.message, 'err'); }
  S.set.pluginSaving.delete(id);
  if (current().kind === 'settings') renderSettings();
}

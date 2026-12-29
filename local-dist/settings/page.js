// The Settings page.
import { main } from '../app/router.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { agySection } from '../engines/antigravity-settings.js';
import { claudeSection, loadClaudeSettings } from '../engines/claude-settings.js';
import { codexSection } from '../engines/codex-settings.js';
import { forgetEngineLoads, loadAgy, loadClaude, loadCodex } from '../engines/status.js';
import { engineView } from '../engines/views.js';
import { ensureModels } from '../models/catalog.js';
import { current } from '../sessions/model.js';
import { settingRow } from './controls.js';
import { dashboardSection } from './dashboard-section.js';
import { enhanceSection } from './enhance-section.js';
import { hotkeysSection } from './hotkeys-section.js';
import { mcpSection } from './mcp.js';
import { pluginsSection } from './plugins.js';
import { GROUPS, MODEL_MAPS, groupLabel, human } from './values.js';
import { keepFocus, setIfChanged } from '../ui/dom-patch.js';
import { ICON_SIDEBAR } from '../ui/icons.js';
import { SKEL_SET } from '../ui/skeleton.js';
import { toast } from '../ui/toast.js';

// saving/pluginSaving: in-flight keys and plugin ids, so any re-render keeps their rows locked.
S.set = { data: null, q: '', group: '', changed: false, error: '', plugins: null, pluginError: '', saving: new Set(), pluginSaving: new Set(), descOpen: new Set(), mcp: null, mcpError: '', mcpSaving: new Set() };
export const setId = key => 'set-' + String(key).replace(/[^\w-]/g, '_');
// Focus-preserving re-renders: keepFocus(), next to swapHtml().
// Re-render one setting row by key, never a captured node: a full re-render may have replaced it meanwhile.
export function redrawRow(key, flash) {
  const row = document.querySelector(`[data-row="${CSS.escape(key)}"]`), x = S.set.data?.settings.find(s => s.key === key);
  if (!row || !x) return;
  keepFocus(row.parentElement, () => { row.outerHTML = settingRow(x); });
  if (!flash) return;
  const nr = document.querySelector(`[data-row="${CSS.escape(key)}"]`);
  nr?.classList.add('saved'); setTimeout(() => nr?.classList.remove('saved'), 1200);
}

// Settings shows one engine's page: the one the route names, else the sidebar's engine filter (Claude Code or OMP).
export const settingsEngine = () => engineView(current().engine || S.engineFilter).id;
export function buildSettings() {
  S.set.engine = settingsEngine();
  const view = engineView(S.set), cli = !!view.section;
  const pick = (e, label) => `<a class="btn sm ${view.id === e ? 'primary' : 'ghost'}" href="#/settings/${e}" aria-current="${view.id === e ? 'page' : 'false'}">${label}</a>`;
  main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button>
      <div class="title-block"><h1>${view.name} settings</h1><div class="meta" id="setMeta"></div></div>
      <div class="actions">${cli ? '' : '<button class="btn sm" data-act="ompUpdate">Update OMP</button>'}<button class="btn sm ghost" data-act="setReload" title="Read the settings again" aria-label="Reload settings">↻ <span class="lbl">Reload</span></button></div>
      <nav class="settings-engines" aria-label="Engine">${pick('omp', 'OMP')}${pick('claude', 'Claude Code')}${pick('agy', 'Antigravity CLI')}${pick('codex', 'Codex CLI')}</nav></div>
      <div class="settings"><nav class="set-nav" id="setNav"></nav>
        ${cli ? '' : '<button class="btn sm set-update" data-act="ompUpdate">Update OMP</button>'}
        <div class="set-main" id="setMain"><div class="update-status" id="updateStatus" role="status" aria-live="polite" hidden></div><div class="set-tools"><input id="setSearch" aria-label="${cli ? 'Search ' + view.name + ' settings' : 'Search settings and plugins'}" placeholder="${view.search}" value="${esc(S.set.q)}" spellcheck="false" autocomplete="off">
          <label class="check"><input type="checkbox" id="setChanged" ${S.set.changed ? 'checked' : ''}> Changed only</label></div>
          <div id="setList"><div class="working"><span class="spinner"></span> Reading ${view.name} settings…</div>${SKEL_SET(8)}</div></div></div>`;
  renderUpdateStatus();refreshUpdater();loadSettings();
}
function renderUpdateStatus() {
  const el = $('#updateStatus');
  if (!el) return;
  const u = S.ompUpdate;
  for (const ub of document.querySelectorAll('[data-act="ompUpdate"]')) ub.disabled = u.status === 'running';
  el.hidden = u.status === 'idle';
  el.className = 'update-status' + (u.status === 'error' ? ' err' : '');
  if (!el.hidden) setIfChanged(el, u.status === 'running'
    ? '<span class="spinner"></span> Updating OMP… this may take several minutes.'
    : `<strong>OMP update ${u.status === 'error' ? 'failed' : 'command finished'}</strong><pre>${esc(u.output || '')}</pre>${u.status === 'done' ? '<small>New sessions use any installed update. Restart existing sessions to use it.</small>' : ''}`);
}
export async function refreshUpdater() {
  try { S.ompUpdate = await api('/omp-update'); }
  catch {} // a failed status read is not a failed update: keep what we knew
  if (current().kind === 'settings') renderUpdateStatus();
}
export async function updateOmp() {
  if (S.ompUpdate.status === 'running') return;
  S.ompUpdate = { status: 'running' }; renderUpdateStatus();
  try { S.ompUpdate = await api('/omp-update', {}); }
  catch (e) { await refreshUpdater(); if (S.ompUpdate.status !== 'running') S.ompUpdate = { status: 'error', output: e.message }; }
  if (current().kind === 'settings') renderUpdateStatus();
}

// Settings and plugins render as soon as they arrive; the slow model list (`omp models --json`) only fills in chip labels afterwards.
export async function loadSettings() {
  forgetEngineLoads(); loadClaude(); if (S.claudeRaw === undefined) loadClaudeSettings(true);
  loadAgy();
  loadCodex();
  // Claude Code / Antigravity CLI / Codex CLI pages need none of OMP's settings, plugins or models.
  const page = engineView(S.set);
  if (page.settings) { renderSettings(); await page.settings(); return; }
  // MCP servers load on their own: the first read imports OMP's SDK, which must not hold up the rest of the page.
  api('/mcp').then(m => { S.set.mcp = m; S.set.mcpError = ''; }, e => { S.set.mcpError = e.message; }).then(() => { if (current().kind === 'settings') renderSettings(); });
  const [d, p] = await Promise.all([api('/settings').catch(e => ({ _error: e.message })), api('/plugins').catch(e => ({ _error: e.message }))]);
  if (d._error) { S.set.error = d._error; if (S.set.data) toast(d._error, 'err'); } else { S.set.data = placeSettings(d); S.set.error = ''; }
  if (p._error) S.set.pluginError = p._error; else { S.set.plugins = p; S.set.pluginError = ''; }
  if (current().kind === 'settings') renderSettings();
  if (!S.models) ensureModels().then(() => { if (current().kind === 'settings') renderSettings(); }, () => {});
}
// OMP files the model role map under "internal", but it is the setting people look for first.
export const placeSettings = d => { for (const x of d.settings) if (MODEL_MAPS.has(x.key)) x.group = x.key === 'modelRoles' ? 'model' : 'tasks'; d.settings.sort((a, b) => (b.key === 'modelRoles') - (a.key === 'modelRoles')); return d; };
// Settings search: the query's words; a row matches when its text (tags dropped) holds every one of them.
export function settingsQuery() { return S.set.q.trim().toLowerCase().split(/\s+/).filter(Boolean); }
export function matchesQuery(text, q = settingsQuery()) {
  if (!q.length) return true;
  const t = String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e])).toLowerCase();
  return q.every(w => t.includes(w));
}
// A row of a hand-built section (Claude Code, Notifications, Enhance): shown when the search matches its text and,
// with Changed only on, when it differs from its default.
export const rowShown = (text, changed) => (!S.set.changed || !!changed) && matchesQuery(text);
function settingsView() {
  const q = settingsQuery();
  return (S.set.data?.settings || []).filter(x => (!S.set.changed || x.modified) && matchesQuery(x.key + ' ' + x.description + ' ' + human(x.key) + ' ' + (x.options || []).join(' '), q));
}
const settingGroups = d => GROUPS.map(g => g[0]).concat([...new Set(d.settings.map(x => x.group))].filter(g => !GROUPS.some(x => x[0] === g)));
// claudeHtml: the Claude Code page's rendered HTML, so its menu dims the sections the search or Changed only left out.
export function renderSettingsChrome(claudeHtml = '') {
  const page = engineView(S.set);
  if (page.section) {
    const nav = (id, label) => `<a href="#sg-${id}" data-setgroup="${id}" class="${claudeHtml.includes(`id="sg-${id}"`) ? '' : 'dim'}">${label}</a>`;
    const f = page.config?.();
    $('#setMeta').innerHTML = f ? `<button type="button" class="btn-reset path" style="white-space:nowrap" data-copy-text="${esc(f)}" title="Copy path" aria-label="Copy path ${esc(f)}">${esc(f)}</button>` : '';
    $('#setNav').innerHTML = nav(page.id, page.name) + (page.navigation || []).map(([id, title]) => nav(id, title)).join('') + nav('dashboard', 'Notifications &amp; editor') + nav('hotkeys', 'Hotkeys');
    return;
  }
  const d = S.set.data, plug = S.set.plugins?.plugins || [];
  const shown = d ? settingsView() : [];
  const changed = d ? d.settings.filter(x => x.modified).length : 0;
  $('#setMeta').innerHTML = `${d ? `<span>${d.settings.length} settings · ${changed} changed</span>${d.file ? `<button type="button" class="btn-reset path" style="white-space:nowrap" data-copy-text="${esc(d.file)}" title="Copy path" aria-label="Copy path ${esc(d.file)}">${esc(d.file)}</button>` : ''}` : ''}${S.set.plugins ? `<span>${plug.length} plugins</span>` : ''}`;
  const mcp = S.set.mcp?.servers || [];
  $('#setNav').innerHTML = `<a href="#sg-dashboard" data-setgroup="dashboard">Notifications &amp; editor</a><a href="#sg-hotkeys" data-setgroup="hotkeys">Hotkeys</a><a href="#sg-enhance" data-setgroup="enhance">Enhance</a><a href="#sg-plugins" data-setgroup="plugins">Plugins<span>${plug.filter(x => x.enabled).length}/${plug.length}</span></a><a href="#sg-mcp-servers" data-setgroup="mcp-servers">MCP servers<span>${mcp.filter(x => x.state === 'active').length}/${mcp.length}</span></a>` + (d ? settingGroups(d).filter(g => d.settings.some(x => x.group === g)).map(g => {
    const n = shown.filter(x => x.group === g).length, m = d.settings.filter(x => x.group === g && x.modified).length;
    return `<a href="#" data-setgroup="${esc(g)}" class="${n ? '' : 'dim'}">${esc(groupLabel(g))}<span>${m ? `<i title="${m} changed">●</i>` : ''}${n}</span></a>`;
  }).join('') : '');
}
export function renderSettings() { renderSettingsBody(); spySettings(); }
// Scroll-spy: the section nav marks the section at the top of the page while it scrolls.
let setSpy = null, setSpyOn = '';
function spySettings() {
  const nav = $('#setNav'), list = $('#setList');
  const mark = () => nav?.querySelectorAll('a[data-setgroup]').forEach(a => a.classList.toggle('on', 'sg-' + a.dataset.setgroup === setSpyOn));
  if (!nav || !list || typeof IntersectionObserver !== 'function') return;
  setSpy?.disconnect();
  setSpy = new IntersectionObserver(entries => {
    const top = entries.filter(x => x.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (top && top.target.id !== setSpyOn) { setSpyOn = top.target.id; mark(); }
  }, { rootMargin: '0px 0px -70% 0px' });
  list.querySelectorAll('section[id^="sg-"]').forEach(s => setSpy.observe(s));
  mark();
}
function renderSettingsBody() {
  const d = S.set.data;
  const page = engineView(S.set);
  if (page.section) {
    const html = page.section() + dashboardSection() + hotkeysSection();
    renderSettingsChrome(html);
    keepFocus($('#setList'), () => { $('#setList').innerHTML = html || '<div class="history-note">No settings match.</div>'; });
    return;
  }
  if (!d && !S.set.plugins) { keepFocus($('#setList'), () => { $('#setList').innerHTML = dashboardSection() + hotkeysSection() + (S.set.error ? `<div class="msg system err"><div class="bubble">${esc(S.set.error)}</div></div>` : `<div role="status" aria-label="Reading OMP settings">${SKEL_SET(8)}</div>`); }); return; }
  renderSettingsChrome();
  const groups = d ? (() => { const by = new Map(settingGroups(d).map(g => [g, []])); for (const x of settingsView()) (by.get(x.group) || by.set(x.group, []).get(x.group)).push(x); return [...by].filter(([, list]) => list.length).map(([g, list]) => `<section class="set-group" id="sg-${esc(g)}"><h2>${esc(groupLabel(g))}${g === 'internal' ? ' <small>used by OMP itself; change with care</small>' : ''}</h2>${list.map(settingRow).join('')}</section>`).join(''); })() : (S.set.error ? `<div class="msg system err"><div class="bubble">${esc(S.set.error)}</div></div>` : '');
  // The other engines have their own pages (the tabs above); here their rows show only as search or Changed only results.
  const engines = S.set.q.trim() || S.set.changed ? claudeSection() + agySection() + codexSection() : '';
  keepFocus($('#setList'), () => { $('#setList').innerHTML = dashboardSection() + hotkeysSection() + enhanceSection() + pluginsSection() + mcpSection() + (groups || (d ? '<div class="history-note">No settings match.</div>' : '')) + engines; });
}

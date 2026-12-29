// The message box that starts a session, docked in the inbox and on the New session page.
import { attachPreviewHtml, renderAttachments } from '../composer/attachment-preview.js';
import { enhanceButton, enhanceModePick } from '../composer/enhance.js';
import { attached } from '../composer/images.js';
import { fitComposer } from '../composer/layout.js';
import { attachLoading } from '../composer/pdf.js';
import { composerIcons } from '../composer/queue.js';
import { renderSlash } from '../composer/slash.js';
import { voiceStartButton } from '../composer/voice.js';
import { api } from '../core/api.js';
import { phone } from '../core/device.js';
import { $, base, esc, norm } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { agyModelChip, claudeModelChip, codexModelChip } from '../engines/labels.js';
import { engineHtml, homeEngine, loadAgy, loadClaude, loadCodex } from '../engines/status.js';
import { folderListHtml, goFolder, homeRecentHtml, homeWsHtml, renderHomeRecent } from './folders.js';
import { isoHintHtml, isoMode, isolateHint, loadEstimate } from './isolation.js';
import { offlineOff } from '../inbox/inbox.js';
import { modelChip } from '../models/picker.js';
import { autoChip, defaultLabel, fastChip } from '../models/thinking-menu.js';
import { launchCount } from '../sessions/launch-options.js';
import { current, items, projectAt } from '../sessions/model.js';
import { keepFocus, setIfChanged } from '../ui/dom-patch.js';
import { ICON_PLUS, inboxIcons } from '../ui/icons.js';

// Both edit one draft and one set of choices (S.home), so moving between them loses nothing.
export function starting(c = current()) { return c.kind === 'home' || c.kind === 'inbox'; }
// Workspaces to start in, the most recently used first.
export function startFolders() {
  const used = new Map();
  for (const it of items()) { const k = norm(it.cwd); if (!used.has(k)) used.set(k, Date.parse(it.at) || 0); }
  return (S.store?.projects || []).filter(p => !p.hidden).sort((a, b) => (used.get(norm(b.path)) || 0) - (used.get(norm(a.path)) || 0));
}
function folderPick(folders, l) {
  const at = norm(l?.path || S.home.opening || ''), known = folders.some(p => norm(p.path) === at), list = known || !at ? folders : [{ path: l?.path || S.home.opening, name: base(at) }, ...folders];
  const names = new Map(); for (const p of list) names.set(p.name, (names.get(p.name) || 0) + 1);
  const parent = p => String(p.path).replace(/[\\/]+$/, '').split(/[\\/]/).slice(-2, -1)[0];
  const label = p => names.get(p.name) > 1 && parent(p) ? `${p.name} (${parent(p)})` : p.name, shown = list.find(p => norm(p.path) === at);
  return `<label class="start-ws" title="${esc(l ? 'Workspace: ' + l.path : 'Workspace')}">${inboxIcons.folder}<span>${esc(shown ? label(shown) : 'Workspace')}</span>${composerIcons.down}<select id="startFolder" aria-label="Workspace">${at ? '' : '<option value="" selected disabled>Workspace</option>'}${list.map(p => `<option value="${esc(p.path)}"${norm(p.path) === at ? ' selected' : ''}>${esc(label(p))}</option>`).join('')}<option value="browse">Browse folders…</option></select></label>`;
}
function startComposer(l, folders) {
  const h = S.home, eng = homeEngine(), cli = eng !== 'omp', label = { omp: 'OMP', claude: 'Claude Code', agy: 'Antigravity CLI', codex: 'Codex' }[eng], set = launchCount(h.launch);
  const strip = attachPreviewHtml(attached()), sending = S.sending.has(S.view), loading = attachLoading(attached()), copy = !!l && isoMode(l) === 'copy', name = l ? projectAt(l.path)?.name || base(l.path) : '';
  const fast = cli ? '' : fastChip(h.model, h.fast), advisor = h.advisor ?? S.advCfg?.enabled;
  return `<div class="composer home-composer">
          <div class="slash" id="slash" role="listbox" aria-label="Slash commands" hidden></div>
          <input id="imageInput" type="file" multiple hidden>
          <div class="attach-preview" id="imagePreview"${strip ? '' : ' hidden'}>${strip}</div>
          <textarea id="homePrompt" rows="${folders ? 1 : 3}" aria-label="First message" role="combobox" aria-expanded="false" aria-haspopup="listbox" aria-autocomplete="list" aria-controls="slash"${spell()} placeholder="${esc(l ? phone() ? `What should ${label} do?` : `What should ${label} do in ${name}?` : S.home.opening ? `Opening ${base(S.home.opening)}…` : 'Pick a workspace to start in')}">${esc(h.prompt)}</textarea>
          <div class="composer-bar">
            <span class="menu plus-menu"><button type="button" class="btn sm ghost plus-btn" data-act="menu" aria-label="Attach, engine and options" title="Attach, engine and options" aria-haspopup="true" aria-expanded="false">${ICON_PLUS}</button><div class="menu-pop">
              ${folders ? engineHtml() + '<div class="menu-sep"></div>' : ''}
              <button type="button" data-act="attach">Attach files…</button>
              <button type="button" data-act="homeLaunch" title="${cli ? `${label} launch options: permissions, allowed tools, extra folders, system prompt…` : 'OMP launch options: approvals, tools, extra folders, model roles…'}">Launch options…${set ? ` (${set} set)` : ''}</button>
              ${cli ? '' : `<label class="check" title="A second model that reviews each turn"><input type="checkbox" id="homeAdvisor" ${advisor ? 'checked' : ''}> Advisor</label>`}
              ${l ? `<label class="check" title="${esc(isolateHint(cli, !!h.isolate, isoMode(l)))}"><input type="checkbox" id="isolate" aria-describedby="isoHint" ${h.isolate ? 'checked' : ''}> ${copy ? 'Work in an isolated folder copy' : 'Work in an isolated git worktree'}</label>` : ''}
              ${cli ? '' : `<div class="plus-chips">${h.fast ? '' : fast}${voiceStartButton(sending || !l)}</div>`}
              ${enhanceModePick()}
            </div></span>
            ${folders ? folderPick(folders, l) : ''}
            ${eng === 'claude' ? claudeModelChip(h.claudeModel || S.claude?.prefs?.model || 'sonnet', h.claudeEffort) : eng === 'agy' ? agyModelChip(h.agyModel || S.agy?.prefs?.model || 'gemini-4-carbon', h.agyEffort) : eng === 'codex' ? codexModelChip(h.codexModel || S.codex?.prefs?.model || '', h.codexEffort) : modelChip(h.model, h.thinking, defaultLabel())}
            ${autoChip(h, label)}${h.fast ? fast : ''}<span id="isoTag">${h.isolate && l ? `<span class="tag" title="${esc(isolateHint(cli, true, isoMode(l)))}">${copy ? 'folder copy' : 'worktree'}</span>` : ''}</span>
            <span class="bar-end"><span id="homeEnhance">${enhanceButton(S.view, h.prompt)}</span>
            <button type="button" class="btn primary" data-act="start"${offlineOff() || `${sending || loading || !l ? ' disabled' : ''}${loading ? ' title="Wait until the attachments finish loading"' : ''}`}>${sending ? (h.isolate && copy ? 'Copying the folder…' : 'Starting…') : 'Start' + composerIcons.enter}</button></span>
          </div>
        </div>
        <div class="iso-hint muted" id="isoHint"${h.isolate && l ? '' : ' hidden'}>${h.isolate && l ? isoHintHtml(l, cli) : ''}</div>`;
}
// An open list in this area (workspace, enhance mode) closes if its markup is rebuilt: wait until the focus leaves it, and
// until the click that took the focus has landed.
function startHeld(el) {
  const active = document.activeElement, he = $('#homeEnhance');
  if (active?.tagName !== 'SELECT' || !el.contains(active)) return false;
  if (he) setIfChanged(he, enhanceButton(S.view, S.home.prompt));
  if (!active._homeDeferred) {
    active._homeDeferred = true;
    active.addEventListener('blur', () => { active._homeDeferred = false; setTimeout(() => { if (starting()) renderHome(); }, 300); }, { once: true });
  }
  return true;
}
// Late /browse or /models results re-render this: keep the prompt's focus and its caret, and an open options menu.
// The attachment strip is part of the markup, not filled in afterwards: fitComposer below reads layout, and with the strip
// empty for that moment the content is shorter, so the browser clamps its scrollTop and the page jumps up for good.
function paintStart(el, html) {
  const open = !!el.querySelector('.plus-menu.open'), l = S.home.listing;
  keepFocus(el, () => {
    el.innerHTML = html;
    if (open) { const m = el.querySelector('.plus-menu'); m?.classList.add('open'); m?.querySelector('[data-act="menu"]')?.setAttribute('aria-expanded', 'true'); }
  });
  const strip = $('#imagePreview'); if (strip?.firstChild) strip._html = attachPreviewHtml(attached()); // already in place: renderAttachments must not rebuild its <img>s
  if (l && S.home.isolate) loadEstimate(l);
  const he = $('#homeEnhance'); if (he) he._html = enhanceButton(S.view, S.home.prompt);
  const prompt = $('#homePrompt'); if (prompt) fitComposer(prompt);
  renderAttachments();
  renderSlash();
  if (!S.advCfg) api('/advisor').then(cfg => { S.advCfg = cfg; const cb = $('#homeAdvisor'); if (cb && S.home.advisor === undefined) cb.checked = !!cfg.enabled; }, () => { });
  if (S.startFocus && prompt) { S.startFocus = false; prompt.focus({ preventScroll: true }); }
}
function loadEngines() {
  if (!S.claude) loadClaude();
  if (!S.agy) loadAgy();
  if (!S.codex) loadCodex();
}
// The inbox's dock. It starts in the focused workspace, else the one used last; one that cannot be read is not asked for again.
export function renderStart(force) {
  const el = $('#startBox');
  if (!el || !S.store) return;
  const h = S.home, folders = S.role === 'read' ? [] : startFolders();
  el.hidden = S.role === 'read' || (!folders.length && !h.listing && !h.opening);
  if (el.hidden) { el.innerHTML = ''; return; }
  if (!force && startHeld(el)) return;
  loadEngines();
  const first = folders.find(p => norm(p.path) === S.focus) || folders[0];
  if (!h.listing && !h.opening && first && h.failed !== first.path) void goFolder(first.path, false);
  el._offline = S.online === false;
  paintStart(el, startComposer(h.listing, folders));
}
export function renderHome(force) {
  if ($('#startBox')) return renderStart(force);
  const el = $('#home');
  if (!el) return;
  if (S.role === 'read') {
    el.innerHTML = '<h2>Read-only access</h2><p>Select a conversation in Sessions to read it.</p><div id="homeRecent"></div>';
    renderHomeRecent();
    return;
  }
  const h = S.home, l = h.listing;
  if (!force && startHeld(el)) { renderHomeRecent(); return; }
  loadEngines();
  const html = `
      <div><h2>Choose a workspace</h2></div>
      <p class="sub">Pick a workspace, say what to do, press Enter.</p>
      <div id="homeWs">${homeWsHtml()}</div>
      ${l ? `
      <div>
        <div class="picked" style="margin-bottom:8px"><span>Working in</span><b>${esc(base(l.path))}</b>${l.isGit ? '<span class="tag">git</span>' : ''}</div>
        ${engineHtml()}
        ${startComposer(l)}
      </div>` : ''}
      <div class="folder-box">
        <form class="folder-head" id="pathForm">
          ${l?.parent ? `<button type="button" class="btn sm" data-go="${esc(l.parent)}" title="Parent folder">↑</button>` : ''}
          <input id="pathInput" aria-label="Folder path" placeholder="Paste or type a folder path, e.g. C:\\Users\\you\\code\\app" value="${esc(h.path ?? l?.path ?? '')}" spellcheck="false">
          <button class="btn sm">Open</button>
          ${l ? `<button type="button" class="btn sm mkdir-btn${h.mkdirOpen ? ' on' : ''}" data-act="mkdirOpen" title="New folder inside ${esc(l.path)}" aria-label="New folder" aria-expanded="${h.mkdirOpen ? 'true' : 'false'}"><span aria-hidden="true">＋</span><span class="mkdir-label"> New folder</span></button>` : ''}
        </form>
        ${l && h.mkdirOpen ? `
          <form class="folder-new" id="mkdirForm">
            <input id="mkdirName" aria-label="New folder name" placeholder="New folder in ${esc(base(l.path))}" value="${esc(h.mkdirName || '')}" spellcheck="false" autocomplete="off" maxlength="255">
            <button class="btn sm primary"${h.mkdirBusy ? ' disabled' : ''}>${h.mkdirBusy ? 'Creating…' : 'Create'}</button>
            <button type="button" class="btn sm ghost" data-act="mkdirCancel">Cancel</button>
          </form>` : ''}
        ${l ? `
          <input class="folder-filter" id="folderFilter" aria-label="Filter subfolders" placeholder="Filter ${l.dirs.length} subfolders…" value="${esc(h.filter)}">
          <div class="folder-list">${folderListHtml()}</div>`
      : `<div style="padding:10px 12px" class="chips">${(h.roots || []).map(r => `<button class="chip" data-go="${esc(r.path)}">${esc(r.name)}</button>`).join('')}</div>`}
      </div>
      <div id="homeRecent">${homeRecentHtml()}</div>`;
  paintStart(el, html);
}

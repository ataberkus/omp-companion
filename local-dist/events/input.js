// Typing, pasting, changed controls, submitted forms and scrolling.
import {
  closeModal, drafts, predictWord, renderGhost, renderToolNav, runTool, spendModelRows, thread,
} from '../app/services.js';
import { refreshNative } from '../app/sync.js';
import { loadWorktree, saveNote, setViewed } from '../changes/review.js';
import { composerSoon } from '../composer/composer.js';
import { enhanceButton } from '../composer/enhance.js';
import { autosize } from '../composer/layout.js';
import { attachFile } from '../composer/pdf.js';
import { followSlashCaret, renderSlash } from '../composer/slash.js';
import { api, setToken } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { RESERVED_KEYS, normCombo } from '../core/hotkeys.js';
import { S } from '../core/state.js';
import { saveAgyPref } from '../engines/antigravity-settings.js';
import { claudeSettingValue, saveClaudePref, saveClaudeSetting } from '../engines/claude-settings.js';
import { codexMcpChange, saveCodexConfig, saveCodexPref } from '../engines/codex-settings.js';
import { homeEngine } from '../engines/status.js';
import { createFolder, goFolder, renderFolderList } from '../home/folders.js';
import { isoHintHtml, isoMode, isolateHint, loadEstimate } from '../home/isolation.js';
import { newSession, rememberWsIsolate } from '../home/new-session.js';
import { renderPicker } from '../models/picker.js';
import { renderSwitcher } from '../palette/palette.js';
import { loadBg } from '../panel/activity.js';
import { advisorAction, bgFile } from '../panel/advisor.js';
import { askBtw, btwState } from '../panel/btw.js';
import { panelInput } from '../questions/custom-panel.js';
import { answerQuestion } from '../questions/questions.js';
import { sessionAction, sessionApi } from '../sessions/actions.js';
import { treeLabel } from '../sessions/branching.js';
import { saveLaunch } from '../sessions/launch-options.js';
import { current } from '../sessions/model.js';
import { setTheme } from '../settings/appearance.js';
import { pickMapModel, settingInput } from '../settings/controls.js';
import { saveEditor } from '../settings/dashboard-section.js';
import { saveEnhanceCheck, saveEnhanceMode, saveEnhanceThinking } from '../settings/enhance-section.js';
import { saveHotkey } from '../settings/hotkeys-section.js';
import { saveMcp } from '../settings/mcp.js';
import { renderSettings } from '../settings/page.js';
import { savePlugin } from '../settings/plugins.js';
import { renderList } from '../sidebar/list.js';
import { markPromptRail } from '../thread/prompt-rail.js';
import { update } from '../thread/view.js';
import { setIfChanged, touched } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initInput() {
  document.addEventListener('scroll', e => {
    if (e.target instanceof Element) touched.add(e.target);
    if (e.target.id === 'scroller') {
      thread.followScroll(e.target);
      markPromptRail();
    }
    else if (e.target.classList?.contains('composer-wrap')) { const w = e.target; w._scrolled = w.scrollHeight - w.scrollTop - w.clientHeight > 4; }
    else if (e.target.id === 'input') renderGhost();
  }, true);
  // Moving the caret off the end hides the suggestion; returning brings it back.
  document.addEventListener('selectionchange', () => { renderGhost(); followSlashCaret(); });
  document.addEventListener('input', e => {
    if (e.target.id === 'claudeRaw') { S.claudeRaw = e.target.value; return; }
    const t = e.target;
    if (t.id === 'input') {
      // A hand edit makes a restored draft's Redo, and an unapplied offer, stale; Undo of the result itself still applies.
      const u = S.enhanceUndo.get(S.view);
      if (u && u.mode !== 'undo') S.enhanceUndo.delete(S.view);
      drafts.set(S.view, t.value); S.slash = null; renderSlash(); composerSoon(t); predictWord(t);
    }
    else if (t.id === 'search') { S.search = t.value; renderList(); }
    else if (t.id === 'toolQ') { S.tools.q = t.value; if (S.tools.catalog) renderToolNav(); }
    else if (t.id === 'setSearch') { S.set.q = t.value; renderSettings(); }
    else if (t.id === 'setChanged') { S.set.changed = t.checked; renderSettings(); }
    else if (t.id === 'spendQ') { S.spend.q = t.value; const tb = $('#spendModels'); if (tb) tb.innerHTML = spendModelRows(); }
    else if (t.id === 'pickerQ') { S.picker.q = t.value; S.picker.hi = 0; S.picker.tapped = -1; renderPicker(); }
    else if (t.id === 'homePrompt') {
      const u = S.enhanceUndo.get(S.view);
      if (u && u.mode !== 'undo') S.enhanceUndo.delete(S.view);
      S.home.prompt = t.value; autosize(t); S.slash = null; renderSlash(); const he = $('#homeEnhance'); if (he) setIfChanged(he, enhanceButton(S.view, t.value));
    }
    else if (t.id === 'swInput') { $('#modal')._switcher.hi = 0; renderSwitcher(); }
    else if (t.id === 'isolate') {
      S.home.isolate = t.checked === true;
      const l = S.home.listing, cc = homeEngine() === 'claude', mode = isoMode(l), lb = t.closest('label'), hint = $('#isoHint'), tag = $('#isoTag');
      if (l) rememberWsIsolate(l.path, S.home.isolate);
      if (lb) lb.title = isolateHint(cc, t.checked, mode);
      if (tag) tag.innerHTML = t.checked ? `<span class="tag" title="${esc(isolateHint(cc, true, mode))}">${mode === 'copy' ? 'folder copy' : 'worktree'}</span>` : '';
      if (t.checked) loadEstimate(l);
      if (hint && l) { hint.hidden = !t.checked; hint.innerHTML = t.checked ? isoHintHtml(l, cc) : ''; }
    }
    else if (t.id === 'homeAdvisor') S.home.advisor = t.checked;
    else if (t.id === 'startFolder') { if (t.value === 'browse') location.hash = '#/new'; else goFolder(t.value, false); }
    else if (t.id === 'pathInput') S.home.path = t.value;
    else if (t.id === 'mkdirName') S.home.mkdirName = t.value;
    else if (t.id === 'folderFilter') { S.home.filter = t.value; renderFolderList(); }
    // A single-choice question takes one answer: typing Other clears the picked option.
    else if (t.matches('.ask-other[data-single]') && t.value) t.closest('fieldset').querySelectorAll('input[type=radio]').forEach(x => { x.checked = false; });
  });
  document.addEventListener('change', e => {
    if (e.target.dataset?.claudepref) { saveClaudePref(e.target.dataset.claudepref, e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim()); return; }
    if (e.target.dataset?.agypref) { saveAgyPref(e.target.dataset.agypref, e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim()); return; }
    if (e.target.dataset?.codexpref) { saveCodexPref(e.target.dataset.codexpref, e.target.value.trim()); return; }
    // config.toml: the empty choice ("Codex default") removes the key; booleans go as booleans.
    if (e.target.dataset?.codexcfg) { const v = e.target.value.trim(); saveCodexConfig(e.target.dataset.codexcfg, v === '' ? null : e.target.dataset.kind === 'bool' ? v === 'true' : v); return; }
    // Dynamic workflows: like /config, turning it on or off also clears the older disableWorkflows, which would win.
    if (e.target.dataset?.claudeset) { const k = e.target.dataset.claudeset; saveClaudeSetting({ set: { [k]: claudeSettingValue(e.target), ...(k === 'enableWorkflows' ? { disableWorkflows: null } : {}) } }); return; }
    if (e.target.dataset?.pluginPin != null) { const k = e.target.dataset.pluginPin; if (e.target.checked) S.hiddenPlugins.delete(k); else S.hiddenPlugins.add(k); try { localStorage.setItem('omp-hidden-plugins', JSON.stringify([...S.hiddenPlugins])); } catch {} update(); return; }
    if (e.target.matches?.('[data-permselect]')) { const sel = e.target; sessionAction({ type: 'permission_mode', mode: sel.value }).then(ok => { if (!ok) sel.value = sel.dataset.mode; }); return; }
    if (e.target.matches?.('[data-advset]')) { advisorAction(e.target.checked ? 'on' : 'off'); return; }
    if (e.target.matches?.('[data-advhidden]')) { S.advHidden = e.target.checked; try { localStorage.setItem('omp-adv-hidden', S.advHidden ? '1' : '0'); } catch {} e.target.closest('.adv-menu')?.querySelectorAll('[data-advreviews],[data-advimportant]').forEach(x => { x.disabled = S.advHidden; }); S.lastSig = ''; update(); return; }
    if (e.target.matches?.('[data-advreviews]')) { S.advReviews = e.target.checked; try { localStorage.setItem('omp-adv-reviews', S.advReviews ? '1' : '0'); } catch {} S.lastSig = ''; update(); return; }
    if (e.target.matches?.('[data-advimportant]')) { S.advImportant = e.target.checked; try { localStorage.setItem('omp-adv-important', S.advImportant ? '1' : '0'); } catch {} S.lastSig = ''; update(); return; }
    if (e.target.id === 'imageInput') { const files = [...(e.target.files || [])]; e.target.value = ''; files.forEach(attachFile); }
    else if (e.target.matches?.('.ask-q input[type=radio]')) { const other = e.target.closest('fieldset').querySelector('.ask-other'); if (other) other.value = ''; }
    else if (e.target.dataset?.pluginToggle) savePlugin(e.target.checked ? 'enable' : 'disable', e.target.dataset.pluginToggle);
    else if (e.target.dataset?.mcpToggle) saveMcp(e.target.dataset.mcpToggle, e.target.checked);
    else if (e.target.dataset?.set) settingInput(e.target);
    else if (e.target.matches?.('[data-enhthinking]')) saveEnhanceThinking(e.target.value);
    else if (e.target.matches?.('[data-enhmode]')) saveEnhanceMode(e.target.value);
    else if (e.target.matches?.('[data-enhtests]')) saveEnhanceCheck('tests', e.target.checked);
    else if (e.target.matches?.('[data-enhsmoke]')) saveEnhanceCheck('smoke', e.target.checked);
    else if (e.target.matches?.('[data-enhreview]')) saveEnhanceCheck('videoReview', e.target.checked);
    else if (e.target.matches?.('[data-editor]')) saveEditor(e.target.value);
    else if (e.target.matches?.('[data-theme-select]')) setTheme(e.target.value);
    else if (e.target.matches?.('[data-viewed]')) { const sec = e.target.closest('[data-cpath]'); if (sec) setViewed(current().parent, sec.dataset.cpath, e.target.dataset.viewed, e.target.checked); }
    else if (e.target.matches?.('[data-wtbase]')) { const id = current().parent.slice(2), w = S.wt.get(id) || {}; w.base = e.target.value === 'head' ? 'head' : 'start'; w.data = null; w.error = ''; S.wt.set(id, w); S.lastSig = ''; loadWorktree(id, true); }
    else if (e.target.dataset?.hotkey) {
      const v = e.target.value.split(',').map(s => s.trim()).filter(Boolean), bad = v.filter(s => !normCombo(s)), taken = v.filter(s => RESERVED_KEYS.has(normCombo(s)));
      if (bad.length) toast(`Not a usable hotkey: ${bad.join(', ')}. Use Ctrl, Alt or Meta plus a letter, digit or key name (Enter, Space, Tab, Up, Down, Esc, F1…), e.g. Alt+Q`, 'err');
      else if (taken.length) toast(`Already used by the dashboard: ${taken.join(', ')}`, 'err');
      else saveHotkey(e.target.dataset.hotkey, v.join(', '));
    }
  });
  document.addEventListener('paste', e => {
    if (e.target.id !== 'input' && e.target.id !== 'homePrompt') return;
    // Copied files (Explorer, Finder) attach even when the clipboard also holds their names as text; ones the composer
    // cannot send as images, PDFs or videos are uploaded and named by their stored path (attachFile).
    const copied = [...(e.clipboardData?.files || [])];
    if (copied.some(f => !f.type.startsWith('image/'))) { e.preventDefault(); copied.forEach(attachFile); return; }
    // Office apps put a picture of the selection next to the text: paste the text.
    if (e.clipboardData?.getData('text/plain')) return;
    const files = [...(e.clipboardData?.items || [])].filter(item => item.type.startsWith('image/')).map(item => item.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); files.forEach(attachFile); }
  });
  document.addEventListener('submit', e => {
    e.preventDefault();
    const f0 = e.target;
    if (f0.hasAttribute('data-noteform')) { saveNote(f0); return; }
    // Settings › Codex CLI › MCP servers: a URL adds a streamable HTTP server, anything else a stdio command.
    if (f0.id === 'codexMcpAdd') { const name = f0.elements.name.value.trim(), target = f0.elements.target.value.trim(); if (!name || !target) return; codexMcpChange(/^https?:\/\//i.test(target) ? { action: 'add', name, url: target } : { action: 'add', name, command: target }); return; }
    if (f0.hasAttribute('data-btwform')) { const q = f0.elements.q.value.trim(), c = current(); if (q && c.kind === 'session') askBtw(c.id, q, btwState(c.id).topic || undefined).then(ok => { const i = $('#btwForm input'); if (i) { i.value = ok ? '' : q; if (!ok) i.focus(); } }); return; }
    if (f0.hasAttribute('data-substeer-form')) {
      const message = f0.elements.message.value.trim(), btn = f0.querySelector('[type=submit]');
      if (!message) return;
      btn.disabled = true;
      sessionApi({ type: 'subagent_steer', id: f0.dataset.substeerForm, message }).then(() => { closeModal(); toast('Sent to the subagent'); loadBg(bgFile(), true); }, err => { btn.disabled = false; toast(err.message, 'err'); });
      return;
    }
    if (e.target.hasAttribute('data-compact') || e.target.hasAttribute('data-handoff')) {
      const f = e.target, instructions = f.elements.instructions.value.trim(), compact = f.hasAttribute('data-compact');
      const lock = on => f.querySelectorAll('button,textarea').forEach(x => { x.disabled = on; });
      lock(true);
      // Keep the dialog and the typed instructions until OMP accepts the request.
      sessionAction(compact ? { type: 'compact', ...(instructions ? { instructions } : {}) } : { type: 'handoff', instructions }).then(ok => { if (!ok) return lock(false); if ($('#modal')?.contains(f)) closeModal(); if (compact) toast('Compacting context…'); });
      return;
    }
    if (e.target.dataset.launch) { saveLaunch(e.target); return; }
    if (e.target.hasAttribute('data-toolform')) { runTool(e.target); return; }
    if (e.target.hasAttribute('data-uiform')) { answerQuestion(e.target.dataset.uiform, { value: e.target.elements.answer.value }, e.target); return; }
    if (e.target.hasAttribute('data-uitext')) { const field = e.target.elements.text; panelInput(e.target.dataset.uitext, ...field.value); field.value = ''; return; }
    if (e.target.hasAttribute('data-askform')) {
      const answers = [...e.target.querySelectorAll('fieldset[data-qid]')].map(fs => ({ id: fs.dataset.qid, selectedOptions: [...fs.querySelectorAll('.ask-opt input:checked:not(:disabled)')].map(x => x.value), customInput: fs.querySelector('.ask-text')?.value ?? (fs.querySelector('.ask-other')?.value.trim() || undefined) }));
      answerQuestion(e.target.dataset.askform, { answers }, e.target);
      return;
    }
    if (e.target.hasAttribute('data-treelabel')) { treeLabel(e.target); return; }
    if (e.target.dataset.mmadd) { const name = e.target.querySelector('input').value.trim(); if (!/^[\w.-]{1,60}$/.test(name)) return toast('Use letters, numbers, dots, dashes or underscores', 'err'); pickMapModel(e.target.dataset.mmadd, name); return; }
    if (e.target.hasAttribute('data-plugininstall')) { const v = e.target.querySelector('input').value.trim(); if (v) savePlugin('install', v); return; }
    if (e.target.id === 'mkdirForm') { createFolder(); return; }
    if (e.target.id === 'pathForm') {
      const dir = $('#pathInput').value.trim().replace(/^"|"$/g, '');
      if (current().kind === 'inbox') newSession(dir); else goFolder(dir);
    }
    if (e.target.id === 'connectForm') {
      const t = $('#tokenInput').value.trim();
      if (!t) return;
      // Probe without adopting the token: a wrong one keeps the form (and the pasted text) with its own message.
      api('/state?session=', undefined, { token: t }).then(() => { setToken(t); refreshNative(); toast('Connected'); }).catch(err => toast(err.message, 'err'));
    }
  });
}

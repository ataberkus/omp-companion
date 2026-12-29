// Keyboard shortcuts and focus.
import { acceptGhost, closeModal, dismissGhost, layerKey, overlayOpen } from '../app/services.js';
import { enhanceCurrent } from '../composer/enhance.js';
import { saveSteer } from '../composer/queue.js';
import { send } from '../composer/send.js';
import { pickSlash, renderSlash } from '../composer/slash.js';
import { homeVoice, voiceAction, voiceSession } from '../composer/voice.js';
import { coarseMq, phone } from '../core/device.js';
import { $ } from '../core/format.js';
import { hotkeyAction, keyIs } from '../core/hotkeys.js';
import { S } from '../core/state.js';
import { cyclePermission } from '../engines/menus.js';
import { pickEngine } from '../engines/status.js';
import { features } from '../engines/views.js';
import { goFolder, setMkdir } from '../home/folders.js';
import { newSession, startSession } from '../home/new-session.js';
import { closePicker, cycleRole, pickModel, pickerHi } from '../models/picker.js';
import { openHelp } from '../palette/help.js';
import { openSwitcher, pickSwitcher, renderSwitcher } from '../palette/palette.js';
import { togglePlan } from '../panel/plan-review.js';
import { answerTyped, answering } from '../questions/questions.js';
import { current, openItem } from '../sessions/model.js';
import { focusSearch, stepAttention } from '../sidebar/attention.js';
import { renderList } from '../sidebar/list.js';
import { setNav } from '../sidebar/navigation.js';
import { stepPrompt } from '../thread/prompt-rail.js';
import { update } from '../thread/view.js';

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initKeyboard() {
  document.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return; // IME composition: Enter confirms a character, not the message
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && keyIs(e, 'p')) { e.preventDefault(); if (!S.picker && !$('#modal') && current().kind === 'session') togglePlan(current().id); return; }
    if (layerKey(e)) return;
    // Shift+Tab in a Claude Code session's composer cycles its permission mode, as in Claude Code's terminal.
    if (e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.target.id === 'input' && !S.slash && current().kind === 'session' && (() => { const s = S.store?.sessions.find(x => x.id === current().id); return features(s).permissionModes; })()) { e.preventDefault(); cyclePermission(); return; }
    // Arrow keys move between the engine radios on New session.
    if (e.target.dataset?.enginePick && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); const opts = [...document.querySelectorAll('[data-engine-pick]:not(:disabled)')].map(b => b.dataset.enginePick); const i = opts.indexOf(e.target.dataset.enginePick); if (opts.length > 1 && i >= 0) { const next = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? opts[(i - 1 + opts.length) % opts.length] : opts[(i + 1) % opts.length]; pickEngine(next); } return; }
    // Ctrl+Shift+E enhances the composer draft (again cancels a running enhance).
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && keyIs(e, 'e') && (e.target.id === 'input' || e.target.id === 'homePrompt')) { e.preventDefault(); enhanceCurrent(); return; }
    // Ctrl+P cycles model roles from the composer (and closes the picker); elsewhere it stays the browser's Print.
    if ((e.ctrlKey || e.metaKey) && keyIs(e, 'p') && (S.picker || e.target.id === 'input' || e.target.id === 'homePrompt')) { e.preventDefault(); if (S.picker) { closePicker(); return; } cycleRole(e.shiftKey ? -1 : 1); return; }
    // Ctrl/⌘+K searches the sessions. Pressed again there, the command palette takes over what was typed; once more closes it.
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && keyIs(e, 'k')) {
      e.preventDefault();
      if ($('#modal')?._switcher) closeModal();
      else if (overlayOpen()) return;
      else if (e.target.id === 'search') { const typed = S.search; S.search = e.target.value = ''; renderList(); if (phone()) setNav(false); openSwitcher(typed); }
      else focusSearch();
      return;
    }
    if (e.target.id === 'swInput') {
      const sw = $('#modal')._switcher;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sw.hi = Math.max(0, Math.min(sw.rows.length - 1, sw.hi + (e.key === 'ArrowDown' ? 1 : -1))); renderSwitcher(); return; }
      if (e.key === 'Enter') { e.preventDefault(); pickSwitcher(sw.hi); return; }
    }
    const t = e.target;
    if (S.picker) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); S.picker.kbd = true; pickerHi(Math.max(0, Math.min(S.picker.flat.length - 1, S.picker.hi + (e.key === 'ArrowDown' ? 1 : -1))))?.scrollIntoView({ block: 'nearest' }); return; }
      // Enter in the search box picks the highlighted row; focused buttons (rows, providers, levels, ★) activate natively.
      if (e.key === 'Enter' && t.id === 'pickerQ') { e.preventDefault(); pickModel(S.picker.hi); return; }
      return;
    }
    // The browser reserves Ctrl+L. The call bar takes OMP's other keys without stealing draft text or Copy.
    const toggle = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && keyIs(e, 'l');
    if (toggle && !overlayOpen() && homeVoice()) { e.preventDefault(); if (!e.repeat) voiceAction('start'); return; }
    if (!overlayOpen() && current().kind === 'session') {
      const bar = t.closest?.('.live-call');
      if (toggle || bar || (e.key === 'Escape' && t.id === 'input' && !t.value)) {
        const s = voiceSession(), call = s?._live;
        const plainKey = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
        const action = toggle && s ? (call ? 'stop' : 'start') : !call ? null
          : e.key === 'Escape' || (bar && e.ctrlKey && keyIs(e, 'c') && !window.getSelection()?.toString()) ? 'stop'
          : plainKey && bar && keyIs(e, 'i') ? 'mic' : plainKey && bar && keyIs(e, 'o') ? 'speaker'
          : plainKey && t === bar && e.key === ' ' ? (call.muted ? 'unmute' : 'mute') : null;
        if (action) { e.preventDefault(); if (!e.repeat) voiceAction(action); return; }
      }
    }
    // Software Return inserts a newline, even after a slash command. Send is a separate tap.
    if (t.id === 'input' && e.key === 'Enter' && phone() && coarseMq?.matches && !e.ctrlKey && !e.metaKey && !e.altKey) return;
    if ((t.id === 'input' || t.id === 'homePrompt') && S.slash) {
      const n = S.slash.items.length, hi = S.slash.items[S.slash.hi];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); S.slash.hi = (S.slash.hi + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; renderSlash(); $('#slash .hi')?.scrollIntoView({ block: 'nearest' }); return; }
      // Enter completes a partial name; on a full name (or a command with no subcommand typed) it falls through and sends.
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !S.slash.bare && t.value.slice(S.slash.from, S.slash.to) !== '/' + hi.name)) { e.preventDefault(); pickSlash(hi.name); return; }
      if (e.key === 'Escape') { e.preventDefault(); S.slash = null; $('#slash').hidden = true; t.removeAttribute('aria-activedescendant'); return; }
    }
    if (t.matches('[data-steerinput]')) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const b = $('#thread [data-steersave]'); if (b && !b.disabled) saveSteer(b); return; }
      if (e.key === 'Escape') { e.preventDefault(); S.editSteer = null; S.lastSig = ''; update(); return; }
    }
    // On a Mac, Option+↑/↓ moves the caret inside text fields: leave it alone there.
    const macField = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') && /INPUT|TEXTAREA/.test(t.tagName);
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !macField && !$('#modal') && stepPrompt(e.key === 'ArrowUp' ? -1 : 1)) { e.preventDefault(); return; }
    // Alt+J / Alt+K: next / previous session that needs you, in any workspace.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (keyIs(e, 'j') || keyIs(e, 'k')) && !macField && !overlayOpen()) { e.preventDefault(); stepAttention(keyIs(e, 'j') ? 1 : -1); return; }
    if (t.id === 'input') {
      // Tab takes the ghost-text completion; without one it moves focus as usual.
      if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && acceptGhost(t)) { e.preventDefault(); return; }
      if (e.key === 'Escape' && dismissGhost(t)) { e.preventDefault(); return; }
      const s = current().kind === 'session' && S.store?.sessions.find(x => x.id === current().id);
      const live = s && (s.status === 'running' || s.status === 'queued'), act = live && hotkeyAction(e);
      if (act) { e.preventDefault(); send(act); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (answering(s, t.value.trim())) answerTyped(); else send(live ? 'steer' : undefined); return; }
    }
    if (t.id === 'homePrompt' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); startSession(); return; }
    if (t.id === 'mkdirName' && e.key === 'Escape') { e.preventDefault(); setMkdir(false); return; }
    if (t.id === 'folderFilter' && e.key === 'Enter') { e.preventDefault(); const first = $('.folder-list [data-go]'); if (first) goFolder(first.dataset.go); return; }
    if (t.id === 'search' && e.key === 'Enter') { const first = $('#list [data-key]'); if (first) openItem(first.dataset.key); return; }
    if (t.id === 'search' && e.key === 'ArrowDown') { const first = $('#list [data-key]'); if (first) { e.preventDefault(); first.focus(); } return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey && keyIs(e, 'n')) { e.preventDefault(); if (!overlayOpen()) newSession(); return; }
    if (e.key === 'Escape') {
      if ($('#app').classList.contains('nav-open')) setNav(false, true);
      if (t.id === 'search') { t.value = ''; S.search = ''; renderList(); t.blur(); }
      else if (innerWidth <= 1100 && S.sideOpen && $('#tasks') && !$('#tasks').hidden) { S.sideOpen = false; $('#topbar')._html = ''; update(); }
      return;
    }
    // 1 to 9: the option with that number, of the question above the message box.
    if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable && !t.closest?.('.custom-panel') && !overlayOpen() && current().kind === 'session') {
      const pick = $('#questions .question')?.querySelector(`[data-n="${e.key}"]:not(:disabled)`);
      if (pick) { e.preventDefault(); pick.click(); }
      return;
    }
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !overlayOpen()) { e.preventDefault(); focusSearch(); return; }
    if (e.key === '?' && !e.ctrlKey && !e.altKey && !e.metaKey && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable && !overlayOpen()) { e.preventDefault(); openHelp(); }
  });
}

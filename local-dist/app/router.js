// Routes: which view the address opens, and building its frame.
import { groupOpen, rowOpen } from '../activity/rows.js';
import { checkAttention } from './attention.js';
import { renderConnect } from './connect.js';
import {
  buildScreen, buildSpend, buildTools, cancelChoice, closeCtx, closeMenus, closeModal, drafts, ghostObserver,
  keepSpaceAccept, leaveScreen, messageSearch, pullDraft, thread,
} from './services.js';
import { refresh, refreshNative, stateSession, stream } from './sync.js';
import { fitComposer, fitStack } from '../composer/layout.js';
import { setToken } from '../core/api.js';
import { phone } from '../core/device.js';
import { $, trim } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { buildHome } from '../home/folders.js';
import { renderHome, starting } from '../home/start-composer.js';
import { buildInbox } from '../inbox/inbox.js';
import { ensureModels } from '../models/catalog.js';
import { closePicker } from '../models/picker.js';
import { closeThinkMenu } from '../models/thinking-menu.js';
import { loadBg } from '../panel/activity.js';
import { bgFile } from '../panel/advisor.js';
import { loadSub } from '../panel/subagent.js';
import { closeUsage } from '../panel/usage.js';
import { current } from '../sessions/model.js';
import { buildSettings } from '../settings/page.js';
import { renderList } from '../sidebar/list.js';
import { setNav, syncNav } from '../sidebar/navigation.js';
import { railObserver } from '../thread/prompt-rail.js';
import { loadPreview, update } from '../thread/view.js';
import { ICON_PLUS } from '../ui/icons.js';
import { closeLightbox } from '../ui/lightbox.js';

export const main = () => $('#main');
export function route() {
  setNav(false);
  if (!S.token) return renderConnect();
  const c = current();
  syncNav(c.kind);
  const view = c.kind + ':' + (c.id || c.file || c.parent || c.engine || '');
  if (view !== S.view) {
    const prev = S.view;
    if (prev === 'inbox:') S.inbox.scroll = $('#inboxRows')?.scrollTop ?? 0;
    thread.keepPlace(prev); messageSearch.leave(view);
    S.view = view; S.lastSig = ''; S.sideCounts = null; S.slash = null; keepSpaceAccept();
    if (prev === 'screen:') leaveScreen();
    // Per-file caches only matter for recently viewed sessions; keep them bounded. The viewed preview moves to the newest end
    // first so the trim can't evict it, and a cached failure is dropped so it is fetched again.
    const pf = c.kind === 'native' ? c.file : c.kind === 'changes' && c.parent.startsWith('f:') ? c.parent.slice(2) : '';
    const pv = pf && S.previews.get(pf);
    if (pv) { S.previews.delete(pf); if (!pv.error) S.previews.set(pf, pv); }
    trim(S.previews, 20); trim(S.subs, 30); trim(S.bg, 30); trim(S.advTx, 60); trim(groupOpen, 2000); trim(rowOpen, 2000);
    build(c); void pullDraft(); checkAttention();
    // /state carries messages only for the viewed session: fetch the new one now instead of on the next poll.
    if (S.store && (stream?.active || (stateSession() && !S.store.sessions.find(x => x.id === stateSession())?.messages))) refresh();
  }
  if (!S.models && !S.modelsLoading) { S.modelsLoading = true; ensureModels().then(() => { S.lastSig = ''; renderList(); update(); if (starting()) renderHome(); }).catch(() => {}).finally(() => { S.modelsLoading = false; }); }
  update();
  renderList();
}
function build(c) {
  if (c.kind === 'inbox') return buildInbox();
  if (c.kind === 'home') return buildHome();
  if (c.kind === 'settings') return buildSettings();
  if (c.kind === 'tools') return buildTools();
  if (c.kind === 'spend') return buildSpend();
  if (c.kind === 'screen') return buildScreen();
  main().innerHTML = `
      <div class="chat-head${c.kind === 'session' ? ' session-head' : ''}">
        <div class="topbar" id="topbar"></div>
        <div class="chat-plan" id="chatPlan" hidden></div>
        <button type="button" class="jump-latest" id="jumpLatest" data-act="jumpLatest" aria-label="Jump to the latest output" hidden><span aria-hidden="true">↓</span> <span id="jumpLatestLabel">Latest</span></button>
      </div>
      <div class="body"><div class="scroller" id="scroller"><div class="thread" id="thread"></div></div><nav class="prompt-rail" id="promptRail" aria-label="Your prompts (Alt+↑/↓)"></nav><aside class="tasks" id="tasks" hidden></aside></div>
      <div class="composer-wrap">
        <section class="btw" id="btw" aria-label="Side question" hidden><div class="btw-head" id="btwHead"></div><div class="btw-body" id="btwBody" aria-live="polite"></div><div id="btwForm"></div></section>
        <div class="extras" id="extras" hidden></div>
        <div class="sr-only" id="alertLive" aria-live="polite"></div>
        <div class="queued-messages" id="queued" hidden></div>
        <div class="status-line" id="statusLine"></div>
        <div class="cli-bar" id="cliBar" hidden></div>
        <div class="slash" id="slash" role="listbox" aria-label="Slash commands" hidden></div>
        <div class="questions" id="questions" aria-live="polite" hidden></div>
        <div class="composer">
          <div class="ghost" id="ghost" aria-hidden="true" hidden></div>
          <textarea id="input" rows="1" enterkeyhint="enter" aria-label="Message OMP" aria-describedby="hint" role="combobox" aria-expanded="false" aria-haspopup="listbox" aria-autocomplete="list" aria-controls="slash"${spell()}></textarea>
          <input id="imageInput" type="file" multiple hidden>
          <div class="attach-preview" id="imagePreview" hidden></div>
          <div class="composer-bar">
            <button type="button" class="btn sm ghost composer-toggle" data-act="composerToggle" aria-expanded="true" aria-controls="composerTools" aria-label="Hide composer options" title="Hide composer options"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/></svg></button>
            <span class="menu plus-menu"><button type="button" class="btn sm ghost plus-btn" data-act="menu" aria-label="Attach and more" title="Attach and more" aria-haspopup="true" aria-expanded="false">${ICON_PLUS}</button><div class="menu-pop">
              <button type="button" data-act="attach">Attach files…</button>
              <span id="commitSlot"></span>
              <div class="plus-chips" id="toolSlot"></div>
              <span id="enhanceModeSlot"></span>
            </div></span>
            <span class="bar-tools" id="composerTools"><span id="modelSlot"></span></span>
            <button type="button" class="btn ghost dismiss-keyboard" data-act="dismissKeyboard" aria-label="Dismiss keyboard" title="Dismiss keyboard"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="2" y="3" width="20" height="12" rx="2"/><path d="M6 7h.1M10 7h.1M14 7h.1M18 7h.1M8 11h8M9 19l3 2 3-2"/></svg></button>
            <span class="bar-end"><span class="sr-only" id="hint"></span><span id="enhanceSlot"></span><span id="buttons"></span></span></div>
        </div>
      </div>`;
  const input = $('#input');
  // Mobile scrolls the chips sideways; browsers skip focus-scrolling for half-visible chips, so scroll them fully in.
  $('.bar-tools')?.addEventListener('focusin', e => e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  input.value = drafts.get(S.view) || '';
  fitComposer(input);
  railObserver.disconnect(); railObserver.observe($('#scroller')); railObserver.observe($('#thread'));
  thread.observe($('#scroller')); fitStack();
  ghostObserver.disconnect(); ghostObserver.observe(input);
  if (c.kind === 'native') loadPreview(c.file);
  if (c.kind === 'sub') { $('.composer').hidden = true; const tools = $('#composerTools'); if (tools) tools.hidden = true; loadSub(c.file, true); return; }
  if (c.kind === 'changes') { $('.composer-wrap').hidden = true; $('#thread').classList.add('wide'); return; }
  loadBg(bgFile(), true);
  // Opening a chat on a phone is for reading; only a tap that asks for it (Other answer, in the inbox) summons the keyboard.
  const reply = S.replyTo === 's:' + c.id; S.replyTo = '';
  if (reply || !phone()) setTimeout(() => { if (reply || $('#questions')?.hidden) input.focus(); }, 0);
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initRouter() {
  window.addEventListener('hashchange', () => {
    // Overlays act on the view they were opened from: close them all when the view changes (a submitting plan review refuses).
    const c = current();
    if (c.kind + ':' + (c.id || c.file || c.parent || '') !== S.view) { cancelChoice(); closePicker(); closeThinkMenu(); closeUsage(); closeCtx(); closeLightbox(); closeMenus(); closeModal(); }
    const t = new URLSearchParams(location.hash.slice(1)).get('token');
    if (t) { history.replaceState(null, '', location.pathname); setToken(t); refreshNative(); return; }
    route();
  });
}

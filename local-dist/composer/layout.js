// The composer's size on every screen, the phone's one-row mode, and the page under an on-screen keyboard.
import { attached } from './images.js';
import { composerMax, phone, phoneMq, syncLean } from '../core/device.js';
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { current } from '../sessions/model.js';
import { renderList } from '../sidebar/list.js';
import { update } from '../thread/view.js';

let vvTall = 0, vvWidth = 0;
function stackBudget() {
  const vv = window.visualViewport, h = vv?.height || window.innerHeight, w = vv?.width || innerWidth;
  if (w !== vvWidth) { vvWidth = w; vvTall = 0; }
  vvTall = Math.max(vvTall, h);
  // A question is what the user is here for: the chat yields to it.
  const asking = $('#questions')?.hidden === false;
  return Math.round(h * (asking ? 0.7 : h < vvTall * 0.8 ? 0.5 : 0.35));
}
export const autosize = el => {
  el.style.height = 'auto';
  let cap = composerMax();
  // The phone composer's draft also stays inside the stack's budget, beside the toolbar under it.
  if (el.id === 'input' && phone()) { const box = el.closest?.('.composer'), chrome = (box?.offsetHeight || 0) - (el.offsetHeight || 0); if (chrome >= 0) cap = Math.max(44, Math.min(cap, stackBudget() - chrome - onComposer() - 8)); }
  el.style.height = Math.min(el.scrollHeight, cap) + 'px';
  if (el.id === 'input') fitStack();
};
// Typing is not the only thing that changes how tall a draft is: re-fit the composer when its width changes (sidebar,
// side panels, rotation, shown again after being hidden) and when the window or the visible area (keyboard) changes the cap.
const fitWidths = new WeakMap();
const fitObserver = new ResizeObserver(entries => { for (const e of entries) { const w = Math.round(e.contentRect.width); if (fitWidths.get(e.target) !== w) { fitWidths.set(e.target, w); autosize(e.target); } } });
export const fitComposer = el => { autosize(el); fitObserver.disconnect(); fitObserver.observe(el); };
// What sits on the phone composer and must stay in view with it: the status line, the queue tab, the first alert row,
// the plugin box and strip (#extras' children). The rest of the alerts (#alertMore) take what the budget leaves.
const outerH = el => {
  if (!el || el.hidden) return 0;
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  return (el.offsetHeight || 0) + (cs ? (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0) : 0);
};
const onComposer = () => {
  const ex = $('#extras');
  let h = outerH($('#statusLine')) + outerH($('#queued'));
  if (ex && !ex.hidden) for (const c of ex.children || []) if (c.id !== 'alertMore') h += outerH(c);
  return h;
};
// The stack's budget is a share of the screen, but it never cuts into the composer and what sits on it: below that
// floor the stack would scroll inside itself, pinned to the composer, and clip the alert rows at its top edge under
// the chat. Over the budget the chat yields instead (.body keeps its minimum); the folded-out alert list is held to
// what the budget leaves (--tray-max, at least two rows) and scrolls in itself.
export const fitStack = () => {
  const wrap = $('.composer-wrap');
  if (!wrap || !phone()) return;
  const budget = stackBudget(), cs = typeof getComputedStyle === 'function' ? getComputedStyle(wrap) : null;
  const floor = outerH($('.composer')) + onComposer() + (cs ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) : 0);
  const more = $('#alertMore'), tray = Math.max(92, budget - floor);
  wrap.style.setProperty?.('--tray-max', Math.round(tray) + 'px');
  wrap.style.setProperty?.('--stack-max', Math.ceil(Math.max(budget, floor + (more && !more.hidden ? Math.min(more.scrollHeight || 0, tray) + 6 : 0))) + 'px');
};
// Mobile keyboards can pan the visual viewport without resizing the layout viewport.
// Fit the whole chat, not just the textarea. Leave pinch zoom and other pages alone.
let chatKeyboardOpen = false;
function fitChatViewport() {
  const v = window.visualViewport, app = $('#app');
  if (!app) return;
  const input = document.activeElement;
  let typing = phone() && input?.id === 'input' && !(v?.scale > 1.01);
  // Android Back can restore the viewport without blurring the textarea.
  // Require a full recovery at the same width, not a toolbar resize or rotation.
  if (typing && v && v.width === vvWidth && vvTall) {
    if (chatKeyboardOpen && v.height >= vvTall * 0.95) {
      typing = false;
      input.blur();
    } else if (v.height < vvTall * 0.8) chatKeyboardOpen = true;
  } else chatKeyboardOpen = false;
  app.classList.toggle('typing', typing);
  if (typing && v) {
    app.style.setProperty('--chat-height', `${v.height}px`);
    app.style.setProperty('--chat-top', `${v.offsetTop}px`);
  }
}
const refit = () => { fitChatViewport(); syncComposerMode(); for (const el of [$('#input'), $('#homePrompt')]) if (el) autosize(el); fitStack(); };

// While OMP works, a phone shrinks the composer to one row (draft, options button, one or two actions), typing or not; the
// chips (model, approvals, +) open under it with the options button and fold again on send. Classes on .composer-wrap switch
// it; nothing is re-rendered. reply: the draft and its actions share a row (not while OMP works with "Shrink the composer"
// off, nor during a shell command); foldable: OMP works and nothing waits for an answer here, or the screen is too low to
// show the answers and the chips; folded: chips hidden;
// has-draft: which of the row's actions show.
export function composerMode(s) {
  const wrap = $('.composer-wrap'), input = $('#input');
  if (!wrap || !input) return;
  const running = s && (s.status === 'running' || s.status === 'queued');
  const reply = phone() && !!s && !s._bash && (!running || S.compactComposer);
  const draft = !!input.value.trim() || attached().length > 0;
  if (S.sending.has(S.view)) wrap._toolsOpen = false;
  // A question keeps the row's tools in view, except where the screen is too low to show its answers as well.
  const foldable = reply && !!running && (!s.uiRequests?.length || window.innerHeight <= 500), folded = foldable && !wrap._toolsOpen;
  const mode = `${draft}${reply}${foldable}${folded}`;
  if (wrap._mode === mode) return;
  wrap._mode = mode;
  // The chat gives or takes the composer's change in height: one at the bottom stays there, others keep what they show.
  const sc = $('#scroller'), stuck = !!sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48;
  wrap.classList.toggle('has-draft', draft);
  wrap.classList.toggle('reply', reply);
  wrap.classList.toggle('foldable', foldable);
  wrap.classList.toggle('folded', folded);
  const tog = $('.composer-toggle');
  if (tog) { const label = folded ? 'Show model, attachments and more' : 'Hide composer options'; tog.setAttribute('aria-expanded', String(!folded)); tog.setAttribute('aria-label', label); tog.title = label; }
  autosize(input); pinStack();
  if (stuck) sc.scrollTop = sc.scrollHeight;
}
// Over its budget the stack scrolls; it rests at its bottom, so what sits on the composer (queue tab, plugin strip) shows
// and older panels scroll away, unless the user scrolled it up (_scrolled, until they scroll back down), a question
// waits for an answer up there, or the focus is in one of those panels.
export function pinStack() {
  const w = $('.composer-wrap'), a = document.activeElement;
  if (!w || !phone()) return;
  fitStack();
  if (w._scrolled || w.scrollHeight <= w.clientHeight || !$('#questions')?.hidden || (a && w.contains(a) && !$('.composer')?.contains(a))) return;
  w.scrollTop = w.scrollHeight;
}
const syncComposerMode = () => { if (current().kind === 'session') composerMode(S.store?.sessions.find(x => x.id === current().id)); };
export function toggleComposer() {
  const wrap = $('.composer-wrap');
  if (!wrap) return;
  wrap._toolsOpen = !wrap._toolsOpen;
  syncComposerMode();
}
// On-screen keyboards shrink only the visual viewport: iOS keeps 100dvh at full height and scrolls the whole page up to
// reveal the focused field, then often leaves that offset behind when the keyboard closes, stranding the composer
// mid-screen under a black gap. The app scrolls inside its own panes, so once the visible area is full height again the
// page belongs at 0. Keyboard up (short) or pinch-zoomed (scale > 1): the page offset is intentional, leave it alone.
const vv = window.visualViewport;

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initLayout() {
  window.visualViewport?.addEventListener('scroll', fitChatViewport);
  addEventListener('resize', refit);
  window.visualViewport?.addEventListener('resize', refit);
  // Crossing into or out of the phone layout changes the composer's buttons and the plugin strip's markup.
  phoneMq?.addEventListener?.('change', () => { refit(); syncLean(); if ($('#inboxRows')) renderList(); S.lastSig = ''; update(); });
  document.addEventListener('focusin', e => {
    if (e.target.id === 'input') fitChatViewport();
    if (e.target.closest?.('.composer')) syncComposerMode();
  });
  // After the focus has gone wherever it goes (a chip's picker, a menu), not in between.
  document.addEventListener('focusout', e => {
    if (e.target.id === 'input') setTimeout(fitChatViewport, 0);
    if (e.target.closest?.('.composer')) setTimeout(syncComposerMode, 0);
  });
  // Keep the keyboard and the row in place until the tap lands.
  document.addEventListener('mousedown', e => {
    if (document.activeElement?.id === 'input' && e.target.closest?.('.reply .composer-toggle, .reply .composer-send')) e.preventDefault();
  });
  if (vv) {
    const unscrollPage = () => {
      if (vv.scale > 1.01 || document.documentElement.clientHeight - vv.height > 1) return;
      if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
    };
    vv.addEventListener('resize', unscrollPage);
    addEventListener('scroll', unscrollPage); // only the page's own scroll reaches window: pane scrolls don't bubble
  }
}

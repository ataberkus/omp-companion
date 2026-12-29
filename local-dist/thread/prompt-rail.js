// One tick per prompt beside the conversation.
import { $, esc, reduceMotion } from '../core/format.js';

// Heights change on re-render, image load, details toggle and resize; the observer covers all of them.
export const railObserver = new ResizeObserver(() => renderPromptRail());
// A prompt's tip is read once per element: a changed message is rendered as a new one, and nothing edits it in place.
const promptTips = new WeakMap();
const promptTip = u => { let t = promptTips.get(u); if (t == null) promptTips.set(u, t = (u.querySelector('.bubble')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Prompt'); return t; };
function renderPromptRail() {
  const rail = $('#promptRail'), sc = $('#scroller');
  if (!rail || !sc) return;
  const base = sc.getBoundingClientRect().top - sc.scrollTop, h = sc.scrollHeight;
  // The current prompt's line, read with the rest before the buttons move: read after, it laid the page out again (the
  // rail is a fixed-width sibling of the scroller, so moving its buttons can't change what is read here).
  const at = sc.scrollTop + sc.clientHeight * 0.3;
  // Prompts are top-level parts of the thread: its children are a few hundred, its nodes tens of thousands.
  const users = h > sc.clientHeight ? [...$('#thread').children].filter(n => n.matches('.msg.user[data-key]')) : [];
  const ticks = users.map(u => ({ key: u.dataset.key, y: Math.round(u.getBoundingClientRect().top - base), tip: promptTip(u) }));
  // Streaming resizes the thread every chunk; only move existing buttons so a click or hover in progress isn't lost to a rebuild.
  const sig = ticks.map(t => t.key + '\n' + t.tip).join('\n\n');
  if (rail._sig !== sig) {
    rail._sig = sig;
    rail.innerHTML = ticks.map((t, i) => `<button type="button" tabindex="-1" data-prompt="${esc(t.key)}" data-tip="${esc(t.tip)}" aria-label="Prompt ${i + 1}: ${esc(t.tip)}"></button>`).join('');
  }
  ticks.forEach((t, i) => { const b = rail.children[i]; b.dataset.y = t.y; b.style.top = (t.y / h * 100).toFixed(2) + '%'; });
  markPromptRail(at);
}
export function markPromptRail(at) {
  const sc = $('#scroller'), ticks = $('#promptRail')?.children;
  if (!sc || !ticks?.length) return;
  at ??= sc.scrollTop + sc.clientHeight * 0.3;
  let cur = null;
  for (const b of ticks) if (+b.dataset.y <= at) cur = b;
  for (const b of ticks) b.classList.toggle('on', b === cur);
}
export function jumpToPrompt(key) {
  const el = $(`#thread [data-key="${CSS.escape(key)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}
export function stepPrompt(dir) {
  const sc = $('#scroller'), ticks = [...($('#promptRail')?.children || [])];
  if (!sc || !ticks.length) return false;
  // A prompt within the top 24px is the current one: a jump parks it 12px down (scroll-margin-top), or less when clamped at the bottom.
  const top = sc.scrollTop;
  const t = dir < 0 ? ticks.filter(b => +b.dataset.y < top - 2).pop() : ticks.find(b => +b.dataset.y > top + 24);
  if (!t) return false;
  jumpToPrompt(t.dataset.prompt);
  return true;
}

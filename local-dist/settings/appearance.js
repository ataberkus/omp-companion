// Theme, density, spell check and formula size.
import { mathInline } from '../app/services.js';
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { current } from '../sessions/model.js';
import { renderSettings } from './page.js';

// Density: compact (the default) or comfortable rows, bars and settings rows. boot.js applies the saved one before paint.
export const density = () => document.documentElement?.dataset?.density === 'comfortable' ? 'comfortable' : 'compact';
export function setDensity(d, save = true) {
  d = d === 'comfortable' ? 'comfortable' : 'compact';
  const root = document.documentElement;
  if (root?.dataset) root.dataset.density = d;
  if (save) try { localStorage.setItem('omp-density', d); } catch {}
  document.querySelectorAll('button[data-density]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.density === d)); b.classList.toggle('on', b.dataset.density === d); });
  if (save && current().kind === 'settings') renderSettings();
  return d;
}
export function setSpellcheck(on) {
  S.spellcheck = !!on;
  try { localStorage.setItem('omp-spellcheck', S.spellcheck ? '1' : '0'); } catch {}
  document.querySelectorAll('textarea[data-prompt]').forEach(t => { t.spellcheck = S.spellcheck; });
  if (current().kind === 'settings') renderSettings();
}
// Theme: follow the system, or always one theme. Saved in this browser; boot.js applies it before the first paint. A theme
// is an entry here (scheme: its picker column) and a [data-theme] block in app.css.
export const THEMES = {
  system: { label: 'System' },
  light: { label: 'Light', scheme: 'light' },
  latte: { label: 'Latte', scheme: 'light' },
  dawn: { label: 'Dawn', scheme: 'light' },
  solarized: { label: 'Solarized', scheme: 'light' },
  'gruvbox-light': { label: 'Gruvbox Light', scheme: 'light' },
  dark: { label: 'Dark', scheme: 'dark' },
  lavender: { label: 'Lavender', scheme: 'dark' },
  mocha: { label: 'Mocha', scheme: 'dark' },
  'tokyo-night': { label: 'Tokyo Night', scheme: 'dark' },
  nord: { label: 'Nord', scheme: 'dark' },
  gruvbox: { label: 'Gruvbox', scheme: 'dark' },
  'rose-pine': { label: 'Rosé Pine', scheme: 'dark' },
};
export const THEME_GROUPS = [['Light themes', 'light'], ['Dark themes', 'dark']].map(([label, scheme]) => [label, Object.keys(THEMES).filter(id => THEMES[id].scheme === scheme)]);
// A miniature of the app in a theme's own colors: its data-theme gives it the theme's tokens.
// System shows light on the left and dark on the right (the nested svg clips to its half).
const themeArt = (id, x = 0, w = 48) => `<svg data-theme="${id}" x="${x}" width="${w}" height="32" viewBox="${x} 0 ${w} 32"><path class="sw-bg" d="M0 0h48v32H0z"/><path class="sw-panel" d="M0 0h14v32H0z"/><path class="sw-muted" d="M3 7h8M3 12h6M3 17h8M20 14h18"/><path class="sw-fg" d="M20 8h22"/><rect class="sw-accent" x="20" y="20" width="22" height="6" rx="3"/></svg>`;
const themeOption = (id, art, desc = '') => `<button type="button" class="theme-opt" data-theme-pick="${id}" aria-pressed="${id === theme}">
    <svg class="theme-swatch" width="48" height="32" viewBox="0 0 48 32" aria-hidden="true">${art}</svg>
    <span class="theme-text"><span class="theme-name">${THEMES[id].label}</span>${desc && `<small>${desc}</small>`}</span>
    <svg class="theme-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button>`;
export const themeOptions = () => themeOption('system', themeArt('light', 0, 24) + themeArt('dark', 24, 24), 'Matches your device')
  + `<div class="theme-cols">${THEME_GROUPS.map(([label, ids]) => `<div class="theme-col" role="group" aria-label="${label}"><div class="theme-head" aria-hidden="true">${label}</div>${ids.map(id => themeOption(id, themeArt(id))).join('')}</div>`).join('')}</div>`;
function applyTheme(t) {
  if (!Object.hasOwn(THEMES, t)) t = 'system';
  const root = document.documentElement;
  if (root?.dataset) { if (t === 'system') delete root.dataset.theme; else root.dataset.theme = t; }
  const b = $('#themeBtn');
  if (b) b.innerHTML = `Theme <small>${THEMES[t].label}</small>`;
  return t;
}
export function setTheme(t) {
  theme = applyTheme(t);
  try { localStorage.setItem('omp-theme', theme); } catch {}
  window.ompDesktopThemeChanged?.();
  document.querySelectorAll('[data-theme-pick]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themePick === theme)));
  if (current().kind === 'settings') renderSettings();
}
export let theme = 'system'; try { theme = localStorage.getItem('omp-theme') || 'system'; } catch {}
// Formula size: a slider opened from the menu at the bottom of the sidebar (More on phones) scales every rendered formula through
// --math-scale, so nothing re-renders. Saved in this browser; the popover previews a formula at the chosen size.
const MATH_PREVIEW = String.raw`f(t)=\dfrac{e^{t}-e^{-2t}}{t}`;
export function showMathPreview() { const p = $('#mathPreview'); if (p && $('#mathSize')?.classList.contains('open')) p.innerHTML = mathInline(MATH_PREVIEW, '$' + MATH_PREVIEW + '$'); }
function setMathScale(pct, save) {
  pct = Math.round(Math.max(80, Math.min(200, Number(pct) || 100)) / 5) * 5;
  document.documentElement?.style?.setProperty('--math-scale', String(pct / 100));
  const r = $('#mathScale'), o = $('#mathScaleOut');
  if (r) { r.value = String(pct); r.setAttribute('aria-valuetext', pct + '%'); }
  if (o) o.textContent = pct + '%';
  if (save) try { localStorage.setItem('omp-math-scale', String(pct)); } catch {}
}
let mathScale = 100; try { mathScale = localStorage.getItem('omp-math-scale') || 100; } catch {}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initAppearance() {
  theme = applyTheme(theme);
  // ↑/↓ walk the picker like any menu; ←/→ cross between its light and dark columns.
  $('#themeMenu')?.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const cols = [...e.currentTarget.querySelectorAll('.theme-col')].map(c => [...c.querySelectorAll('button')]), i = cols.find(c => c.includes(e.target))?.indexOf(e.target);
    if (i === undefined) return;
    const to = cols[e.key === 'ArrowRight' ? 1 : 0];
    e.preventDefault();
    to[Math.min(i, to.length - 1)].focus();
  });
  setMathScale(mathScale);
  $('#mathScale')?.addEventListener('input', e => setMathScale(e.target.value, true));
  $('#mathScaleReset')?.addEventListener('click', () => setMathScale(100, true));
  setDensity(density(), false);
}

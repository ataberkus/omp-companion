// The model picker.
import { refresh } from '../app/sync.js';
import { composerIcons } from '../composer/queue.js';
import { api } from '../core/api.js';
import { $, esc, fmtTokens } from '../core/format.js';
import { S } from '../core/state.js';
import { renderHome, starting } from '../home/start-composer.js';
import { ensureModels, favs, newest, recentModels, splitSel, thinkGet, thinkSet } from './catalog.js';
import { modelInfo, modelLabel, modelName, sessionModel } from './labels.js';
import { thinkLevels } from './thinking-menu.js';
import { current } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { keepFocus } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

function pickerRows() {
  const P = S.picker, M = S.models;
  const q = P.q.trim().toLowerCase();
  const pool = M.models.filter(m => !P.provider || m.provider === P.provider);
  const row = (m, badge, thinking) => ({ sel: m.selector, name: m.name, provider: m.provider, badge, thinking: thinking || '', m });
  if (q) {
    const words = q.split(/\s+/);
    const hits = pool.filter(m => { const t = (m.name + ' ' + m.selector).toLowerCase(); return words.every(w => t.includes(w)); });
    const score = m => (m.name.toLowerCase().startsWith(q) ? 0 : m.id.toLowerCase().startsWith(q) ? 1 : 2) + (m.provider === 'openrouter' ? 0.5 : 0);
    const fav = new Set(favs());
    return [{ label: `${hits.length} match${hits.length === 1 ? '' : 'es'}`, pp: 'sel', rows: hits.sort((a, b) => fav.has(b.selector) - fav.has(a.selector) || score(a) - score(b) || newest(a, b)).slice(0, 300).map(m => row(m)) }];
  }
  const sections = [];
  if (!P.provider) {
    const def = splitSel(M.roles.default);
    if (P.ctx.allowDefault) sections.push({ label: 'Default', rows: [{ sel: '', name: 'OMP default', provider: def.sel ? modelLabel(def.sel, def.thinking) : 'from your OMP config', badge: '', isDefault: true, thinking: '', m: modelInfo(def.sel) }] });
    const fv = favs().map(sel => modelInfo(sel)).filter(Boolean).map(m => row(m));
    if (fv.length) sections.push({ label: '★ Favorites', pp: 'provider', rows: fv });
    // Roles sharing a model and reasoning level are one row: picking it applies the same selection either way.
    const roles = new Map();
    for (const [r, v] of Object.entries(M.roles || {})) {
      if (['image', 'vision'].includes(r)) continue;
      const s = splitSel(v), m = modelInfo(s.sel), k = s.sel + '\n' + s.thinking;
      if (!m) continue;
      if (roles.has(k)) roles.get(k).badge += ', ' + r; else roles.set(k, row(m, r, s.thinking));
    }
    if (roles.size) sections.push({ label: 'Your OMP roles', pp: 'provider', rows: [...roles.values()] });
    const rec = recentModels().filter(([sel, th]) => !roles.has(sel + '\n' + (th || ''))).map(([sel, th]) => { const m = modelInfo(sel); return m && row(m, '', th); }).filter(Boolean);
    if (rec.length) sections.push({ label: 'Recently used', pp: 'provider', rows: rec });
  }
  for (const prov of providerOrder()) {
    if (P.provider && prov !== P.provider) continue;
    const ms = pool.filter(m => m.provider === prov);
    if (ms.length) sections.push({ label: prov, pp: 'id', rows: ms.sort(newest).map(m => row(m)) });
  }
  return sections;
}
function providerOrder() {
  const M = S.models;
  const pref = new Set(Object.values(M.roles || {}).map(v => splitSel(v).sel.split('/')[0]));
  const all = [...new Set(M.models.map(m => m.provider))];
  return all.sort((a, b) => (pref.has(b) - pref.has(a)) || (a === 'openrouter') - (b === 'openrouter') || a.localeCompare(b));
}
// Touch screens: no keyboard pops up over the list on open, a tap selects a row so its reasoning levels show before
// "Use model" applies it, and a quick-switch strip offers roles, favorites and recent models. Guarded: tests have no matchMedia.
const touchUI = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
// Roles, then favorites, then recently used: one chip per model and reasoning level.
function quickModels() {
  const out = [], seen = new Set();
  const add = (sel, thinking, badge) => {
    const m = modelInfo(sel), k = sel + '\n' + thinking;
    if (!m || seen.has(k)) return;
    seen.add(k); out.push({ sel, thinking, badge, name: m.name });
  };
  for (const r of ['default', 'smol', 'slow']) { const v = S.models.roles?.[r]; if (v) { const s = splitSel(v); add(s.sel, s.thinking, r); } }
  for (const sel of favs()) { const m = thinkGet(sel) || ''; add(sel, !m || (modelInfo(sel)?.thinking || []).includes(m) ? m : '', '★'); }
  for (const [sel, th] of recentModels()) add(sel, th || '', '');
  return out.slice(0, 16);
}
export async function openPicker(ctx) {
  S.picker?.unfit?.();
  const touch = touchUI();
  const t0 = ctx.thinking || thinkGet(ctx.model) || ''; S.picker = { ctx, q: '', provider: '', hi: 0, thinking: t0, thinkSel: ctx.model, mem: ctx.model ? { [ctx.model]: t0 } : {}, flat: [], quick: [], touch, tapped: -1, opener: S.picker?.opener || document.activeElement };
  let el = $('#picker');
  if (!el) { el = document.createElement('div'); el.id = 'picker'; el.className = 'picker-wrap'; document.body.appendChild(el); }
  el.innerHTML = `<div class="picker${touch ? ' touch' : ''}" role="dialog" aria-modal="true" aria-label="Choose model"><div class="picker-search"><input id="pickerQ" role="combobox" aria-expanded="true" aria-controls="pickerList" aria-autocomplete="list" aria-label="Search models" placeholder="Search ${S.models ? S.models.models.length : ''} models… (e.g. opus, gpt 6, gemini flash)" autocomplete="off" spellcheck="false"><kbd>Esc</kbd><button type="button" class="picker-close" id="pickerClose" data-pclose aria-label="Close model picker" title="Close">✕</button></div>
      <div class="picker-quick" id="pickerQuick" role="group" aria-label="Quick switch" hidden></div><div class="picker-provs" id="pickerProvs"></div><div class="picker-think" id="pickerThink"></div><div class="picker-list" id="pickerList" role="listbox" aria-label="Models"><div class="working"><span class="spinner"></span> Loading models…</div></div>
      <div class="picker-foot" id="pickerFoot"><span>${touch ? 'Tap a model to see its reasoning levels' : '↑↓ to move · Enter to choose · hover to see reasoning levels'}</span></div></div>`;
  el.hidden = false;
  // A touch keyboard would cover the list: the search box gets focus only when tapped.
  if (touch) $('#pickerClose')?.focus(); else $('#pickerQ').focus();
  // Phones: the sheet follows the visual viewport, so an open keyboard shrinks it instead of covering it.
  const vv = window.visualViewport;
  if (touch && vv && el.style.setProperty) {
    const fit = () => { el.style.setProperty('--pick-top', vv.offsetTop + 'px'); el.style.setProperty('--pick-h', vv.height + 'px'); };
    fit(); vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
    S.picker.unfit = () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); el.style.removeProperty('--pick-top'); el.style.removeProperty('--pick-h'); };
  }
  // One scrolling line of providers: a plain mouse wheel scrolls it sideways.
  const provs = $('#pickerProvs'); if (provs) provs.onwheel = e => { if (e.deltaY && !e.deltaX && provs.scrollWidth > provs.clientWidth) { provs.scrollLeft += e.deltaY; e.preventDefault(); } };
  try { await ensureModels(); } catch (e) { $('#pickerList').innerHTML = `<div class="side-empty">${esc(e.message)}</div>`; return; }
  if (!S.picker) return;
  $('#pickerQ').placeholder = `Search ${S.models.models.length} models… (e.g. opus, gpt 6, gemini flash)`;
  S.picker.hi = -1;
  renderPicker();
}
export function closePicker() {
  const opener = S.picker?.opener;
  S.picker?.unfit?.();
  S.picker = null; const el = $('#picker'); if (el) { el.hidden = true; el.innerHTML = ''; }
  // Return focus unless a pick already moved it somewhere on purpose.
  if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus();
}
export function renderPicker() {
  const P = S.picker;
  if (!P || !S.models) return;
  const counts = new Map();
  for (const m of S.models.models) counts.set(m.provider, (counts.get(m.provider) || 0) + 1);
  keepFocus($('#pickerProvs'), () => { const el = $('#pickerProvs'), x = el.scrollLeft; el.innerHTML = `<button class="chip ${!P.provider ? 'sel' : ''}" data-prov="">All</button>` + providerOrder().map(p => `<button class="chip ${P.provider === p ? 'sel' : ''}" data-prov="${esc(p)}">${esc(p)} <small>${counts.get(p)}</small></button>`).join(''); el.scrollLeft = x; });
  const qe = $('#pickerQuick');
  P.quick = P.touch && !P.q.trim() && !P.provider ? quickModels() : [];
  if (qe) {
    qe.hidden = !P.quick.length;
    keepFocus(qe, () => { const x = qe.scrollLeft; qe.innerHTML = !P.quick.length ? '' : '<span class="muted">Switch to</span>' + P.quick.map((it, i) => { const cur = it.sel === P.ctx.model && it.thinking === (P.ctx.thinking || ''); return `<button type="button" class="chip ${cur ? 'sel' : ''}" data-pquick="${i}" title="${esc(it.sel)}"${cur ? ' aria-current="true"' : ''}>${esc(it.name)}${it.thinking ? ` <small>${esc(it.thinking)}</small>` : ''}${it.badge ? ` <small>${esc(it.badge)}</small>` : ''}</button>`; }).join(''); qe.scrollLeft = x; });
  }
  const sections = pickerRows();
  P.flat = sections.flatMap(s => s.rows);
  if (P.hi < 0) { const cur = P.flat.findIndex(r => r.sel === P.ctx.model); P.hi = cur >= 0 ? cur : 0; }
  P.hi = Math.min(P.hi, P.flat.length - 1);
  let n = 0;
  const fv = new Set(favs());
  // Every row has all five cells so the list-wide subgrid keeps the columns aligned across sections.
  $('#pickerList').innerHTML = sections.map(s => `<div class="picker-sec" role="presentation">${esc(s.label)}</div>` + s.rows.map(r => {
    const i = n++;
    const cur = r.sel === P.ctx.model && (r.isDefault || !r.thinking || r.thinking === P.ctx.thinking);
    const tag = [r.badge, r.thinking].filter(Boolean).join(' · ');
    const pp = r.isDefault || s.pp === 'provider' ? r.provider : s.pp === 'id' ? r.m?.id || r.sel : r.sel;
    return `<div class="picker-line" role="presentation"><button class="picker-row ${i === P.hi ? 'hi' : ''} ${cur ? 'cur' : ''}" id="pick-${i}" role="option" aria-selected="${i === P.hi}" data-pi="${i}"${r.sel ? ` title="${esc(r.sel)}"` : ''}><span class="pn">${esc(r.name)}</span><span class="${tag ? 'tag' : ''}">${esc(tag)}</span>
        <span class="pp">${esc(pp)}</span><span class="pm">${r.m?.reasoning ? '✱' : ''}${r.m?.contextWindow ? ' ' + fmtTokens(r.m.contextWindow) : ''}</span></button>${r.isDefault ? '<span></span>' : `<button type="button" class="fav ${fv.has(r.sel) ? 'on' : ''}" data-fav="${esc(r.sel)}" aria-pressed="${fv.has(r.sel)}" aria-label="Favorite ${esc(r.name)}" title="${fv.has(r.sel) ? 'Remove from favorites' : 'Add to favorites'}">${fv.has(r.sel) ? '★' : '☆'}</button>`}</div>`;
  }).join('')).join('') || '<div class="side-empty">No models match.</div>';
  pickerHi(P.hi)?.scrollIntoView({ block: 'nearest' });
}
// Move the highlight without re-rendering the list, and tell assistive tech which row it is on.
export function pickerHi(i) {
  S.picker.hi = i;
  const old = $('#pickerList .hi'), r = $(`#pickerList [data-pi="${i}"]`), q = $('#pickerQ');
  old?.classList.remove('hi'); old?.setAttribute('aria-selected', 'false');
  r?.classList.add('hi'); r?.setAttribute('aria-selected', 'true');
  if (r) q?.setAttribute('aria-activedescendant', r.id); else q?.removeAttribute('aria-activedescendant');
  renderThink();
  return r;
}
export function renderThink() {
  const P = S.picker;
  const r = P.flat[P.hi];
  if (r && P.thinkSel !== r.sel) { if (P.thinkSel) P.mem[P.thinkSel] = P.thinking; P.thinkSel = r.sel; const m = P.mem[r.sel] ?? thinkGet(r.sel) ?? ''; P.thinking = (!m || (r.m?.thinking || []).includes(m)) ? m : ''; }
  const levels = r?.m?.thinking || [];
  const defLevel = r?.thinking || (r?.isDefault ? splitSel(S.models.roles.default).thinking : '') || S.models.defaultThinking || '';
  keepFocus($('#pickerThink'), () => { $('#pickerThink').innerHTML = !r ? '' : !r.m || !r.m.reasoning || !levels.length
    ? `<span class="muted">${r.m && !r.m.reasoning ? 'This model has no reasoning levels.' : 'Reasoning follows your OMP config.'}</span>`
    : `<span class="muted">Reasoning</span><button class="chip ${!P.thinking ? 'sel' : ''}" data-think="">Default${defLevel ? ` <small>${esc(defLevel)}</small>` : ''}</button>` + levels.map(l => `<button class="chip ${P.thinking === l ? 'sel' : ''}" data-think="${esc(l)}">${esc(l)}</button>`).join(''); });
  // Touch: the footer names the selected model and level and applies them.
  const f = $('#pickerFoot');
  if (P.touch && f) keepFocus(f, () => {
    const th = r && pickThinking(P, r);
    f.innerHTML = `<span class="pf-sel">${!r ? 'No model selected' : `<b>${esc(r.name)}</b>${th ? ' · ' + esc(th) : hasLevels(r) ? ' · default reasoning' : ''}`}</span><button type="button" class="btn primary sm" data-puse${r ? '' : ' disabled'}>Use model</button>`;
  });
}
export const hasLevels = r => !!(r?.m?.reasoning && r.m.thinking?.length);
const pickThinking = (P, r) => P.thinking && (r.m?.thinking || []).includes(P.thinking) ? P.thinking : (r.thinking || '');
export function pickModel(i) {
  const P = S.picker;
  const r = P?.flat[i];
  if (!r) return;
  const thinking = pickThinking(P, r);
  const ctx = P.ctx;
  closePicker();
  ctx.apply(r.sel, thinking);
}
export function modelChip(sel, thinking, fallback, s) {
  const levels = thinkLevels(sel, s);
  const label = sel ? (levels.length || (s?._thinkingLevels && sel === sessionModel(s)) ? modelName(sel) : modelLabel(sel, thinking)) : levels.length ? (S.models?.roles?.default ? 'Default · ' + modelName(splitSel(S.models.roles.default).sel) : 'OMP default') : fallback;
  return `<button class="model-chip" data-act="model" title="Choose model">${composerIcons.model} <span>${esc(label)}</span> ${composerIcons.down}</button>`
    + (levels.length ? `<button class="model-chip think-chip" data-act="thinkMenu" title="Reasoning level" aria-label="Reasoning level: ${esc(thinking || 'default')}" aria-haspopup="true">${composerIcons.think} <span>${esc(thinking || 'default')}</span> ${composerIcons.down}</button>` : '');
}
export function pickerCtx() {
  const c = current();
  if (starting(c)) return { model: S.home.model, thinking: S.home.thinking, allowDefault: true, apply: (sel, th) => { S.home.model = sel; S.home.thinking = th; thinkSet(sel, th); renderHome(); $('#homePrompt')?.focus(); } };
  if (c.kind === 'session') {
    const s = S.store?.sessions.find(x => x.id === c.id);
    if (!s) return null;
    return { model: sessionModel(s), thinking: s.thinking, session: s, allowDefault: false, apply: async (sel, th) => {
      try { await api(`/sessions/${s.id}/command?lean=1`, { type: 'set_model', model: sel, thinking: th }); await refresh(); thinkSet(sel, th); }
      catch (err) { toast(err.message, 'err'); }
      $('#input')?.focus();
    } };
  }
  if (c.kind === 'native') {
    const n = S.native.find(x => x.file === c.file);
    const ch = S.nativeChoice.get(c.file) || { model: n?.model || '', thinking: n?.thinking || '' };
    return { model: ch.model, thinking: ch.thinking, allowDefault: false, apply: (sel, th) => { S.nativeChoice.set(c.file, { model: sel, thinking: th }); thinkSet(sel, th); update(); $('#input')?.focus(); } };
  }
  return null;
}
export async function cycleRole(dir) {
  try { await ensureModels(); } catch (e) { toast(e.message, 'err'); return; }
  const ctx = pickerCtx();
  if (!ctx) return;
  const list = ['default', 'smol', 'slow'].map(name => [name, S.models.roles?.[name]])
    .filter(([, value]) => value && modelInfo(splitSel(value).sel));
  if (!list.length) { toast('No available default, smol, or slow models', 'err'); return; }
  const cur = ctx.model || splitSel(S.models.roles.default || '').sel;
  const curTh = ctx.thinking || (!ctx.model ? splitSel(S.models.roles.default || '').thinking : '');
  // A role without a ":level" suffix matches on the model alone: OMP reports the session's live level, which the role never set.
  const match = ok => list.findIndex(([, v]) => { const s = splitSel(v); return s.sel === cur && ok(s.thinking || ''); });
  let i = match(th => th === curTh);
  if (i < 0) i = match(th => !th);
  const [, val] = list[i < 0 ? (dir < 0 ? list.length - 1 : 0) : (i + dir + list.length) % list.length];
  const s = splitSel(val);
  closePicker();
  ctx.apply(s.sel, s.thinking);
}

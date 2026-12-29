// Settings › Enhance prompt.
import { ENHANCE_MODES, refreshComposer } from '../composer/enhance.js';
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { splitSel } from '../models/catalog.js';
import { modelLabel } from '../models/labels.js';
import { current } from '../sessions/model.js';
import { saveSetting } from './controls.js';
import { renderSettings, rowShown } from './page.js';
import { toast } from '../ui/toast.js';

// ✨ Enhance: the model is OMP's `enhance` role (same entry as the Model roles row, picked with its own level);
// without one it follows the composer's model and reasoning level.
export function enhanceSection() {
  const roles = S.set.data?.settings.find(s => s.key === 'modelRoles'), role = roles?.value?.enhance || '';
  const mode = S.store?.enhanceMode || 'full', tests = !!S.store?.enhanceTests, smoke = !!S.store?.enhanceSmoke, review = !!S.store?.enhanceVideoReview;
  const r = splitSel(role), label = role ? modelLabel(r.sel, r.thinking) || role : "Composer's model";
  const levels = S.models?.thinkingLevels || ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
  // With a role, the row edits the role's `:level` suffix; no suffix means OMP's default level (shown, not offered).
  const lv = r.thinking;
  const opts = !lv ? [['', 'OMP default'], ...levels.map(l => [l, l])] : (levels.includes(lv) ? levels : [lv, ...levels]).map(l => [l, l]);
  const k = 'enhance prompt enhancer ';
  const rows = [
    rowShown(k + 'Mode full spec fast max best ' + ENHANCE_MODES.map(m => m[0] + ' ' + m[1]).join(' '), mode !== 'full') ? `<div class="set-row ${mode !== 'full' ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-mode-name">Mode${mode !== 'full' ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">${esc(ENHANCE_MODES.find(m => m[0] === mode)?.[2] || '')} Used by ✨ and Ctrl+Shift+E, saved by the companion.</div>${mode !== 'full' ? '<div class="set-def">Default: <code>Full spec</code></div>' : ''}</div>
        <div class="set-ctl"><select data-enhmode aria-labelledby="enh-mode-name">${ENHANCE_MODES.map(([v, t]) => `<option value="${v}" ${v === mode ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div></div>` : '',
    rowShown(k + 'Write new tests testing typecheck lint build', tests) ? `<div class="set-row ${tests ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-tests-name">Write new tests${tests ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">The enhanced prompt asks the agent to add tests for the new behaviour. Off: it only runs the repo's existing typecheck, lint, tests or build. Applies to every mode.</div>${tests ? '<div class="set-def">Default: <code>off</code></div>' : ''}</div>
        <div class="set-ctl"><label class="switch"><input type="checkbox" data-enhtests aria-labelledby="enh-tests-name" ${tests ? 'checked' : ''}><span></span></label></div></div>` : '',
    rowShown(k + 'Allow smoke runs app dev server browser', smoke) ? `<div class="set-row ${smoke ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-smoke-name">Allow smoke runs${smoke ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">The enhanced prompt lets the agent start the app, a dev server or a browser once to check the change. These runs can freeze the computer. Off: no smoke runs. Applies to every mode.</div>${smoke ? '<div class="set-def">Default: <code>off</code></div>' : ''}</div>
        <div class="set-ctl"><label class="switch"><input type="checkbox" data-enhsmoke aria-labelledby="enh-smoke-name" ${smoke ? 'checked' : ''}><span></span></label></div></div>` : '',
    rowShown(k + 'Preview before render video review render frames', review) ? `<div class="set-row ${review ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-review-name">Preview before render${review ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">For a requested final render, the enhanced prompt asks the agent to inspect key frames and preview the riskiest movement at low resolution before the final export. Takes extra rendering time. Off: no extra previews. Applies to Video only.</div>${review ? '<div class="set-def">Default: <code>off</code></div>' : ''}</div>
        <div class="set-ctl"><label class="switch"><input type="checkbox" data-enhreview aria-labelledby="enh-review-name" ${review ? 'checked' : ''}><span></span></label></div></div>` : '',
    rowShown(k + 'Model role composer', !!role) ? `<div class="set-row ${role ? 'mod' : ''}"><div class="set-info"><div class="set-name" id="enh-model-name">Model${role ? '<span class="tag mod">changed</span>' : ''}</div><div class="set-desc">Composer's model: the model of the session (or New session) you enhance in. A picked model is saved as OMP's <code>enhance</code> model role, together with its reasoning level.</div></div>
        <div class="set-ctl">${roles ? `<button class="model-chip" data-mmkey="modelRoles" data-mmname="enhance" title="${esc(role || "Composer's model")}" aria-label="Enhance model: ${esc(label)}"><span aria-hidden="true">◆</span> <span>${esc(label)}</span> <span aria-hidden="true">▾</span></button>${role ? `<button class="btn sm ghost" data-mmdel="modelRoles" data-mmname="enhance">Use composer's model</button>` : ''}` : '<span class="muted">Needs OMP settings</span>'}</div></div>` : '',
    rowShown(k + 'Reasoning level thinking', !!role) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="enh-think-name">Reasoning level</div><div class="set-desc">${role ? `Saved with the <code>enhance</code> model role${lv ? '' : '. None set: OMP\'s default level applies, which may be slow. Pick one'}.` : "The composer's reasoning level: the level picked for the session (or New session) you enhance in."}</div></div>
        <div class="set-ctl">${role ? `<select data-enhthinking aria-labelledby="enh-think-name">${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === lv ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : '<span class="muted">Composer\'s level</span>'}</div></div>` : '',
  ].join('');
  return rows ? `<section class="set-group" id="sg-enhance"><h2>✨ Enhance <small>prompt enhancer</small></h2>${rows}</section>` : '';
}
export function saveEnhanceThinking(thinking) {
  const x = S.set.data?.settings.find(s => s.key === 'modelRoles'), role = x?.value?.enhance;
  if (role && thinking) saveSetting('modelRoles', { ...x.value, enhance: splitSel(role).sel + ':' + thinking });
}
// Applied at once (✨ title, every composer's picker), then saved; a failed save puts the previous mode back.
export async function saveEnhanceMode(mode) {
  const prev = S.store?.enhanceMode || 'full';
  const redraw = () => { if (current().kind === 'settings') renderSettings(); else refreshComposer(); };
  if (S.store) S.store.enhanceMode = mode;
  redraw();
  try { await api('/enhance-mode', { mode }); }
  catch (e) { if (S.store) S.store.enhanceMode = prev; toast(e.message, 'err'); redraw(); }
}
// Write new tests / Allow smoke runs / Preview before render: applied at once, then saved; a failed save puts the previous value back.
export async function saveEnhanceCheck(key, on) {
  const prop = { tests: 'enhanceTests', smoke: 'enhanceSmoke', videoReview: 'enhanceVideoReview' }[key], prev = !!S.store?.[prop];
  if (S.store) S.store[prop] = on;
  renderSettings();
  try { await api('/enhance-mode', { [key]: on }); }
  catch (e) { if (S.store) S.store[prop] = prev; toast(e.message, 'err'); renderSettings(); }
}

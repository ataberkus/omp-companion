// A setting's row and its control, and saving it.
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { ensureModels, forgetModels, splitSel } from '../models/catalog.js';
import { modelLabel } from '../models/labels.js';
import { openPicker } from '../models/picker.js';
import { current } from '../sessions/model.js';
import { enhanceSection } from './enhance-section.js';
import { placeSettings, redrawRow, renderSettings, renderSettingsChrome, setId } from './page.js';
import { MODEL_MAPS, fmtVal, human, stringList } from './values.js';
import { toast } from '../ui/toast.js';

export function settingRow(x) {
  const id = setId(x.key), long = x.description?.length > 220, open = S.set.descOpen.has(x.key);
  return `<div class="set-row ${x.modified ? 'mod' : ''}${S.set.saving.has(x.key) ? ' saving' : ''}" data-row="${esc(x.key)}">
      <div class="set-info"><div class="set-name" id="${id}-name">${x.key.includes('.') ? `<span class="set-parent">${esc(x.key.split('.').slice(0, -1).map(human).join(' › '))} ›</span>` : ''}${esc(human(x.key))}${x.modified ? '<span class="tag mod">changed</span>' : ''}</div><button type="button" class="btn-reset" data-copy-text="${esc(x.key)}" title="Copy key" aria-label="Copy key ${esc(x.key)}"><code class="set-key">${esc(x.key)}</code></button>
        ${x.description ? `<div class="set-desc${long ? ' long' : ''}${open ? ' open' : ''}" id="${id}-desc">${esc(x.description)}</div>${long ? `<button type="button" class="btn-reset set-more muted" data-desc aria-expanded="${open}" aria-controls="${id}-desc">${open ? 'Show less' : 'Show more'}</button>` : ''}` : ''}
        ${x.modified && !x.sensitive && x.default !== undefined ? `<div class="set-def">Default: <code>${esc(fmtVal(x.default).slice(0, 200))}</code></div>` : ''}</div>
      <div class="set-ctl">${settingControl(x)}${x.modified || (x.sensitive && x.isSet) ? `<button class="btn sm ghost" data-setreset="${esc(x.key)}" title="Remove from config.yml and use OMP's default" aria-label="Reset ${esc(human(x.key))}">Reset</button>` : ''}</div></div>`;
}
function settingControl(x) {
  const k = esc(x.key), v = x.value, lb = `aria-labelledby="${setId(x.key)}-name"`;
  if (x.choices?.length) {
    const options = x.choices.map(o => `<option value="${esc(o.value)}"${v === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
    if (x.key === 'live.voice') return `<input data-set="${k}" data-kind="string" ${lb} value="${esc(v ?? '')}" placeholder="Account default" list="liveVoices" spellcheck="false"><datalist id="liveVoices">${options}</datalist>`;
    return `<select data-set="${k}" data-kind="string" ${lb}>${v && !x.choices.some(o => o.value === v) ? `<option selected>${esc(v)}</option>` : ''}${options}</select>`;
  }
  if (x.sensitive) return `<input type="password" data-set="${k}" data-kind="string" ${lb} placeholder="${x.isSet ? '•••••• set. Type to replace' : x.type === 'record' || x.type === 'array' ? 'Not set (JSON)' : 'Not set'}" autocomplete="new-password">`;
  if (x.type === 'boolean') return `<label class="switch"><input type="checkbox" data-set="${k}" data-kind="boolean" ${lb} ${v ? 'checked' : ''}><span></span></label>`;
  if (x.type === 'enum' || x.options) {
    const opts = [...(x.options || [])];
    if (v !== undefined && !opts.includes(String(v))) opts.unshift(String(v));
    return `<select data-set="${k}" data-kind="string" ${lb}>${v === undefined ? '<option value="" selected>Not set</option>' : ''}${opts.map(o => `<option ${String(v) === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  }
  if (x.type === 'number') return `<input type="number" step="any" data-set="${k}" data-kind="number" ${lb} value="${v ?? ''}" placeholder="Not set">`;
  if (x.type === 'record' && MODEL_MAPS.has(x.key)) {
    const entries = Object.entries(v || {});
    return `<div class="model-map">${entries.map(([name, sel]) => { const s = splitSel(sel), label = modelLabel(s.sel, s.thinking) || sel; return `<div class="mm-row"><span class="mm-name">${esc(name)}</span><button class="model-chip" data-mmkey="${k}" data-mmname="${esc(name)}" title="${esc(sel)}" aria-label="${esc(name)} model: ${esc(label)}"><span aria-hidden="true">◆</span> <span>${esc(label)}</span> <span aria-hidden="true">▾</span></button><button class="btn sm ghost" data-mmdel="${k}" data-mmname="${esc(name)}" title="Remove" aria-label="Remove ${esc(name)}">✕</button></div>`; }).join('')}
        <form class="mm-add" data-mmadd="${k}"><input placeholder="${x.key === 'modelRoles' ? 'Add role (e.g. plan, commit)' : 'Add agent name'}" aria-label="${x.key === 'modelRoles' ? 'New role name' : 'New agent name'}" spellcheck="false"><button class="btn sm">Add…</button></form></div>`;
  }
  // One-per-line only when the value is (or defaults to) a list of strings; empty lists of objects need the JSON editor.
  if (x.type === 'array' && (v === undefined || stringList(v)) && (v?.length || (stringList(x.default) && x.default.length))) return `<textarea data-set="${k}" data-kind="lines" ${lb} rows="${Math.min(8, Math.max(2, (v || []).length + 1))}" placeholder="One per line" spellcheck="false">${esc((v || []).join('\n'))}</textarea>`;
  if (x.type === 'array' || x.type === 'record') return `<textarea data-set="${k}" data-kind="json" ${lb} rows="${Math.min(10, Math.max(2, JSON.stringify(v ?? (x.type === 'array' ? [] : {}), null, 2).split('\n').length))}" spellcheck="false">${esc(JSON.stringify(v ?? (x.type === 'array' ? [] : {}), null, 2))}</textarea>`;
  return `<input data-set="${k}" data-kind="string" ${lb} value="${esc(v ?? '')}" placeholder="Not set" spellcheck="false">`;
}
export async function saveSetting(key, value, reset) {
  S.set.saving.add(key);
  document.querySelector(`[data-row="${CSS.escape(key)}"]`)?.classList.add('saving');
  try {
    S.set.data = placeSettings(await api(reset ? '/settings/reset' : '/settings', reset ? { key } : { key, value }));
    S.set.saving.delete(key); S.advCfg = null;
    redrawRow(key, true);
    const es = $('#sg-enhance'); if (key === 'modelRoles' && es) es.outerHTML = enhanceSection();
    toast(reset ? `Reset ${key}` : `Saved ${key}`);
    if (/^modelRoles$|^defaultThinkingLevel$|^enabledModels$|Providers$/.test(key)) { forgetModels(); ensureModels().then(() => { if (current().kind === 'settings') renderSettings(); }, () => {}); }
    if (current().kind === 'settings') renderSettingsChrome();
  } catch (e) {
    S.set.saving.delete(key);
    toast(e.message, 'err');
    redrawRow(key);
  }
}
export function settingInput(el) {
  const key = el.dataset.set, kind = el.dataset.kind;
  const x = S.set.data?.settings.find(s => s.key === key);
  if (!x) return;
  if (kind === 'boolean') return saveSetting(key, el.checked);
  const raw = el.value;
  if (kind === 'number') { if (el.validity?.badInput) return toast('Enter a number', 'err'); if (raw.trim() === '') return x.value === undefined ? null : saveSetting(key, null, true); const n = Number(raw); if (!isFinite(n)) return toast('Enter a number', 'err'); return n === x.value ? null : saveSetting(key, n); }
  if (kind === 'lines') { const list = raw.split('\n').map(s => s.trim()).filter(Boolean); return JSON.stringify(list) === JSON.stringify(x.value || []) ? null : saveSetting(key, list); }
  if (kind === 'json') { let v; try { v = JSON.parse(raw); } catch { el.classList.add('bad'); return toast('That is not valid JSON', 'err'); } el.classList.remove('bad'); return JSON.stringify(v) === JSON.stringify(x.value) ? null : saveSetting(key, v); }
  if (x.sensitive) {
    if (!raw) return;
    let v = raw;
    if (x.type === 'record' || x.type === 'array') { try { v = JSON.parse(raw); } catch { return toast('That is not valid JSON', 'err'); } }
    el.value = ''; return saveSetting(key, v);
  }
  if (raw === '' && x.value !== undefined) return saveSetting(key, null, true);
  if (raw !== (x.value ?? '')) return saveSetting(key, raw);
}
export function pickMapModel(key, name) {
  const x = S.set.data?.settings.find(s => s.key === key);
  if (!x) return; // settings are reloading: saving now would replace the whole map
  const cur = splitSel((x.value || {})[name] || '');
  openPicker({ model: cur.sel, thinking: cur.thinking, allowDefault: false, apply: (sel, th) => {
    const y = S.set.data?.settings.find(s => s.key === key);
    if (!y) return toast('Settings are reloading. Try again in a moment.', 'err');
    saveSetting(key, { ...(y.value || {}), [name]: sel + (th ? ':' + th : '') });
  } });
}

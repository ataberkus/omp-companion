// Available models, favourites and remembered thinking levels.
import { api } from '../core/api.js';
import { S } from '../core/state.js';
import { items } from '../sessions/model.js';

// One /models request at a time: Settings, route() and the picker can all ask at once.
let modelsReq = null;
export const forgetModels = () => { S.models = null; modelsReq = null; };
export function ensureModels() {
  if (S.models) return Promise.resolve(S.models);
  return modelsReq ||= api('/models').then(m => (S.models = m)).finally(() => { modelsReq = null; });
}
export const splitSel = v => { const m = String(v || '').match(/^(.*?)(?::(off|minimal|low|medium|high|xhigh|max|auto))?$/); return { sel: m[1], thinking: m[2] || '' }; };
export function recentModels() {
  const seen = new Map();
  for (const it of items()) if (it.model && !seen.has(it.model)) seen.set(it.model, it.thinking || '');
  return [...seen].slice(0, 8);
}
// Higher version numbers first, so the latest models are at the top of each list.
export const newest = (a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' });
export const favs = () => { try { return JSON.parse(localStorage.getItem('omp-fav-models') || '[]'); } catch { return []; } };
export const toggleFav = sel => { const f = favs(), i = f.indexOf(sel); i >= 0 ? f.splice(i, 1) : f.unshift(sel); try { localStorage.setItem('omp-fav-models', JSON.stringify(f)); } catch {} };
const thinkMem = () => { try { return JSON.parse(localStorage.getItem('omp-think-levels') || '{}'); } catch { return {}; } };
export const thinkGet = sel => sel ? thinkMem()[sel] : undefined;
export const thinkSet = (sel, th) => { if (!sel) return; try { const m = thinkMem(); m[sel] = th || ''; localStorage.setItem('omp-think-levels', JSON.stringify(m)); } catch {} };

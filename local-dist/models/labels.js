// Model names as the dashboard shows them.
import { S } from '../core/state.js';
import { index } from '../sessions/model.js';

export const sessionModel = s => s.modelSelector || (s.provider && s.model && s.model !== 'OMP default' ? s.provider + '/' + s.model : '');
const modelIdx = new WeakMap(); // models array → selector → model, for the same reason (~750 models)
export const modelInfo = sel => { const arr = S.models?.models; if (!arr) return undefined; let m = modelIdx.get(arr); if (!m) modelIdx.set(arr, m = index(arr, x => x.selector)); return m.get(sel); };
export const modelName = sel => { if (!sel) return ''; const m = modelInfo(sel); return m ? m.name : sel.slice(sel.indexOf('/') + 1); };
export const modelLabel = (sel, thinking) => sel ? modelName(sel) + (thinking && thinking !== 'off' ? ' · ' + thinking : '') : '';

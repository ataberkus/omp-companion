// Interface preferences kept in this browser and synced through the companion.
import { stateSeq, stateShown } from '../app/sync.js';
import { api } from './api.js';
import { S } from './state.js';
import { renderList } from '../sidebar/list.js';
import { toast } from '../ui/toast.js';

// Sidebar layout (project-group order, collapsed groups) lives in workspace.json (store.ui), so every device shares it.
// A change shows at once from S.uiLocal until the companion's state carries it. Until a companion has saved one, this
// browser's earlier copy (omp-group-order / omp-collapsed) applies, and the first dashboard to load uploads it.
const UI_LS = { groupOrder: 'omp-group-order', collapsed: 'omp-collapsed' };
const lsList = k => { try { const a = JSON.parse(localStorage.getItem(UI_LS[k]) || '[]'); return Array.isArray(a) ? a.filter(x => typeof x === 'string') : []; } catch { return []; } };
S.uiLocal = {};
export const uiGet = k => { const l = S.uiLocal[k]; if (l) return l.v; const v = S.store?.ui?.[k]; return Array.isArray(v) ? v : lsList(k); };
// `body`: what the companion is sent, by default the whole list. Its reply, the list as saved (with other devices'
// changes too), is shown from then on unless a newer change here is on its way; a state asked for after the reply
// (`after`, a stateSeq) has the change, so syncUi then lets the store's list show.
export function uiSet(k, v, body = { [k]: v }) {
  const l = S.uiLocal[k] = { v, at: Date.now() };
  api('/ui', body).then(ui => {
    if (S.uiLocal[k] !== l) return;
    l.after = stateSeq;
    if (Array.isArray(ui?.[k]) && JSON.stringify(ui[k]) !== JSON.stringify(v)) { l.v = ui[k]; renderList(); }
  }, e => toast(e.message, 'err'));
}
// After each state: drop local overrides the companion now reflects (or that are stale), and migrate this browser's layout once.
export function syncUi() {
  const ui = S.store?.ui;
  if (!ui) return;
  for (const k of Object.keys(S.uiLocal)) { const l = S.uiLocal[k]; if (JSON.stringify(ui[k]) === JSON.stringify(l.v) || stateShown > l.after || Date.now() - l.at > 15000) delete S.uiLocal[k]; }
  for (const k of Object.keys(UI_LS)) if (ui[k] === null && !S.uiLocal[k]) uiSet(k, lsList(k));
}

// Pinning and archiving sessions.
import { api } from '../core/api.js';
import { S } from '../core/state.js';
import { renderHome, starting } from '../home/start-composer.js';
import { renderList } from '../sidebar/list.js';
import { toast } from '../ui/toast.js';

// Archived and pinned exclude each other (the server clears one when the other is set). Undo restores the
// previous mark: re-setting the other one when it was on, otherwise reverting this one.
const MARKS = { archived: { path: '/archive', other: 'pinned', msg: on => on ? 'Session archived' : 'Session restored' }, pinned: { path: '/pin', other: 'archived', msg: on => on ? 'Session pinned' : 'Session unpinned' } };
async function setMark(field, key, on, undoable) {
  const { path, other, msg } = MARKS[field];
  const prev = { archived: S.store.archived || [], pinned: S.store.pinned || [] };
  S.store[field] = on ? [...new Set([...prev[field], key])] : prev[field].filter(k => k !== key);
  if (on) S.store[other] = prev[other].filter(k => k !== key);
  renderList(); if (starting()) renderHome();
  try {
    const r = await api(path, { key, [field]: on });
    S.store.archived = r.archived; S.store.pinned = r.pinned;
    renderList();
    if (undoable) toast(msg(on), '', { label: 'Undo', run: () => on && prev[other].includes(key) ? setMark(other, key, true, false) : setMark(field, key, !on, false) });
  } catch (e) { Object.assign(S.store, prev); renderList(); toast(e.message, 'err'); }
}
export const setArchived = (key, archived, undoable = true) => setMark('archived', key, archived, undoable);
export const setPinned = (key, pinned, undoable = true) => setMark('pinned', key, pinned, undoable);

// Reordering project groups by dragging.
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { renderList } from './list.js';
import { moveGroup } from './organize.js';

// Project headers reorder by drag. Their own data type keeps them apart from file drops (hasFiles) and other drags.
// S.groupDrag: dragged group key while dragging (sidebar renders are held), '' once dropped, null when idle.
const GROUP_DRAG = 'application/x-omp-group';
const isGroupDrag = e => !!S.groupDrag && [...(e.dataTransfer?.types || [])].includes(GROUP_DRAG);
const clearDropMark = () => document.querySelectorAll('#list .drop-before, #list.drop-end').forEach(n => n.classList.remove('drop-before', 'drop-end'));
// The header a drop lands in front of: the hovered header in its upper half, else the next header; null is the end.
function groupDropTarget(e) {
  let n = e.target.closest?.('#list > *');
  if (n?.classList.contains('group-head')) { const r = n.getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) return n; }
  for (n = n?.nextElementSibling; n && !n.classList.contains('group-head'); n = n.nextElementSibling);
  return n || null;
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initGroupDrag() {
  document.addEventListener('dragstart', e => {
    const head = e.target.closest?.('#list .group-head[draggable="true"]');
    if (!head || !e.dataTransfer) return;
    S.groupDrag = head.querySelector('[data-group]').dataset.group;
    e.dataTransfer.setData(GROUP_DRAG, S.groupDrag);
    e.dataTransfer.effectAllowed = 'move';
    head.classList.add('dragging');
  });
  document.addEventListener('dragover', e => {
    if (!isGroupDrag(e) || !e.target.closest?.('#list')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const head = groupDropTarget(e);
    clearDropMark();
    (head || $('#list')).classList.add(head ? 'drop-before' : 'drop-end');
  });
  document.addEventListener('drop', e => {
    if (!isGroupDrag(e)) return;
    e.preventDefault();
    const key = S.groupDrag, inList = e.target.closest?.('#list'), head = inList && groupDropTarget(e);
    clearDropMark(); document.querySelector('#list .dragging')?.classList.remove('dragging'); // the header element survives the re-render
    S.groupDrag = '';
    if (inList) moveGroup(key, head ? head.querySelector('[data-group]').dataset.group : null);
  });
  document.addEventListener('dragend', () => {
    if (S.groupDrag == null) return;
    clearDropMark(); document.querySelector('#list .dragging')?.classList.remove('dragging');
    S.groupDrag = null; S.groupDragEnd = Date.now();
    renderList(); // applies polls held back during the drag
  });
}

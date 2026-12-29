// Menus of sidebar rows and workspaces.
import { askText, contextMenu, showContextMenu } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { api } from '../core/api.js';
import { base, esc, norm } from '../core/format.js';
import { S } from '../core/state.js';
import { newSession } from '../home/new-session.js';
import { WS_COLORS, pathColor, projectAt } from '../sessions/model.js';
import { setFocus } from './organize.js';
import { midPath } from '../thread/context-meta.js';
import { copy } from '../ui/clipboard.js';
import { toast } from '../ui/toast.js';

// Touch screens cannot hover a row to reveal its pin, archive and delete buttons: the row's ⋯ (a pin when pinned) lists
// them. Delete worktree and branch (Delete folder copy) stays its own action: it keeps the transcript in history, while
// Delete conversation also erases the conversation and its engine's transcript.
export function openRowMenu(btn) {
  const key = btn.dataset.rowmenu, row = btn.closest('.item-row'), pin = row?.querySelector('[data-pin]'), arch = row?.querySelector('[data-archive]'), del = row?.querySelector('[data-convdelete]');
  const wt = arch && del?.dataset.wt;
  const m = contextMenu(btn, btn.getAttribute('aria-label'), 'row-menu'); m._row = key;
  m.innerHTML = (pin ? `<button role="menuitem" data-pin="${esc(key)}" data-unpin="${esc(pin.dataset.unpin)}">${esc(pin.title)}</button>` : '')
    + (arch ? `<button role="menuitem" data-archive="${esc(key)}" data-restore="${esc(arch.dataset.restore)}">${esc(arch.title)}</button>` : '')
    + `<button role="menuitem" data-newtab="${esc(key)}">Open in new tab</button>`
    + (wt ? `<button role="menuitem" class="danger" data-wtdelete="${esc(del.dataset.convdelete)}" title="Frees its disk space; the transcript stays in history">${wt === 'copy' ? 'Delete folder copy…' : 'Delete worktree and branch…'}</button>` : '')
    + (del ? `<button role="menuitem" class="danger" data-convdelete="${esc(del.dataset.convdelete)}">Delete conversation…</button>` : '')
    + (row?.querySelector('[data-copycancel]') ? `<button role="menuitem" class="danger" data-copycancel="${esc(row.querySelector('[data-copycancel]').dataset.copycancel)}">Cancel folder copy…</button>` : '');
  showContextMenu(m);
}
// The ⋯ on a project header: focus, start, rename, colour, branch, terminal, hide. A folder known only from OMP's
// history becomes a registered workspace on its first change (the server's /projects/update takes its path).
export function openWsMenu(btn) {
  const cwd = btn.dataset.wsmenu, p = projectAt(cwd), name = p?.name || base(cwd), color = p?.color || pathColor(cwd);
  const branch = p?.branch && p.branch !== 'workspace' ? p.branch : '', focused = S.focus === norm(cwd), a = `data-path="${esc(cwd)}"`;
  const m = contextMenu(btn, 'Workspace ' + name, 'ws-menu'); m._ws = cwd;
  m.innerHTML = `<div class="ws-menu-head" style="--pc:${esc(color)}"><span class="swatch" aria-hidden="true"></span><b>${esc(name)}</b><small title="${esc(cwd)}">${esc(midPath(cwd))}${branch ? ' · ⎇ ' + esc(branch) : ''}</small></div>
      <button role="menuitem" data-wsact="focus" ${a}>${focused ? 'Show all workspaces' : 'Show only this workspace'}</button>
      <button role="menuitem" data-wsact="new" ${a}>New session here</button>
      <button role="menuitem" data-wsact="rename" ${a}>Rename…</button>
      <div class="ws-colors" role="group" aria-label="Colour">${WS_COLORS.map((c, i) => `<button type="button" role="menuitemradio" data-wsact="color" data-color="${c}" ${a} style="--pc:${c}" aria-checked="${c === color}" aria-label="Colour ${i + 1}" title="Colour ${i + 1}"></button>`).join('')}</div>
      <button role="menuitem" data-wsact="branch" ${a}>Refresh branch</button>
      <button role="menuitem" data-wsact="terminal" ${a}>Open terminal here</button>
      <button role="menuitem" data-wsact="copy" ${a}>Copy path</button>
      <div class="menu-sep"></div>
      <button role="menuitem" data-wsact="hide" ${a}>${p?.hidden ? 'Show workspace' : 'Hide workspace'}</button>`;
  showContextMenu(m);
}
export async function wsAction(act, cwd, color) {
  const p = projectAt(cwd), name = p?.name || base(cwd);
  const upd = async body => { try { await api('/projects/update', { ...(p ? { id: p.id } : { path: cwd }), ...body }); await refresh(); return true; } catch (e) { toast(e.message, 'err'); return false; } };
  if (act === 'focus') setFocus(S.focus === norm(cwd) ? '' : cwd);
  else if (act === 'new') newSession(cwd);
  else if (act === 'rename') { const v = await askText('Workspace name', name); if (v && v !== name && await upd({ name: v })) toast('Workspace renamed'); }
  else if (act === 'color') await upd({ color });
  else if (act === 'branch') { if (await upd({ refreshBranch: true })) { const b = projectAt(cwd)?.branch; toast(b && b !== 'workspace' ? `On branch ${b}` : 'Not a Git repository'); } }
  else if (act === 'terminal') api('/terminal', { path: cwd }).then(r => toast(`Opened a terminal in ${r.path}`), e => toast(e.message, 'err'));
  else if (act === 'copy') copy(cwd);
  else if (act === 'hide') {
    const on = !p?.hidden;
    if (await upd({ hidden: on })) { if (on && S.focus === norm(cwd)) setFocus(''); toast(on ? `${name} hidden. Its sessions are under Archived; open its ⋯ there to show it again.` : `${name} shown`); }
  }
}

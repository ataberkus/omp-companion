// Stepping through sessions that need you, and focusing the search.
import { phone } from '../core/device.js';
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { byUrgency, items, needsYou, openItem, selKey } from '../sessions/model.js';
import { setNav } from './navigation.js';
import { pendingHide } from './organize.js';
import { setSideCollapsed, sideCollapsed } from './width.js';
import { toast } from '../ui/toast.js';

// Alt+J / Alt+K: the next / previous session that needs you, across every workspace, in sidebar priority order.
export function stepAttention(dir) {
  const list = byUrgency(items().filter(it => needsYou(it) && !pendingHide.has(it.key))), sel = selKey();
  if (!list.length) { toast('Nothing needs you right now'); return; }
  const i = list.findIndex(it => it.key === sel);
  openItem(list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length].key);
}
// Ctrl/⌘+K, or /: the session search, wherever the sidebar is.
export function focusSearch() {
  if (!S.token) return;
  if (phone()) setNav(true); else if (sideCollapsed()) setSideCollapsed(false);
  const el = $('#search');
  el.focus(); el.select();
}

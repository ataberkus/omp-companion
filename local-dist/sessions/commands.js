// Session commands.
import { refresh } from '../app/sync.js';
import { api } from '../core/api.js';
import { byUrgency, current, items, needsYou } from './model.js';
import { toast } from '../ui/toast.js';

export async function sessionCommand(type, extra) {
  const c = current();
  try {
    await api(`/sessions/${c.id}/command?lean=1`, { type, ...extra }); await refresh();
    if (type === 'complete') {
      const next = byUrgency(items().filter(it => it.key.startsWith('s:') && it.id !== c.id && needsYou(it)))[0];
      toast('Marked done', '', next ? { label: `Next: ${next.title.length > 26 ? next.title.slice(0, 25).trimEnd() + '…' : next.title}`, run: () => { location.hash = '#/s/' + next.id; } } : undefined);
    }
    return true;
  } catch (e) { toast(e.message, 'err'); return false; }
}
export async function advisorCommand(action) {
  const c = current();
  try { await api(`/sessions/${c.id}/command?lean=1`, { type: 'advisor', action }); await refresh(); }
  catch (e) { toast(e.message, 'err'); }
}

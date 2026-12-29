// The files a session changed, gathered from its edits.
import { realFiles } from './diff.js';
import { api } from '../core/api.js';
import { S } from '../core/state.js';
import { update } from '../thread/view.js';

// The page holds a session's latest messages only (transcript-pages.js). What needs older ones reads them here: up to
// 600 messages in all, or until one matches `found`.
export async function earlierMessages(id, held, found) {
  let out = [], before = held[0]?.id, more = !!before;
  while (more && out.length + held.length < 600) {
    const page = await api(`/sessions/${encodeURIComponent(id)}/messages?before=${encodeURIComponent(before)}&limit=200`);
    out = [...page.messages, ...out]; before = page.messages[0]?.id; more = page.hasMore && !!before;
    if (found && page.messages.some(found)) break;
  }
  return out;
}
// The messages Changes lists edits from. The live window moves on while the session works: messages leaving it are kept
// here. Null while the earlier ones load.
const edits = { id: '', messages: [], loading: '', retryAt: 0 };
export function editMessages(s) {
  const live = s.messages || [], at = edits.id === s.id ? edits.messages.findIndex(m => m.id === live[0]?.id) : -1;
  if (at >= 0) return edits.messages = [...edits.messages.slice(0, at), ...live];
  if (S.tx?.session !== s.id || !S.tx.hasMore || Date.now() < edits.retryAt) return live;
  if (edits.loading !== s.id) {
    edits.loading = s.id;
    earlierMessages(s.id, live).then(older => { if (edits.loading === s.id) Object.assign(edits, { id: s.id, messages: [...older, ...live] }); }, () => { edits.retryAt = Date.now() + 10000; })
      .finally(() => { if (edits.loading === s.id) edits.loading = ''; update(); });
  }
  return null;
}
export function collectChanges(messages) {
  const byFile = new Map();
  for (const m of messages) for (const f of realFiles(m.tool)) {
    const key = f.path || '(unknown file)';
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key).push({ ...f, at: m.at, intent: m.tool.intent });
  }
  return byFile;
}

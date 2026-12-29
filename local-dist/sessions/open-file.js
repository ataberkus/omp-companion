// Opening files in the editor on the companion's computer.
import { baseName } from '../activity/format.js';
import { api } from '../core/api.js';
import { S } from '../core/state.js';
import { current } from './model.js';
import { toast } from '../ui/toast.js';

export function openFile(path, line) {
  const c = current(), sid = c.kind === 'session' ? c.id : c.kind === 'changes' && c.parent.startsWith('s:') ? c.parent.slice(2) : '';
  // Relative paths in tool calls are relative to the session's folder.
  const cwd = sid ? S.store?.sessions.find(x => x.id === sid)?.cwd : c.kind === 'native' ? S.native.find(x => x.file === c.file)?.cwd : c.kind === 'sub' ? S.subs.get(c.file)?.data?.cwd : c.kind === 'changes' ? S.native.find(x => x.file === c.parent.slice(2))?.cwd : '';
  api('/open-file', { path, ...(line ? { line } : {}), ...(cwd ? { cwd } : {}) }).then(r => toast(r.editor === 'reveal' ? `Showing ${baseName(r.path)} in its folder` : `Opened ${baseName(r.path)}${line ? ':' + line : ''}`), e => toast(e.message, 'err'));
}

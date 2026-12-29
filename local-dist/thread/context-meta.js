// The context meter and other details beside a conversation's title.
import { base, esc, fmtTokens } from '../core/format.js';
import { pathColor, projectAt } from '../sessions/model.js';

export function contextMeta(tokens, win, pct) {
  if (typeof pct !== 'number' && tokens && win) pct = tokens / win * 100;
  if (typeof pct !== 'number' && !tokens) return '';
  const p = typeof pct === 'number' ? Math.min(100, Math.max(0, pct)) : null;
  const tip = `Context: ${tokens ? fmtTokens(tokens) : '?'}${win ? ' of ' + fmtTokens(win) : ''} tokens`;
  return `<span class="ctx ${p >= 85 ? 'hot' : p >= 65 ? 'warm' : ''}" title="${tip}">${p != null ? `<i><b style="width:${p.toFixed(1)}%"></b></i>${Math.round(p)}%` : 'context'} ${tokens ? fmtTokens(tokens) : ''}${win ? ' / ' + fmtTokens(win) : ''}</span>`;
}
// Long paths keep their first and last two folders: C:\…\GitHub\omp-companion. The full path is the tooltip and the copy.
export const midPath = p => { const s = String(p || ''), sep = s.includes('\\') ? '\\' : '/', parts = s.split(/[\\/]/).filter(Boolean); return parts.length > 4 ? (s.startsWith(sep) ? sep : '') + parts[0] + sep + '…' + sep + parts.slice(-2).join(sep) : s; };
// `cwd` belongs to a workspace: its colour and name lead the meta line, so you know which project this is at a glance.
export function metaHtml(cwd, extra, ws) {
  const p = ws === false || !cwd ? null : projectAt(cwd), name = p?.name || (ws === false || !cwd ? '' : base(cwd));
  return `<div class="meta">${name ? `<span class="ws-chip" style="--pc:${esc(p?.color || pathColor(cwd))}" title="${esc('Workspace ' + name)}">${esc(name)}</span>` : ''}${extra}<button type="button" class="btn-reset path" style="white-space:nowrap" data-copy-text="${esc(cwd)}" title="Copy ${esc(cwd)}" aria-label="Copy path ${esc(cwd)}">${esc(midPath(cwd))}</button></div>`;
}
// A prompt may sit on an earlier page, or have been trimmed by an older companion.
export const hasPrompt = s => !!s.hasPrompt || !!s.promptTrimmed || !!s.messages?.some(m => m.role === 'user');

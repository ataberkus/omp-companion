// Claude Code, Codex and Antigravity: names, models, modes, badges.
import { engineModelChip } from '../composer/queue.js';
import { esc, fmtTokens } from '../core/format.js';
import { S } from '../core/state.js';
import { engineView, engineViews } from './views.js';

export const isClaude = s => engineView(s) === engineViews.claude;
export const isAgy = s => engineView(s) === engineViews.agy;
export const CLAUDE_MODES = [['default', 'Ask before edits'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan (read-only)'], ['bypassPermissions', 'Bypass permissions']];
const claudeModeLabel = m => (CLAUDE_MODES.find(x => x[0] === m) || [m, 'Ask before edits'])[1];
export const claudeMode = s => s._claudeMode || s.claudePermission || { 'always-ask': 'default', write: 'acceptEdits', yolo: 'bypassPermissions' }[s.launch?.approvalMode] || S.claude?.prefs?.permissionMode || 'default';
export const CLAUDE_MODEL_RE = /^[\w.:-]{1,80}$/;
export const claudeModelLabel = m => ({ opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' })[m] || String(m || 'Sonnet').replace(/^anthropic\//, '');
// Dollars: four decimals under $1, so a reported cost of a fraction of a cent never reads as $0.00.
export const usd4 = n => n > 0 && n < 0.0001 ? '<$0.0001' : '$' + n.toFixed(n > 0 && n < 1 ? 4 : 2);
export const AGY_MODES = [['default', 'Ask before edits'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan (read-only)'], ['bypassPermissions', 'Bypass permissions']];
const agyModeLabel = m => (AGY_MODES.find(x => x[0] === m) || [m, 'Accept edits'])[1];
export const agyMode = s => s._agyMode || s.agyPermission || { 'always-ask': 'default', write: 'acceptEdits', yolo: 'bypassPermissions' }[s.launch?.approvalMode] || S.agy?.prefs?.permissionMode || 'acceptEdits';
export const AGY_MODEL_RE = /^[\w.:-]{1,80}$/;
export const agyModelLabel = m => {
  const found = (S.agy?.models || []).find(x => x.id === m);
  if (found?.label) return found.label;
  return String(m || 'Gemini 4 Carbon').replace(/^antigravity-cli\//, '');
};
export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
export const agyEffortOf = t => AGY_EFFORTS.includes(t) ? t : '';
const agyEffortShown = t => agyEffortOf(t) || agyEffortOf(S.agy?.prefs?.effort);
export const agyModelLabelFull = (m, t) => { const e = agyEffortShown(t); return agyModelLabel(m) + (e ? ' · ' + e : ''); };
export const agyModelChip = (m, t) => engineModelChip('Antigravity model and effort', agyModelLabelFull(m, t));
export const agyBadge = () => '<span class="engine-badge" role="img" aria-label="Engine: Antigravity CLI" title="Antigravity CLI session">Antigravity CLI</span>';
// Codex CLI: the panel's four modes become Codex's approval policy and sandbox (codex-runner.mjs codexModePolicy).
export const isCodex = s => engineView(s) === engineViews.codex;
export const CODEX_MODES = [['default', 'Ask', 'Asks before running untrusted commands; edits stay in the workspace sandbox'], ['acceptEdits', 'Auto', 'Works in the workspace sandbox and asks only to go beyond it (Codex’s default)'], ['plan', 'Plan', 'Read-only: Codex plans before it changes anything'], ['bypassPermissions', 'Full access', 'No sandbox; the companion approves everything except git branch and worktree changes']];
export const codexModeLabel = m => (CODEX_MODES.find(x => x[0] === m) || [m, 'Auto'])[1];
export const codexMode = s => s._codexMode || s.codexPermission || { 'always-ask': 'default', write: 'acceptEdits', yolo: 'bypassPermissions' }[s.launch?.approvalMode] || S.codex?.prefs?.permissionMode || 'acceptEdits';
export const CODEX_MODEL_RE = /^[\w.:\/-]{1,120}$/;
export const codexDefaultModel = () => (S.codex?.models || []).find(m => m.isDefault) || null;
export const codexModelLabel = m => {
  const id = String(m || '').replace(/^(codex-cli|codex)\//, '');
  if (!id) { const d = S.codex?.config?.values?.model || S.codex?.config?.effective?.model || codexDefaultModel()?.id; return d ? codexModelLabel(d) + ' (default)' : 'Codex default'; }
  const found = (S.codex?.models || []).find(x => x.id === id);
  return found?.label || id;
};
// Codex's reasoning efforts (none … ultra); each model lists the ones it takes. '' is the default: Settings › Codex CLI ›
// Default effort, else the model's own.
export const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const codexEffortOf = t => t === 'off' ? 'none' : CODEX_EFFORTS.includes(t) ? t : '';
const codexEffortShown = t => codexEffortOf(t) || codexEffortOf(S.codex?.prefs?.effort);
export const codexModelLabelFull = (m, t) => { const e = codexEffortShown(t); return codexModelLabel(m) + (e ? ' · ' + e : ''); };
export const codexModelChip = (m, t) => engineModelChip('Codex model and reasoning effort', codexModelLabelFull(m, t));
export const codexBadge = () => '<span class="engine-badge" role="img" aria-label="Engine: Codex CLI" title="Codex CLI session">Codex CLI</span>';
export const codexRow = isCodex;
// The tightest of Codex's rate-limit windows (5-hour, weekly) once one runs low: the header warns before a turn fails.
export const codexRatePill = s => {
  const ws = (s.codexRate?.accounts || []).flatMap(a => a.windows || []).filter(w => w.amount?.unit === 'percent');
  const low = ws.filter(w => w.status !== 'ok').sort((a, b) => (a.amount.remaining ?? 100) - (b.amount.remaining ?? 100))[0];
  if (!low) return '';
  const left = Math.max(0, Math.round(low.amount.remaining ?? 0)), when = low.resetsAt ? ' · resets ' + new Date(low.resetsAt).toLocaleString() : '';
  return `<button type="button" class="btn-reset pill ${low.status === 'exhausted' ? 'error' : 'review'}" data-act="usage" title="${esc('Codex CLI ' + low.label + ' limit' + when)}">${esc(low.label)} ${left}% left</button>`;
};
export const codexIdOfRow = n => n?.codexThreadId || n?.id || '';
try {
  S.home.claudeModel ||= localStorage.getItem('omp-claude-model') || '';
  S.home.claudeEffort ||= localStorage.getItem('omp-claude-effort') || '';
  S.home.agyModel ||= localStorage.getItem('omp-agy-model') || '';
  S.home.agyEffort ||= localStorage.getItem('omp-agy-effort') || '';
  S.home.codexModel ||= localStorage.getItem('omp-codex-model') || '';
  S.home.codexEffort ||= localStorage.getItem('omp-codex-effort') || '';
} catch {}
// Claude Code's --effort levels (claude-runner.mjs EFFORT; OMP's minimal is Claude's low). '' is the default: Settings ›
// Claude Code › Default effort, else Claude Code's own.
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const claudeEffortOf = t => t === 'minimal' ? 'low' : CLAUDE_EFFORTS.includes(t) ? t : '';
const claudeEffortShown = t => claudeEffortOf(t) || claudeEffortOf(S.claude?.prefs?.effort);
export const claudeModelLabelFull = (m, t) => { const e = claudeEffortShown(t); return claudeModelLabel(m) + (e ? ' · ' + e : ''); };
export const claudeModelChip = (m, t) => engineModelChip('Claude model and effort', claudeModelLabelFull(m, t));
export const claudeBadge = () => '<span class="engine-badge" role="img" aria-label="Engine: Claude Code" title="Claude Code session">Claude Code</span>';
export const ompBadge = () => '<span class="engine-badge" role="img" aria-label="Engine: OMP" title="OMP session">OMP</span>';
// A turn's cost, tokens and time (claude-runner.mjs result frames), under a Claude Code reply.
export const turnMeta = t => t ? `<span class="turn-meta" title="This turn: cost, tokens and time">${[t.cost > 0 ? usd4(t.cost) : '', t.tokens > 0 ? fmtTokens(t.tokens) + ' tokens' : '', t.ms ? (t.ms < 60000 ? Math.round(t.ms / 1000) + 's' : Math.round(t.ms / 60000) + 'm') : ''].filter(Boolean).join(' · ')}</span>` : '';
export const claudeRow = isClaude;
export const agyRow = isAgy;

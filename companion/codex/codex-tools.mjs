// Codex CLI thread items (codex app-server's ThreadItem: commandExecution, fileChange, mcpToolCall, webSearch, …) as the
// panel's own tool cards: names and argument names toolLine/keyArg/toolBody in local-dist/activity/format.js and ActivitySummary.swift
// read (read/edit/write/delete/move/bash/grep/find/web_search/task/…, path/command/pattern/query/url), and file changes
// as the line-numbered diffs editFiles (transcript.mjs) reads, so a Codex turn reads like a Claude Code one. Used live
// (codex-runner.mjs) and for saved threads (codex-history.mjs), so a resumed or previewed thread shows the same cards.
import { lineDiff } from '../antigravity/agy-tools.mjs';

const str = v => typeof v === 'string' ? v : '';
const MAX_DIFF = 60000;
const MAX_OUT = 8000;
const first = s => str(s).split('\n')[0];

// A unified diff (what Codex reports for an updated file: "@@ -a,b +c,d @@" hunks) as the panel's diff: " N|context"
// with the old line number, "-N|removed", "+N|added" with the new one, a blank line between hunks.
export function unifiedToPanel(diff) {
 const out = [];
 let o = 0, n = 0, chars = 0, any = false;
 for (const line of str(diff).split(/\r?\n/)) {
  const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
  if (h) { if (any) out.push(''); o = +h[1]; n = +h[2]; any = true; continue; }
  if (!any || /^(---|\+\+\+|diff |index |\\ No newline)/.test(line)) continue;
  let row;
  if (line.startsWith('+')) row = `+${n++}|${line.slice(1)}`;
  else if (line.startsWith('-')) row = `-${o++}|${line.slice(1)}`;
  else { row = ` ${o}|${line.slice(1)}`; o++; n++; }
  out.push(row);
  if ((chars += row.length + 1) > MAX_DIFF) { out.push('… (diff truncated)'); break; }
 }
 return out.join('\n');
}

// One file change of a fileChange item as editFiles' {path, op, diff}: an added file's diff is its content, a deleted
// one's is what it held, an update's is a unified diff (with move_path when it was renamed).
export function codexFileResult(c) {
 const kind = c?.kind?.type || c?.kind || 'update';
 const p = str(c?.path);
 if (kind === 'add') return { path: p, op: 'create', diff: lineDiff('', str(c.diff)) };
 if (kind === 'delete') return { path: p, op: 'delete', diff: str(c.diff) ? lineDiff(str(c.diff), '') : '' };
 const to = str(c?.kind?.move_path || c?.move_path);
 const d = /^@@ /m.test(str(c.diff)) ? unifiedToPanel(c.diff) : str(c.diff);
 return { path: to || p, op: to ? 'rename' : 'edit', diff: d, ...(to ? { from: p } : {}) };
}
export function codexFileDetails(changes) {
 const files = (Array.isArray(changes) ? changes : []).slice(0, 30).map(codexFileResult).filter(f => f.path);
 return files.length ? { perFileResults: files } : undefined;
}

// What a shell command did, by Codex's own parse of it (commandActions): a lone read, listing or search is shown as that
// (Read film.html, Searched "TODO" in src); anything else is a command.
function commandCard(item) {
 const command = str(item.command), cwd = str(item.cwd);
 const acts = Array.isArray(item.commandActions) ? item.commandActions : [];
 const base = { command, ...(cwd ? { cwd } : {}) };
 if (acts.length === 1) {
  const a = acts[0];
  if (a.type === 'read' && a.path) return { name: 'read', args: { path: str(a.path), command } };
  if (a.type === 'listFiles') return { name: 'find', args: { path: str(a.path) || cwd, command } };
  if (a.type === 'search') return { name: 'grep', args: { pattern: str(a.query), path: str(a.path) || cwd, command } };
 }
 return { name: 'bash', args: base };
}

const COLLAB_VERB = { spawnAgent: 'Started a subagent', sendInput: 'Messaged a subagent', resumeAgent: 'Resumed a subagent', wait: 'Waiting for subagents', closeAgent: 'Closed a subagent', sendMessage: 'Messaged a subagent', followupTask: 'Gave a subagent a follow-up task', interruptAgent: 'Interrupted a subagent', listAgents: 'Listed subagents' };

// A thread item as a card {name, args, intent}, or null for items that are not tool calls (messages, reasoning, plans).
export function codexTool(item) {
 if (!item || typeof item !== 'object') return null;
 switch (item.type) {
  case 'commandExecution': return { ...commandCard(item), intent: '' };
  case 'fileChange': {
   const changes = Array.isArray(item.changes) ? item.changes : [];
   const c = changes[0] || {};
   const kind = c?.kind?.type || 'update';
   if (changes.length === 1) {
    if (kind === 'add') return { name: 'write', args: { path: str(c.path) }, intent: '' };
    if (kind === 'delete') return { name: 'delete', args: { path: str(c.path) }, intent: '' };
    if (c.kind?.move_path) return { name: 'move', args: { path: str(c.path), to: str(c.kind.move_path) }, intent: '' };
   }
   return { name: 'edit', args: { path: str(c.path), ...(changes.length > 1 ? { files: changes.map(x => str(x.path)).join(', ') } : {}) }, intent: changes.length > 1 ? `${changes.length} files` : '' };
  }
  case 'mcpToolCall': {
   const args = item.arguments && typeof item.arguments === 'object' && !Array.isArray(item.arguments) ? item.arguments : item.arguments == null ? {} : { input: item.arguments };
   return { name: `mcp__${str(item.server) || 'mcp'}__${str(item.tool) || 'tool'}`, args, intent: `${str(item.server) || 'MCP'} MCP` };
  }
  case 'dynamicToolCall': {
   const args = item.arguments && typeof item.arguments === 'object' && !Array.isArray(item.arguments) ? item.arguments : {};
   return { name: [item.namespace, item.tool].filter(Boolean).join('.') || 'tool', args, intent: '' };
  }
  case 'webSearch': {
   const a = item.action || {};
   if (a.type === 'openPage' && a.url) return { name: 'web_fetch', args: { url: str(a.url) }, intent: '' };
   if (a.type === 'findInPage') return { name: 'web_fetch', args: { url: str(a.url), pattern: str(a.pattern) }, intent: 'Find in page' };
   const q = str(item.query) || str(a.query) || (Array.isArray(a.queries) ? a.queries.join(' · ') : '');
   return { name: 'web_search', args: { query: q }, intent: '' };
  }
  case 'imageView': return { name: 'read', args: { path: str(item.path) }, intent: 'Viewed image' };
  case 'imageGeneration': return { name: 'image_generation', args: { prompt: str(item.revisedPrompt) }, intent: 'Generated an image' };
  case 'sleep': return { name: 'wait', args: {}, intent: 'Waited' };
  case 'collabAgentToolCall': {
   const ids = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
   if (item.tool === 'spawnAgent') return { name: 'task', args: { tasks: [{ name: str(item.model) ? `subagent (${item.model})` : 'subagent', description: first(item.prompt).slice(0, 300) }], ...(item.prompt ? { prompt: str(item.prompt).slice(0, 4000) } : {}) }, intent: 'Started a subagent' };
   return { name: 'task', args: { ...(ids.length ? { agents: ids.join(', ') } : {}), ...(item.prompt ? { prompt: str(item.prompt).slice(0, 4000) } : {}) }, intent: COLLAB_VERB[item.tool] || str(item.tool) };
  }
 }
 return null;
}

// An MCP result's content blocks as the card's content: text, images (bytes) and the rest as JSON.
function mcpContent(result) {
 const out = [];
 for (const c of Array.isArray(result?.content) ? result.content : []) {
  if (c?.type === 'text') out.push({ type: 'text', text: str(c.text) });
  else if (c?.type === 'image' && typeof c.data === 'string') out.push({ type: 'image', data: c.data, mimeType: str(c.mimeType) || 'image/png' });
  else if (c) out.push({ type: 'text', text: JSON.stringify(c, null, 1).slice(0, MAX_OUT) });
 }
 if (!out.length && result?.structuredContent != null) out.push({ type: 'text', text: JSON.stringify(result.structuredContent, null, 1).slice(0, MAX_OUT) });
 return out;
}
const clipOut = t => { const s = str(t); return s.length > MAX_OUT ? '…' + s.slice(-MAX_OUT) : s; };
// A finished item's card result: {content, details, isError}.
export function codexToolResult(item) {
 const st = str(item?.status);
 const failed = /failed|declined|error/i.test(st) || item?.success === false;
 switch (item?.type) {
  case 'commandExecution': {
   const out = clipOut(item.aggregatedOutput);
   const tail = st === 'declined' ? 'Not run: the command was declined.' : typeof item.exitCode === 'number' && item.exitCode !== 0 ? `(exit code ${item.exitCode})` : '';
   return { content: [{ type: 'text', text: [out, tail].filter(Boolean).join('\n') || (failed ? 'Command failed.' : '') }], isError: failed || (typeof item.exitCode === 'number' && item.exitCode !== 0) };
  }
  case 'fileChange': {
   const details = st === 'declined' ? undefined : codexFileDetails(item.changes);
   const verb = { create: 'Created', delete: 'Deleted', rename: 'Moved to', edit: 'Edited' };
   const text = st === 'declined' ? 'Not applied: the change was declined.' : failed ? 'The change could not be applied.' : (details?.perFileResults || []).map(f => `${verb[f.op] || 'Changed'} ${f.path}`).join('\n');
   return { content: [{ type: 'text', text }], ...(details && !failed ? { details } : {}), isError: failed };
  }
  case 'mcpToolCall': {
   if (item.error) return { content: [{ type: 'text', text: str(item.error.message) || 'The MCP tool failed.' }], isError: true };
   return { content: mcpContent(item.result), isError: failed };
  }
  case 'dynamicToolCall': {
   const content = (Array.isArray(item.contentItems) ? item.contentItems : []).map(c => c?.type === 'inputText' || c?.type === 'text' ? { type: 'text', text: str(c.text) } : c?.type === 'inputImage' && str(c.imageUrl).startsWith('data:') ? (() => { const m = /^data:([^;]+);base64,(.*)$/.exec(c.imageUrl); return m ? { type: 'image', mimeType: m[1], data: m[2] } : null; })() : null).filter(Boolean);
   return { content, isError: failed };
  }
  case 'webSearch': {
   const results = (Array.isArray(item.results) ? item.results : []).slice(0, 10).map(r => r && typeof r === 'object' ? [r.title, r.url].filter(Boolean).join(' — ') : str(r)).filter(Boolean);
   return { content: [{ type: 'text', text: results.join('\n') }], isError: false };
  }
  case 'imageGeneration': {
   const text = item.failure ? `Image generation failed: ${str(item.failure.message || item.failure.reason || '')}` : str(item.savedPath) ? `Saved to ${item.savedPath}` : '';
   return { content: [{ type: 'text', text }], isError: !!item.failure };
  }
  case 'collabAgentToolCall': {
   const states = Object.entries(item.agentsStates || {}).map(([id, v]) => `${id.slice(0, 8)}: ${str(v?.status)}${v?.message ? ` — ${first(v.message).slice(0, 300)}` : ''}`);
   return { content: [{ type: 'text', text: states.join('\n') }], isError: failed };
  }
 }
 return { content: [], isError: failed };
}

// A plan (turn/plan/updated's plan, or update_plan's) as the panel's todo phases; null for one that names no step.
export function codexTodoPhases(plan) {
 const map = { completed: 'completed', inProgress: 'in_progress', in_progress: 'in_progress', pending: 'pending' };
 const tasks = (Array.isArray(plan) ? plan : []).map(p => ({ content: str(p?.step).trim().slice(0, 2000), status: map[p?.status] || 'pending' })).filter(t => t.content);
 return tasks.length ? [{ name: 'Todos', tasks }] : null;
}

// A permission prompt's title: "Allow command: npm test (in …/site)?", "Allow edit to film.html?".
export function codexApprovalTitle(kind, p, known) {
 const line = s => { const l = first(s); return l.length > 200 ? l.slice(0, 200) + '…' : l; };
 const name = s => String(s).split(/[\\/]/).filter(Boolean).pop() || String(s);
 const dir = s => { const parts = String(s).split(/[\\/]/).filter(Boolean); return parts.length > 2 ? '…/' + parts.slice(-2).join('/') : String(s); };
 const why = str(p?.reason) ? ` · ${line(p.reason)}` : '';
 if (kind === 'command') {
  const cmd = str(p?.command) || str(known?.command);
  const net = p?.networkApprovalContext ? ' (network access)' : '';
  return `Allow command${net}: ${line(cmd) || 'a command'}${p?.cwd ? ` (in ${dir(p.cwd)})` : ''}?${why}`;
 }
 if (kind === 'file') {
  const files = (known?.changes || []).map(c => name(c.path));
  const root = str(p?.grantRoot);
  return `Allow ${files.length ? `edit to ${files.slice(0, 4).join(', ')}${files.length > 4 ? ` +${files.length - 4}` : ''}` : 'file changes'}${root ? ` (and writing in ${dir(root)} for this session)` : ''}?${why}`;
 }
 if (kind === 'permissions') return `Allow extra permissions${p?.permissions ? `: ${line(JSON.stringify(p.permissions))}` : ''}?${why}`;
 return `Allow ${kind}?${why}`;
}

// The text of a user message item (input blocks) and whether it had images.
export function codexUserText(content) {
 const parts = [];
 let images = 0;
 for (const c of Array.isArray(content) ? content : []) {
  if (c?.type === 'text') parts.push(str(c.text));
  else if (c?.type === 'image' || c?.type === 'localImage') images++;
  else if (c?.type === 'skill' || c?.type === 'mention') parts.push(`$${str(c.name)}`);
 }
 return { text: parts.join('\n'), images };
}

// The companion's own wrapping of a message (todo reminder, handoff note) taken off again, so history shows what was typed.
export const codexStripReminders = t => str(t).replace(/^<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, '');

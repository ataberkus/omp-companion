// Antigravity CLI (`agy`) tool calls as the panel's own tool cards: agy's tool names and argument names (Path, Edits,
// CommandLine, …) mapped to the ones toolLine/keyArg/toolBody in local-dist/activity/format.js and ActivitySummary.swift read
// (read/edit/write/bash/grep/…, path/command/pattern/query/url), and its edits as the line-numbered diffs editFiles
// (transcript.mjs) reads, so an agy turn reads like a Claude Code one. Used live (agy-runner.mjs) and for saved
// conversations (agy-history.mjs).
import { readFileSync, statSync } from 'node:fs';

const str = v => typeof v === 'string' ? v : '';
const MAX_DIFF = 60000;
const MAX_READ = 4 * 1024 * 1024;

// A path as the OS writes it: agy reports file:// URIs and URI paths ("/C:/Users/…"); on a drive path the slashes
// turn back into backslashes.
export function agyPath(p) {
 let s = str(p).trim();
 if (!s) return '';
 if (/^file:\/\//i.test(s)) {
  try { s = decodeURIComponent(new URL(s).pathname); } catch { s = s.replace(/^file:\/+/i, '/'); }
 }
 if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
 if (/^[A-Za-z]:[\\/]/.test(s)) s = s.replace(/\//g, '\\');
 return s;
}
// Tool output naming files: file:///C:/… URIs and /C:/… URI paths read as Windows paths (C:\…).
export const agyCleanText = t => String(t ?? '')
 .replace(/file:\/\/\/?[A-Za-z]:\/[^\s"'`<>]*/gi, m => agyPath(m))
 .replace(/(^|[\s"'`(\[<])\/?([A-Za-z]:\/[^\s"'`<>]*)/g, (_, pre, p) => pre + p.replace(/\//g, '\\'));

// Argument lookup by any spelling agy uses: "Path", "path", "file_path", "AbsolutePath" all match key('path', …).
const norm = k => String(k).toLowerCase().replace(/[_\s-]/g, '');
function keyed(o) {
 const m = new Map();
 if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) m.set(norm(k), [k, v]);
 return m;
}
const PATH_KEYS = ['path', 'absolutepath', 'filepath', 'targetfile', 'file', 'filename', 'uri', 'abspath'];
const snake = k => String(k).replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_').toLowerCase();

// The tool behind a call: its own name when the title is one (edit_file, run_command, …), else its input's shape,
// else the ACP kind. Unknown names stay as agy named them, never "bash".
const BY_NAME = [
 [/^(ask_question|ask_user\w*|askuserquestion|ask(ing)?)$/, 'ask'],
 [/^(read_file|view_file\w*|view_code_item|view_image\w*|read_image\w*|view_media\w*|read)$/, 'read'],
 [/^(list_dir\w*|list_directory|ls)$/, 'find'],
 [/^(find_by_name|glob|find)$/, 'glob'],
 [/^(grep_search|grep|ripgrep|search_files|codebase_search|search_code)$/, 'grep'],
 [/^(edit_file|replace_file_content|multi_replace_file_content|multi_edit|edit|apply_patch|str_replace\w*)$/, 'edit'],
 [/^(write_file|write_to_file|create_file|write)$/, 'write'],
 [/^(delete_file|remove_file|delete|rm)$/, 'delete'],
 [/^(move_file|rename_file|move|rename|mv)$/, 'move'],
 [/^(run_command|execute|execute_command|bash|shell|terminal)$/, 'bash'],
 [/^(command_status|read_terminal|get_command_status)$/, 'wait'],
 [/^(read_url_content|read_url|web_fetch|fetch|view_web_document\w*)$/, 'web_fetch'],
 [/^(search_web|web_search)$/, 'web_search'],
 [/^(invoke_subagent|task|subagent|agent)$/, 'task'],
 [/^(update_steps|update_plan|todo\w*|plan)$/, 'todo'],
 [/^(think|thinking|sequential_?thinking)$/, 'think'],
];
const KIND_TO_TOOL = { read: 'read', edit: 'edit', delete: 'delete', move: 'move', search: 'grep', execute: 'bash', think: 'think', fetch: 'web_fetch', switch_mode: 'plan' };
function byShape(k) {
 const has = (...names) => names.some(n => k.has(n));
 if (has('questions')) return 'ask';
 if (has('edits', 'replacementchunks', 'targetcontent') || (has('target') && has('replacement')) || (has('oldstring') && has('newstring'))) return 'edit';
 if (has('commandline')) return 'bash';
 if (has('commandid')) return 'wait';
 if (has('servername') && has('toolname')) return 'mcp';
 if (['steps', 'todos'].some(n => Array.isArray(k.get(n)?.[1]))) return 'todo';
 if (has('content', 'codecontent', 'filecontent') && PATH_KEYS.some(n => k.has(n))) return 'write';
 if (has('directorypath') && !has('pattern')) return 'find';
 if (has('searchdirectory')) return 'glob';
 if (has('searchpath') || (has('query') && has('includes'))) return 'grep';
 if (has('url')) return 'web_fetch';
 return '';
}
function rawName(tc) {
 const first = str(tc?.title).trim().split(/[\s(:]/)[0].toLowerCase();
 return /^[a-z][a-z0-9_]{1,60}$/.test(first) && first.includes('_') ? first : /^[a-z]+$/.test(first) ? first : '';
}
export function agyToolName(tc) {
 const first = rawName(tc);
 for (const [re, name] of BY_NAME) if (first && re.test(first)) return name;
 const shape = byShape(keyed(tc?.rawInput));
 if (shape === 'mcp') return str(keyed(tc.rawInput).get('toolname')?.[1]) || 'mcp';
 if (shape) return shape;
 if (KIND_TO_TOOL[tc?.kind]) return KIND_TO_TOOL[tc.kind];
 return first && first.includes('_') ? first : 'tool';
}

// An edit's chunks ({old, new, start}) from any of agy's shapes: Edits / ReplacementChunks lists, or one Target /
// Replacement (TargetContent / ReplacementContent, old_string / new_string) pair.
export function agyChunks(raw) {
 const k = keyed(raw);
 const list = ['edits', 'replacementchunks', 'chunks'].map(n => k.get(n)?.[1]).find(Array.isArray) || [raw];
 const out = [];
 for (const e of list.slice(0, 500)) {
  const c = keyed(e);
  const pick = names => { for (const n of names) { const v = c.get(n)?.[1]; if (typeof v === 'string') return v; } return null; };
  const o = pick(['target', 'targetcontent', 'oldstring', 'old', 'oldtext', 'search']);
  const n = pick(['replacement', 'replacementcontent', 'newstring', 'new', 'newtext', 'replace']);
  if (o === null && n === null) continue;
  const start = Number(c.get('startline')?.[1]);
  out.push({ old: o ?? '', new: n ?? '', ...(Number.isInteger(start) && start > 0 ? { start } : {}) });
 }
 return out;
}
const chunksText = chunks => chunks.map((c, i) => `${chunks.length > 1 ? `── edit ${i + 1} of ${chunks.length} ──\n` : ''}<<<<<<< target\n${c.old}\n=======\n${c.new}\n>>>>>>> replacement`).join('\n\n');

// A todo status however agy spells it (update_steps' "done", ACP plan's "in_progress", "In progress", "STEP_STATUS_DONE",
// …) as one of the panel's (session-views.mjs TODO_STATUS); anything else is pending.
const TODO_STATUS = {
 completed: ['done', 'complete', 'completed', 'finished', 'success', 'succeeded', 'resolved', 'checked'],
 in_progress: ['inprogress', 'active', 'running', 'doing', 'current', 'started', 'working', 'ongoing', 'wip'],
 abandoned: ['cancelled', 'canceled', 'abandoned', 'skipped', 'dropped', 'removed', 'obsolete'],
 blocked: ['blocked', 'failed', 'failure', 'error', 'stuck'],
};
export function agyTodoStatus(v) {
 const s = str(v).toLowerCase().replace(/[^a-z]/g, '').replace(/^(step|task|todo|plan|entry|item)?status/, '');
 for (const [status, names] of Object.entries(TODO_STATUS)) if (names.includes(s)) return status;
 return 'pending';
}
// A todo list as agy sends it (update_steps' Steps of {title, status}, a todo tool's todos of {content, status}, ACP plan
// entries; plain strings or JSON text too) as the panel's tasks [{content, status}]; null when no item names a task, so
// a malformed or empty list never replaces the one shown.
export function agyTodoList(v) {
 if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
 if (v && typeof v === 'object' && !Array.isArray(v)) {
  const k = keyed(v);
  v = ['steps', 'todos', 'entries', 'items', 'tasks'].map(n => k.get(n)?.[1]).find(Array.isArray);
 }
 if (!Array.isArray(v)) return null;
 const out = [];
 for (const e of v.slice(0, 200)) {
  const k = keyed(e);
  const text = typeof e === 'string' ? e : ['content', 'title', 'step', 'description', 'text', 'task', 'name'].map(n => k.get(n)?.[1]).find(x => typeof x === 'string' && x.trim());
  if (typeof text !== 'string' || !text.trim()) continue;
  const st = k.get('status')?.[1] ?? k.get('state')?.[1];
  const done = st === undefined && (k.get('done')?.[1] === true || k.get('completed')?.[1] === true);
  out.push({ content: text.trim().slice(0, 2000), status: done ? 'completed' : agyTodoStatus(st) });
 }
 return out.length ? out : null;
}
// The same list as the panel's todo phases (what s.todos holds), or null.
export function agyTodoPhases(v) {
 const tasks = agyTodoList(v);
 return tasks ? [{ name: 'Todos', tasks }] : null;
}

// A tool call as the panel's tool card: {name, args, intent}, plus what agy-runner and the diff need (path, chunks,
// thought). args use the names toolLine/keyArg/toolBody read; anything else stays, in snake_case, readable as is.
export function agyTool(tc) {
 const raw = tc?.rawInput && typeof tc.rawInput === 'object' && !Array.isArray(tc.rawInput) ? tc.rawInput : {};
 const name = agyToolName(tc);
 const k = keyed(raw), used = new Set(['toolsummary', 'waitmsbeforeasync', 'notificationtimeoutseconds', 'safetoautorun']);
 const get = (...names) => { for (const n of names) { const e = k.get(n); if (e && typeof e[1] === 'string' && e[1].trim()) { used.add(n); return e[1]; } } for (const n of names) used.add(n); return ''; };
 const num = (...names) => { for (const n of names) { const v = Number(k.get(n)?.[1]); used.add(n); if (Number.isFinite(v) && k.has(n)) return v; } return undefined; };
 const location = Array.isArray(tc?.locations) ? agyPath(tc.locations[0]?.path) : '';
 const path = agyPath(get(...PATH_KEYS)) || location;
 // A worded title ("Killing task 7") says what an unknown tool did; a bare tool name says nothing more.
 const title = str(tc?.title).trim();
 const intent = str(k.get('toolsummary')?.[1]).trim() || (/\s/.test(title) && !BY_NAME.some(([, n]) => n === name) ? title : '');
 let args;
 switch (name) {
  case 'read': {
   const s = num('startline', 'offset'), e = num('endline');
   args = { path: path && s ? `${path}:${s}${e ? '-' + e : ''}` : path };
   break;
  }
  case 'find': args = { path: agyPath(get('directorypath', 'searchdirectory', 'dir', ...PATH_KEYS)) || path }; break;
  case 'glob': args = { pattern: get('pattern', 'glob', 'name', 'query'), path: agyPath(get('searchdirectory', 'directorypath', 'searchpath', ...PATH_KEYS)) || path }; break;
  case 'grep': {
   const inc = k.get('includes')?.[1] ?? k.get('glob')?.[1];
   used.add('includes'); used.add('glob');
   args = { pattern: get('query', 'pattern', 'regex', 'search'), path: agyPath(get('searchpath', 'directorypath', 'searchdirectory', ...PATH_KEYS)) || path, ...(inc ? { glob: Array.isArray(inc) ? inc.join(', ') : String(inc) } : {}) };
   break;
  }
  case 'edit': {
   const chunks = agyChunks(raw);
   for (const n of ['edits', 'replacementchunks', 'chunks', 'target', 'replacement', 'targetcontent', 'replacementcontent', 'oldstring', 'newstring', 'startline', 'endline', 'allowmultiple']) used.add(n);
   args = { path, edits: chunksText(chunks) };
   return finish({ name, args, intent, path, chunks });
  }
  case 'write': args = { path, content: get('content', 'codecontent', 'filecontent', 'text') }; break;
  case 'delete': args = { path }; break;
  case 'move': args = { path: agyPath(get('source', 'sourcepath', 'from', 'src', 'oldpath', ...PATH_KEYS)) || path, to: agyPath(get('destination', 'destinationpath', 'target', 'to', 'dest', 'newpath')) }; break;
  case 'bash': args = { command: get('commandline', 'command', 'cmd'), ...(get('cwd', 'workingdirectory', 'directory') ? { cwd: agyPath(get('cwd', 'workingdirectory', 'directory')) } : {}) }; break;
  case 'wait': args = { id: get('commandid', 'id', 'taskid') }; return finish({ name, args, intent: intent || 'for command output', path });
  case 'web_fetch': args = { url: get('url', 'uri', 'link') }; break;
  case 'web_search': args = { query: get('query', 'q', 'search') }; break;
  case 'todo': {
   const names = ['steps', 'todos', 'entries', 'items', 'tasks', 'plan'];
   const list = agyTodoList(names.map(n => k.get(n)?.[1]).find(v => v !== undefined));
   // A list nothing reads from stays as agy sent it (the remaining arguments below), never an empty plan.
   if (list) { names.forEach(n => used.add(n)); args = { todos: list }; } else args = {};
   break;
  }
  case 'think': return { name, args: {}, intent: '', thought: get('thought', 'thoughts', 'text', 'content') };
  case 'ask': return { name, args: raw, intent: '' };
  default: {
   const mcp = k.has('servername') && k.has('toolname') && k.get('arguments')?.[1];
   if (mcp && typeof mcp === 'object') {
    return finish({ name, args: readable(mcp), intent: intent || `${str(k.get('servername')[1])} MCP`, path });
   }
   args = path ? { path } : {};
  }
 }
 const extra = Object.fromEntries([...k].filter(([n]) => !used.has(n)).map(([, [key, v]]) => [snake(key), v]));
 return finish({ name, args: { ...args, ...readable(extra) }, intent, path });
}
// Generic arguments, readable: paths cleaned, lists of plain values joined, nothing left as escaped JSON text.
function readable(o) {
 const out = {};
 for (const [key, v] of Object.entries(o || {})) {
  const k = snake(key);
  if (v === undefined || v === null || v === '') continue;
  if (typeof v === 'string') out[k] = /path|file|dir|uri/.test(k) ? agyPath(v) : v;
  else if (Array.isArray(v) && v.every(x => x === null || typeof x !== 'object')) out[k] = v.map(x => /path|file|dir/.test(k) ? agyPath(String(x)) : String(x)).join(', ');
  else out[k] = v;
 }
 return out;
}
function finish(t) {
 for (const [k, v] of Object.entries(t.args)) if (v === '' || v === undefined) delete t.args[k];
 return t;
}

// A permission prompt's title, naming the file or command: "Allow edit to film.html (in …\Temp\site)?",
// "Allow command: npm test?".
export function agyPermissionTitle(t) {
 const a = t.args || {}, p = a.path ? String(a.path) : '';
 const line = s => { const l = String(s).split('\n')[0]; return l.length > 200 ? l.slice(0, 200) + '…' : l; };
 const dir = s => { const parts = String(s).split(/[\\/]/).filter(Boolean); parts.pop(); return parts.length > 2 ? '…\\' + parts.slice(-2).join('\\') : parts.join('\\'); };
 const name = s => String(s).split(/[\\/]/).filter(Boolean).pop() || String(s);
 const file = s => `${name(s)}${dir(s) ? ` (in ${dir(s)})` : ''}`;
 const what = {
  edit: p && `edit to ${file(p)}`, write: p && `write to ${file(p)}`, delete: p && `delete ${file(p)}`,
  move: p && `move ${file(p)}${a.to ? ' → ' + name(a.to) : ''}`,
  bash: a.command && `command: ${line(a.command)}${a.cwd ? ` (in ${dir(a.cwd + '\\x')})` : ''}`,
  read: p && `reading ${file(p)}`, find: p && `listing ${line(p)}`,
  glob: (a.pattern || p) && `search: ${line(a.pattern || '')}${p ? ` in ${line(p)}` : ''}`,
  grep: (a.pattern || p) && `search: ${line(a.pattern || '')}${p ? ` in ${line(p)}` : ''}`,
  web_fetch: a.url && `fetching ${line(a.url)}`, web_search: a.query && `web search: ${line(a.query)}`,
 }[t.name];
 const key = p || a.command || a.pattern || a.query || a.url || a.id || '';
 return `Allow ${what || `${t.name}${key ? ': ' + line(key) : ''}`}?${t.intent ? ` · ${line(t.intent)}` : ''}`;
}

// Two texts as the panel's line-numbered diff (" N|context" with the old number, "-N|removed", "+N|added"; a blank
// line between hunks), with `context` unchanged lines around each change. Texts too long to align line by line
// (over 4M line pairs after the shared head and tail) show as removed then added; the output stops at MAX_DIFF characters.
const lines = t => { const l = t ? String(t).split(/\r?\n/) : []; if (l.length > 1 && l.at(-1) === '') l.pop(); return l; };
export function lineDiff(before, after, { oldStart = 1, newStart = 1, context = 3 } = {}) {
 const A = lines(before), B = lines(after);
 let p = 0;
 while (p < A.length && p < B.length && A[p] === B[p]) p++;
 let s = 0;
 while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
 const a = A.slice(p, A.length - s), b = B.slice(p, B.length - s);
 const ops = new Array(p).fill(0);
 if (a.length && b.length && a.length * b.length <= 4e6) {
  const n = a.length, m = b.length, w = m + 1, L = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = a[i] === b[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  let i = 0, j = 0;
  while (i < n && j < m) {
   if (a[i] === b[j]) { ops.push(0); i++; j++; }
   else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) { ops.push(-1); i++; }
   else { ops.push(1); j++; }
  }
  for (; i < n; i++) ops.push(-1);
  for (; j < m; j++) ops.push(1);
 } else {
  for (let i = 0; i < a.length; i++) ops.push(-1);
  for (let j = 0; j < b.length; j++) ops.push(1);
 }
 for (let i = 0; i < s; i++) ops.push(0);
 return renderOps(ops, A, B, oldStart, newStart, context);
}

// A file's lines tagged unchanged (0), removed (-1) or added (1), in order (agy's saved FileEdit), as the same diff.
export function rowsDiff(rows, context = 3) {
 const A = [], B = [], ops = [];
 for (const [op, text] of rows) {
  ops.push(op);
  if (op <= 0) A.push(text);
  if (op >= 0) B.push(text);
 }
 return renderOps(ops, A, B, 1, 1, context);
}

function renderOps(ops, A, B, oldStart, newStart, context) {
 const show = new Uint8Array(ops.length);
 for (let k = 0; k < ops.length; k++) if (ops[k]) for (let c = Math.max(0, k - context); c <= Math.min(ops.length - 1, k + context); c++) show[c] = 1;
 const out = [];
 let o = 0, nn = 0, chars = 0, shown = true;
 for (let k = 0; k < ops.length; k++) {
  const op = ops[k];
  if (show[k]) {
   if (!shown && out.length) out.push('');
   const line = op > 0 ? `+${newStart + nn}|${B[nn]}` : op < 0 ? `-${oldStart + o}|${A[o]}` : ` ${oldStart + o}|${A[o]}`;
   out.push(line);
   if ((chars += line.length + 1) > MAX_DIFF) { out.push('… (diff truncated)'); break; }
  }
  shown = !!show[k];
  if (op <= 0) o++;
  if (op >= 0) nn++;
 }
 return out.join('\n');
}

const readText = file => {
 try { const st = statSync(file); return st.isFile() && st.size <= MAX_READ ? readFileSync(file, 'utf8') : null; } catch { return null; }
};
const lineOf = (text, at) => text.slice(0, at).split('\n').length;

// An edit's chunks as one diff. Each chunk is placed where its replacement now stands in the file (`after`, the file
// as the edit left it), else at its StartLine, else line 1; numbering accounts for the chunks above it.
export function chunksDiff(chunks, after) {
 const lf = t => String(t).replace(/\r\n/g, '\n');
 const file = after == null ? null : lf(after);
 const placed = chunks.map((c, i) => {
  const at = file != null && c.new ? file.indexOf(lf(c.new)) : -1;
  return { c, i, line: at >= 0 ? lineOf(file, at) : c.start || 1 };
 }).sort((x, y) => x.line - y.line || x.i - y.i);
 let delta = 0, budget = MAX_DIFF;
 const parts = [];
 for (const { c, line } of placed) {
  if (c.old === c.new || budget <= 0) continue;
  const d = lineDiff(c.old, c.new, { oldStart: line - delta, newStart: line });
  delta += lines(c.new).length - lines(c.old).length;
  if (d) { parts.push(d); budget -= d.length; }
 }
 return parts.join('\n\n');
}

// A finished edit, write, delete or move as editFiles reads it ({perFileResults:[{path, op, diff}]}): from ACP `diff`
// content (the file before and after, one per file) when agy sends it, else from the call's own chunks or content, so
// one call yields one diff per file, never two. readAfter: read the file as the edit left it, for line numbers.
export function agyEditDetails(t, diffs = [], { readAfter = false } = {}) {
 const files = [];
 for (const d of Array.isArray(diffs) ? diffs.slice(0, 30) : []) {
  const p = agyPath(d?.path) || t.path;
  if (!p) continue;
  const created = d.oldText == null, deleted = d.newText == null && !created;
  const diff = lineDiff(created ? '' : str(d.oldText), deleted ? '' : str(d.newText));
  files.push({ path: p, op: created ? 'create' : deleted ? 'delete' : t.name === 'write' ? 'write' : 'edit', diff });
 }
 if (!files.length && t.path) {
  if (t.name === 'edit' && t.chunks?.length) {
   const diff = chunksDiff(t.chunks, readAfter ? readText(t.path) : null);
   if (diff) files.push({ path: t.path, op: 'edit', diff });
  } else if (t.name === 'write' && typeof t.args.content === 'string') {
   files.push({ path: t.path, op: 'write', diff: lineDiff('', t.args.content) });
  } else if (t.name === 'delete') files.push({ path: t.path, op: 'delete', diff: '' });
  else if (t.name === 'move' && t.args.to) files.push({ path: t.args.to, op: 'rename', diff: '' });
 }
 return files.length ? { perFileResults: files } : undefined;
}

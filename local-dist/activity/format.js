// Tool calls as text: titles, key arguments, durations, code boxes.
import { toolImagesHtml } from './images.js';
import { highlight } from '../app/services.js';
import { fileDiff, openLink, realFiles } from '../changes/diff.js';
import { esc, memo } from '../core/format.js';

// Legacy server records look like "name  {args}" or "Done · name  output" / "Error · name  output".
export function parseTool(text) {
  const m = text.match(/^(Done|Error) · (\S+)\s{2}([\s\S]*)$/);
  if (m) return { kind: 'result', ok: m[1] === 'Done', name: m[2], body: m[3] };
  const i = text.indexOf('  ');
  return { kind: 'call', name: i > 0 ? text.slice(0, i) : text, body: i > 0 ? text.slice(i + 2) : '' };
}
export const baseName = p => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);
const line1 = x => String(x || '').split('\n')[0];
// One-line past-tense description of a tool call: k = summary bucket, v = verb, b = bold object, d = plain detail, c = code detail.
export function toolLine(t, a) {
  const n = t.name;
  if (!a && (n === 'bash' || n === 'task')) a = clippedArgs(t.args);
  const p = a && (a.path || a.file_path || a.file || a.filePath), files = realFiles(t);
  if (n === 'read' && p) return { k: 'read', v: 'Read', b: baseName(p).replace(/:.*$/, ''), keys: [String(p).replace(/(?<=[^\\/]):[^\\/]*$/, '')] };
  if (n === 'delete' && p) return { k: 'edit', v: 'Deleted', b: baseName(p), keys: [p] };
  if (n === 'move' && p) return { k: 'edit', v: 'Moved', b: baseName(p), d: a.to ? '→ ' + baseName(a.to) : '', keys: [p] };
  if (files.length) {
    // One verb for what the call did to every file it touched: created, wrote over, deleted or edited.
    const ops = new Set(files.map(f => f.op === 'create' ? 'Created' : f.op === 'write' ? 'Wrote' : f.op === 'delete' ? 'Deleted' : 'Edited'));
    return { k: 'edit', v: ops.size === 1 ? [...ops][0] : 'Edited', b: [...new Set(files.map(f => baseName(f.path)))].join(', '), keys: files.map(f => f.path) };
  }
  // An edit or write with no diff yet (running) or none at all (failed) still names its file.
  if ((n === 'edit' || n === 'write') && p) return { k: 'other', v: n === 'edit' ? 'Edit' : 'Write', b: baseName(p), name: n };
  if (['grep', 'glob', 'find'].includes(n)) {
    const what = line1(a?.pattern || a?.query), where = (a?.path && what) ? ' in ' + shortPath(a.path) : '';
    return { k: 'search', v: n === 'find' && !what ? 'Listed' : 'Searched', d: (what || line1(a?.path && shortPath(a.path))) + where };
  }
  if (n === 'web_search') return { k: 'web', v: 'Searched the web for', d: line1(a?.query) };
  if (n === 'bash') return { k: 'run', v: 'Ran', c: line1(a?.command) };
  if (n === 'eval') return { k: 'run', v: 'Ran code', d: t.intent };
  if (n === 'task') return { k: 'task', v: 'Delegated', b: keyArg(n, a) || 'a task' };
  const verb = { todo: 'Updated the plan', write: 'Wrote', ask: 'Asked', fetch: 'Fetched', web_fetch: 'Fetched', wait: 'Waited' }[n];
  return verb ? { k: 'other', v: verb, d: t.intent || keyArg(n, a), name: n } : { k: 'other', v: 'Used', b: n, d: t.intent || keyArg(n, a), name: n };
}
export const plural = (n, one, many) => n === 1 ? one : `${n} ${many}`;
export function groupPhrase(lines) {
  const by = new Map();
  for (const l of lines) { if (!by.has(l.k)) by.set(l.k, []); by.get(l.k).push(l); }
  const uniq = ls => new Set(ls.flatMap(l => l.keys)).size;
  const text = [...by].map(([k, ls]) => ({
    think: 'thought',
    search: 'searched code',
    web: 'searched the web',
    read: `read ${plural(uniq(ls), '1 file', 'files')}`,
    edit: `edited ${plural(uniq(ls), '1 file', 'files')}`,
    run: `ran ${plural(ls.length, 'a command', 'commands')}`,
    task: `delegated ${plural(ls.length, 'a task', 'tasks')}`,
    other: `used ${[...new Set(ls.map(l => l.name))].join(', ')}`,
  })[k]).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
export const fmtMs = ms => {
  if (!ms && ms !== 0) return '';
  if (ms < 1000) return ms + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + 's';
  const seconds = Math.round(ms / 1000), hours = Math.floor(seconds / 3600);
  return (hours ? hours + 'h ' : '') + Math.floor(seconds % 3600 / 60) + 'm ' + seconds % 60 + 's';
};
const argsCache = new Map();
export const parseArgs = s => { if (s && typeof s === 'object') return s; return memo(argsCache, String(s), () => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; } }); };
// The server clips args at 6,000 chars, which leaves invalid JSON: recover the bash command and task names for the summary and subagent buttons.
const jsonStr = s => { try { return JSON.parse('"' + s.replace(/\\(u[\da-fA-F]{0,3})?$/, '') + '"'); } catch { return s; } };
function clippedArgs(s) {
  if (typeof s !== 'string') return null;
  const cmd = s.match(/"command"\s*:\s*"((?:[^"\\]|\\.)*)/);
  const names = [...s.matchAll(/"name"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(m => ({ name: jsonStr(m[1]) }));
  return cmd || names.length ? { ...(cmd ? { command: jsonStr(cmd[1]) } : {}), ...(names.length ? { tasks: names } : {}) } : null;
}
// callId: the tool call that started them (a Claude Code subagent is known by it, not by a name).
const subtasks = (v, callId = '') => `<div class="subtasks">${v.map(x => `<div class="subtask"><div><b>${esc(x?.name || x?.id || 'task')}</b>${x?.description ? ` <span class="muted">${esc(x.description)}</span>` : ''}</div><button class="btn sm ghost" data-subname="${esc(x?.name || '')}" data-subcall="${esc(callId)}">Open subagent →</button></div>`).join('')}</div>`;
export const shortPath = p => { const parts = String(p).split(/[\\/]/).filter(Boolean); return parts.length > 3 ? '…/' + parts.slice(-3).join('/') : String(p); };
export function keyArg(name, a) {
  if (!a) return '';
  const p = a.path || a.file_path || a.file || a.filePath;
  if (p) return shortPath(p);
  if (typeof a.command === 'string') return a.command.split('\n')[0];
  if (Array.isArray(a.tasks)) return a.tasks.map(t => t?.name).filter(Boolean).join(', ');
  for (const k of ['pattern', 'query', 'url', 'glob', 'code', 'op', 'id']) if (typeof a[k] === 'string') return a[k].split('\n')[0];
  return '';
}
export const extLang = p => (String(p || '').match(/\.(\w+)$/) || [])[1] || '';
const looksDiff = s => /^(@@|[-+]{3} |\*\*\* Begin Patch)/m.test(s) && /^[-+]/m.test(s);
function codeBox(label, code, lang, extra = '') {
  return `<div class="codeblock"><div class="bar"><span>${esc(label)}</span>${extra}<button class="copy" data-copy>Copy</button></div><pre><code>${highlight(code, lang)}</code></pre></div>`;
}
export function toolBody(t, a) {
  const out = [];
  const files = realFiles(t);
  for (const f of files) out.push(fileDiff(f));
  if (a) {
    const small = [];
    for (const [k, v] of Object.entries(a)) {
      if (k === 'i' || k === 'intent' || v === undefined || v === '') continue;
      if (files.length && (k === 'content' || (t.name === 'edit' && typeof v === 'string' && v.includes('\n')))) { out.push(`<details class="raw"><summary>Raw ${esc(k)}</summary>${codeBox(k, v, looksDiff(v) ? 'diff' : '')}</details>`); continue; }
      if (files.length && (k === 'path' || k === 'file_path')) continue;
      if (k === 'command' && typeof v === 'string') { out.push(codeBox(t.name === 'eval' ? 'code' : 'command', v, t.name === 'bash' ? 'bash' : '', a.async ? '<span class="tag">background</span>' : '')); continue; }
      if (k === 'tasks' && Array.isArray(v)) { out.push(subtasks(v, t.callId)); continue; }
      if (typeof v === 'string' && (v.includes('\n') || v.length > 120)) {
        const lang = /diff|patch/i.test(k) || looksDiff(v) || (t.name === 'edit' && /^[-+]/m.test(v)) ? 'diff' : extLang(a.path || a.file_path);
        out.push(codeBox(k, v, lang));
        continue;
      }
      if (v && typeof v === 'object') { out.push(codeBox(k, JSON.stringify(v, null, 2), 'json')); continue; }
      // File paths open in the editor; "src/x.ts:40-60" (read's range syntax) opens at line 40.
      if (typeof v === 'string' && /^(path|file_path|file|filePath)$/.test(k) && v && !/^[a-z][\w+.-]+:\/\//i.test(v)) { const m = v.match(/(?<=[^\\/]):([^\\/]*)$/), p = m && !/^[a-z]$/i.test(v.slice(0, m.index)) ? v.slice(0, m.index) : v; small.push(`<span><i>${esc(k)}</i> ${openLink(p, p === v ? '' : +(m[1].match(/\d+/)?.[0] || 0) || '', esc(v))}</span>`); continue; }
      small.push(`<span><i>${esc(k)}</i> ${esc(String(v))}</span>`);
    }
    if (small.length) out.unshift(`<div class="kv">${small.join('')}</div>`);
  } else if (t.args && t.args !== '{}') {
    out.push(codeBox('arguments', t.args, 'json'));
    const c = t.name === 'task' && clippedArgs(t.args);
    if (c?.tasks) out.push(subtasks(c.tasks, t.callId));
  }
  if (t.images?.length || t.imageIssue) out.push(toolImagesHtml(t, a));
  if (t.result && !(files.length && t.status !== 'error')) out.push(`<div class="result ${t.status === 'error' ? 'bad' : ''}"><div class="bar"><span>${t.status === 'error' ? 'Error' : 'Output'}</span></div><pre>${looksDiff(t.result) ? highlight(t.result, 'diff') : esc(t.result)}</pre></div>`);
  if (t.result && files.length && t.status !== 'error') out.push(`<details class="raw"><summary>Tool output</summary><pre class="fd-raw">${esc(t.result)}</pre></details>`);
  return out.join('') || '<div class="muted" style="padding:4px 0">No details.</div>';
}

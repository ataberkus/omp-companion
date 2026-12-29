// Codex CLI history ($CODEX_HOME, default ~/.codex): its threads listed beside OMP's, Claude Code's and Antigravity CLI's
// sessions, previewed and resumed in the panel, and imported into OMP. The list comes from Codex's own state database
// (state_<n>.sqlite, the newest), so thousands of threads list at once; without it the rollout files' first lines are read.
// A thread's turns come from Codex itself (app-server thread/turns/list: the same items a live session gets, so a
// preview or resumed session shows the same cards); a rollout file is read directly when codex cannot answer (not
// installed, a subagent's thread it does not list) with what the file keeps.
import { existsSync, readdirSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { codexHome, codexRpc, findCodex, CODEX_CLIENT, CODEX_ENHANCE_CLIENT } from './codex-cli.mjs';
import { codexTool, codexToolResult, codexTodoPhases, codexUserText, codexStripReminders } from './codex-tools.mjs';
import { lineDiff } from '../antigravity/agy-tools.mjs';
import { toolRecord, toolSummary, editFiles } from '../sessions/transcript.mjs';
import { cardImages } from '../media/images.mjs';
import { clip, error } from '../core/util.mjs';
import { ompSources } from '../omp/omp-sdk.mjs';
import { jsonRecords } from '../core/json-lines.mjs';

const str = v => typeof v === 'string' ? v : '';
const ROLLOUT = /(?:^|[\\/])rollout-[^\\/]*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
export const codexIdOf = file => (ROLLOUT.exec(str(file)) || [])[1] || '';
const iso = ms => new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now()).toISOString();
// Text the companion or Codex put into a user message that the user never typed: Codex's injected context blocks.
const INJECTED = /^\s*<(environment_context|user_instructions|turn_aborted|user_shell_command|subagent_notification|permissions instructions|collaboration_mode|skills_instructions|multi_agent_\w+|INSTRUCTIONS)\b/i;
const handoffless = t => { const i = t.indexOf('\n\n---\n\n'); return i > 0 && /^Context from (?:an earlier|the) /i.test(t) ? t.slice(i + 7) : t; };
export const codexUserVisible = t => handoffless(codexStripReminders(t)).trim();

let sqliteOpen;
async function openDb(file) {
 if (!file || !existsSync(file)) return null;
 if (!sqliteOpen) {
  try { const mod = await import('node:sqlite'); sqliteOpen = f => new mod.DatabaseSync(f, { readOnly: true }); }
  catch { try { const mod = await import('bun:sqlite'); sqliteOpen = f => new mod.Database(f, { readonly: true }); } catch { sqliteOpen = () => null; } }
 }
 try { return sqliteOpen(file); } catch { return null; }
}
// The newest state database (state_5.sqlite over state_4.sqlite).
export function codexStateDb(home = codexHome()) {
 try {
  const dbs = readdirSync(home).map(n => /^state_(\d+)\.sqlite$/.exec(n)).filter(Boolean).sort((a, b) => b[1] - a[1]);
  return dbs.length ? path.join(home, dbs[0][0]) : '';
 } catch { return ''; }
}

// ── rollout files ───────────────────────────────────────────────────────────────────────────────────────────────────
async function readLines(file, max = 64 * 1024 * 1024) {
 const st = await fs.stat(file);
 const fh = await fs.open(file, 'r');
 try {
  const n = Math.min(st.size, max);
  const buf = Buffer.alloc(n);
  await fh.read(buf, 0, n, st.size - n);
  let text = buf.toString('utf8');
  if (n < st.size) text = text.slice(text.indexOf('\n') + 1);
  return text.split('\n');
 } finally { await fh.close(); }
}
async function firstLine(file) {
 const fh = await fs.open(file, 'r');
 try {
  const buf = Buffer.alloc(256 * 1024);
  const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
  const t = buf.subarray(0, bytesRead).toString('utf8');
  return t.slice(0, t.indexOf('\n') >= 0 ? t.indexOf('\n') : t.length);
 } finally { await fh.close(); }
}
async function rolloutMeta(file) {
 try { const j = JSON.parse(await firstLine(file)); return j?.type === 'session_meta' ? j.payload || {} : {}; } catch { return {}; }
}
// Rollout files, newest first (sessions/YYYY/MM/DD/rollout-…jsonl), up to `limit`.
async function rolloutFiles(home, limit = 400) {
 const out = [];
 const dir = path.join(home, 'sessions');
 const desc = async d => (await fs.readdir(d).catch(() => [])).sort().reverse();
 for (const y of await desc(dir)) for (const m of await desc(path.join(dir, y))) for (const d of await desc(path.join(dir, y, m))) {
  for (const f of await desc(path.join(dir, y, m, d))) { if (ROLLOUT.test(f)) out.push(path.join(dir, y, m, d, f)); if (out.length >= limit) return out; }
 }
 return out;
}

// apply_patch text as editFiles' results: each file's hunks (no line numbers in a patch: counted from 1).
export function patchFiles(patch) {
 const files = [];
 let cur = null, oldL = [], newL = [];
 const flush = () => {
  if (!cur) return;
  if (cur.op === 'create') cur.diff = lineDiff('', newL.join('\n'));
  else if (cur.op === 'delete') cur.diff = '';
  else cur.diff = lineDiff(oldL.join('\n'), newL.join('\n'));
  files.push(cur);
  cur = null; oldL = []; newL = [];
 };
 for (const line of str(patch).split(/\r?\n/)) {
  let m;
  if ((m = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line))) { flush(); cur = { path: m[2].trim(), op: m[1] === 'Add' ? 'create' : m[1] === 'Delete' ? 'delete' : 'edit' }; continue; }
  if (!cur) continue;
  if ((m = /^\*\*\* Move to: (.+)$/.exec(line))) { cur.from = cur.path; cur.path = m[1].trim(); cur.op = 'rename'; continue; }
  if (/^\*\*\* (End Patch|End of File)/.test(line)) continue;
  if (line.startsWith('@@')) { if (oldL.length || newL.length) { oldL.push('…'); newL.push('…'); } continue; }
  if (line.startsWith('+')) newL.push(line.slice(1));
  else if (line.startsWith('-')) oldL.push(line.slice(1));
  else if (line.startsWith(' ')) { oldL.push(line.slice(1)); newL.push(line.slice(1)); }
 }
 flush();
 return files.slice(0, 30);
}
const parseJson = v => { if (v && typeof v === 'object') return v; try { return JSON.parse(str(v)); } catch { return null; } };
// A response_item call as a card: exec_command / shell as a command, apply_patch as its files, update_plan as the plan,
// MCP calls under their server, anything else by its own name.
function callCard(p) {
 const name = str(p.name);
 const args = parseJson(p.arguments) || (p.type === 'custom_tool_call' ? { input: str(p.input) } : {});
 if (/^(exec_command|shell|local_shell|container\.exec|unified_exec)$/.test(name) || p.type === 'local_shell_call') {
  const a = p.type === 'local_shell_call' ? p.action || {} : args;
  const cmd = Array.isArray(a.command) ? (a.command.length >= 3 && /sh$/.test(a.command[0]) && a.command[1] === '-lc' ? a.command[2] : a.command.join(' ')) : str(a.cmd || a.command);
  return { name: 'bash', args: { command: cmd, ...(a.workdir || a.working_directory ? { cwd: str(a.workdir || a.working_directory) } : {}) }, intent: '' };
 }
 if (name === 'apply_patch') {
  const patch = str(p.input) || str(args.input) || str(args.patch);
  const files = patchFiles(patch);
  return { name: files.length === 1 && files[0].op === 'create' ? 'write' : 'edit', args: { path: files[0]?.path || '', ...(files.length > 1 ? { files: files.map(f => f.path).join(', ') } : {}) }, intent: files.length > 1 ? `${files.length} files` : '', files };
 }
 if (name === 'update_plan') return { name: 'todo', args: { todos: (Array.isArray(args.plan) ? args.plan : []).map(x => ({ content: str(x?.step), status: x?.status === 'in_progress' ? 'in_progress' : x?.status === 'completed' ? 'completed' : 'pending' })) }, intent: str(args.explanation).slice(0, 300), plan: args.plan };
 if (name === 'view_image') return { name: 'read', args: { path: str(args.path) }, intent: 'Viewed image' };
 if (/^(spawn_agent|send_input|wait|close_agent|resume_agent)$/.test(name)) return { name: 'task', args: { ...(args.message || args.prompt ? { prompt: str(args.message || args.prompt).slice(0, 4000) } : {}), ...(args.id || args.ids ? { agents: [].concat(args.ids || args.id).join(', ') } : {}) }, intent: { spawn_agent: 'Started a subagent', send_input: 'Messaged a subagent', wait: 'Waiting for subagents', close_agent: 'Closed a subagent', resume_agent: 'Resumed a subagent' }[name] };
 const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
 return { name: name || 'tool', args: args && typeof args === 'object' ? args : {}, intent: mcp ? `${mcp[1]} MCP` : '' };
}
const outputText = o => {
 if (typeof o === 'string') { const j = parseJson(o); return j && typeof j.output === 'string' ? j.output : o; }
 if (Array.isArray(o)) return o.map(x => str(x?.text)).join('\n');
 if (o && typeof o === 'object') return str(o.output) || str(o.content) || JSON.stringify(o);
 return '';
};

// A tool result updates the same card, even if other calls or messages appeared
// between the two records. Store both offsets so a page can seek to just its rows.
export async function scanRollout(file, { ranges, tail, valid, onBatch }) {
 const calls = new Map(), batch = [];
 let todos = null, title = '', total = 0, count = 0, historyIncomplete = false;
 for await (const { start, end, value: j } of jsonRecords(file, { ranges, tail, valid })) {
  if (batch.length >= 40) await onBatch(batch.splice(0));
  if (!j || typeof j.type !== 'string') { historyIncomplete = true; continue; }
  const push = message => {
   if (message.role === 'user' || message.role === 'assistant') count++;
   const row = { message, pos: total++, start, end };
   batch.push(row);
   return row;
  };
  const p = j?.payload || {};
  const at = j.timestamp || new Date().toISOString();
  if (j.type === 'event_msg') {
   if (p.type === 'thread_name_updated' && str(p.thread_name)) title = p.thread_name;
   if (p.type === 'mcp_tool_call_end') {
    const inv = p.invocation || {};
    const tool = toolRecord(`mcp__${str(inv.server)}__${str(inv.tool)}`, parseJson(inv.arguments) || {}, `${str(inv.server)} MCP`);
    const err = p.result && typeof p.result.Err === 'string' ? p.result.Err : '';
    tool.status = err ? 'error' : 'done';
    tool.result = clip(err || (Array.isArray(p.result?.Ok?.content) ? p.result.Ok.content.map(c => str(c?.text)).join('\n') : ''), 8000);
    push({ id: `tool-${p.call_id || randomUUID()}`, role: 'tool', tool, text: toolSummary(tool), at });
   }
   if (p.type === 'turn_aborted') push({ id: randomUUID(), role: 'system', text: 'Turn stopped.', at });
   continue;
  }
  if (j.type === 'compacted') { push({ id: randomUUID(), role: 'system', text: 'Context compacted.', at }); continue; }
  if (j.type !== 'response_item') continue;
  if (p.type === 'message') {
   const text = (Array.isArray(p.content) ? p.content : []).map(c => str(c?.text)).join('\n');
   const images = (Array.isArray(p.content) ? p.content : []).filter(c => c?.type === 'input_image').length;
   if (p.role === 'user') {
    if (INJECTED.test(text)) continue;
    const said = codexUserVisible(text);
    if (said || images) push({ id: randomUUID(), role: 'user', text: said || 'Image attached', ...(images ? { hasImage: true } : {}), at });
   } else if (p.role === 'assistant' && text.trim()) push({ id: randomUUID(), role: 'assistant', text, at });
   continue;
  }
  if (p.type === 'reasoning') {
   const t = (Array.isArray(p.summary) ? p.summary : []).map(x => str(x?.text)).filter(Boolean).join('\n\n');
   if (t) push({ id: randomUUID(), role: 'thinking', text: t, at });
   continue;
  }
  if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call' || p.type === 'web_search_call') {
   const card = p.type === 'web_search_call' ? { name: 'web_search', args: { query: str(p.action?.query) || (p.action?.queries || []).join(' · ') }, intent: '' } : callCard(p);
   if (card.plan) { const ph = codexTodoPhases(card.plan); if (ph) todos = ph; }
   const tool = toolRecord(card.name, card.args, card.intent);
   tool.status = 'done';
   if (card.files?.length) { const f = editFiles({ perFileResults: card.files }); if (f) tool.files = f; }
   const id = str(p.call_id || p.id) || randomUUID();
   const row = push({ id: `tool-${id}`, role: 'tool', tool, text: toolSummary(tool), at });
   if (p.type !== 'web_search_call') calls.set(id, row);
   continue;
  }
  if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
   const id = str(p.call_id), row = calls.get(id);
   if (!row) continue;
   calls.delete(id);
   const m = row.message;
   const out = outputText(p.output);
   const exit = /Process exited with code (\d+)|exit code:? (\d+)/i.exec(out);
   const failed = (exit && +(exit[1] || exit[2]) !== 0) || /^(error|failed)/i.test(out.trim()) || p.output?.success === false;
   m.tool.status = failed ? 'error' : 'done';
   m.tool.result = clip(out, 8000);
   m.text = toolSummary(m.tool);
   batch.push({ ...row, resultStart: start, resultEnd: end });
  }
 }
 if (batch.length) await onBatch(batch);
 return { todos, count, total, title, historyIncomplete };
}

// Bounded previews keep the fast tail. Full imports stream from the beginning.
// Indexed pages supply only the byte ranges of the requested cards.
export async function rolloutTranscript(file, limit = 150, stash, ranges) {
 const meta = await rolloutMeta(file), messages = [];
 const stats = await scanRollout(file, {
  ranges, tail: limit === Infinity ? Infinity : 64 * 1024 * 1024,
  onBatch(rows) { for (const { pos, message } of rows) messages[pos] = message; },
 });
 const kept = keepLast(messages, limit);
 if (stash) for (const m of kept) if (m.role === 'tool') cardImages(m.tool, null, stash, meta.cwd || '');
 return { meta, messages: kept, ...stats };
}
// `limit` counts conversation messages; tool cards and thoughts between them come along, up to four times as many.
function keepLast(messages, limit) {
 let start = messages.length, said = 0;
 while (start > 0 && messages.length - start < limit * 4) {
  const r = messages[start - 1].role;
  if ((r === 'user' || r === 'assistant') && ++said > limit) break;
  start--;
 }
 return messages.slice(start);
}

// Turns from Codex (thread/turns/list, items in full) as the panel's messages, with the cards a live run shows.
export function turnsMessages(turns, stash, cwd = '') {
 const messages = [];
 for (const t of turns) {
  const at = iso((Number(t.startedAt) || 0) * 1000);
  for (const item of Array.isArray(t.items) ? t.items : []) {
   const itAt = item.startedAtMs ? iso(item.startedAtMs) : at;
   switch (item.type) {
    case 'userMessage': {
     const { text, images } = codexUserText(item.content);
     if (INJECTED.test(text)) break;
     const said = codexUserVisible(text);
     if (said || images) messages.push({ id: str(item.id) || randomUUID(), role: 'user', text: said || 'Image attached', ...(images ? { hasImage: true } : {}), at: itAt });
     break;
    }
    case 'agentMessage': case 'plan': if (str(item.text).trim()) messages.push({ id: str(item.id) || randomUUID(), role: 'assistant', text: item.text, at: itAt }); break;
    case 'reasoning': { const th = [...(item.summary || []), ...((item.summary || []).length ? [] : item.content || [])].filter(Boolean).join('\n\n'); if (th) messages.push({ id: str(item.id) || randomUUID(), role: 'thinking', text: th, at: itAt }); break; }
    case 'contextCompaction': messages.push({ id: str(item.id) || randomUUID(), role: 'system', text: 'Context compacted.', at: itAt }); break;
    case 'exitedReviewMode': if (str(item.review)) messages.push({ id: str(item.id) || randomUUID(), role: 'assistant', text: item.review, at: itAt }); break;
    default: {
     const card = codexTool(item);
     if (!card) break;
     const r = codexToolResult(item);
     const tool = toolRecord(card.name, card.args, card.intent);
     tool.status = r.isError ? 'error' : 'done';
     tool.result = clip(r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), 8000);
     const files = editFiles(r.details);
     if (files) tool.files = files;
     if (stash) cardImages(tool, r.content, stash, cwd);
     if (item.durationMs) tool.ms = item.durationMs;
     messages.push({ id: `tool-${item.id || randomUUID()}`, role: 'tool', tool, text: toolSummary(tool), at: itAt });
    }
   }
  }
  if (t.status === 'failed' && t.error?.message) messages.push({ id: randomUUID(), role: 'system', text: `Error: ${t.error.message}`, at });
  else if (t.status === 'interrupted') messages.push({ id: randomUUID(), role: 'system', text: 'Turn stopped.', at });
 }
 return messages;
}
// The thread's last turns from Codex (newest `turns` turns), oldest first; null when codex cannot answer.
async function codexTurns(id, turns = 40) {
 if (!findCodex()) return null;
 try {
  const r = await codexRpc('thread/turns/list', { threadId: id, limit: turns, sortDirection: 'desc', itemsView: 'full' }, { timeout: 30000 });
  return Array.isArray(r?.data) ? r.data.slice().reverse() : null;
 } catch {
  try { const r = await codexRpc('thread/read', { threadId: id, includeTurns: true }, { timeout: 30000 }); return Array.isArray(r?.thread?.turns) ? r.thread.turns.slice(-turns) : null; }
  catch { return null; }
 }
}

export function createCodexHistory(ctx) {
 const { store, options = {}, dataDir } = ctx;
 // Tests point the companion at their own folders: no Codex home is read unless one is given.
 const home = () => options.codexHome ? path.resolve(options.codexHome) : options.ompSessionsDir ? '' : codexHome();
 // Message counts by rollout file, kept up to date by reading only what a file gained since: {size, mtime, offset, count}.
 const counts = new Map();
 let counting = null;
 const countPending = new Set();
 async function countFile(file) {
  const st = await fs.stat(file).catch(() => null);
  if (!st) return;
  let c = counts.get(file);
  if (c && c.size === st.size && c.mtime === st.mtimeMs) return;
  if (!c || st.size < c.offset) c = { offset: 0, count: 0 };
  const fh = await fs.open(file, 'r');
  try {
   let pos = c.offset, count = c.count, rest = '';
   const buf = Buffer.alloc(1024 * 1024);
   while (pos < st.size) {
    const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, st.size - pos), pos);
    if (!bytesRead) break;
    pos += bytesRead;
    const lines = (rest + buf.subarray(0, bytesRead).toString('utf8')).split('\n');
    rest = lines.pop();
    for (const l of lines) {
     if (!l.includes('"type":"message"')) continue;
     if (/"role":"assistant"/.test(l)) count++;
     else if (/"role":"user"/.test(l) && !/"text":"\s*<(environment_context|user_instructions|turn_aborted|user_shell_command|subagent_notification|permissions instructions|collaboration_mode|skills_instructions|multi_agent_)/.test(l)) count++;
    }
   }
   counts.set(file, { size: st.size, mtime: st.mtimeMs, offset: pos - Buffer.byteLength(rest), count });
  } finally { await fh.close(); }
 }
 function scheduleCounts(files) {
  for (const f of files) countPending.add(f);
  if (counting) return;
  counting = (async () => {
   while (countPending.size) {
    const f = countPending.values().next().value;
    countPending.delete(f);
    await countFile(f).catch(() => {});
   }
  })().finally(() => { counting = null; });
 }

 async function listCodexSessions(limit = 300) {
  const dir = home();
  if (!dir || !existsSync(dir)) return [];
  const own = new Set([CODEX_ENHANCE_CLIENT, `${CODEX_CLIENT}_lookup`]);
  const rows = [];
  const db = await openDb(codexStateDb(dir));
  if (db) {
   try {
    const cols = new Set(db.prepare('PRAGMA table_info(threads)').all().map(c => c.name));
    const has = c => cols.has(c);
    const sel = ['id', 'rollout_path', 'cwd', 'title', 'created_at', 'updated_at', ...['first_user_message', 'preview', 'name', 'model', 'reasoning_effort', 'git_branch', 'originator', 'agent_path', 'agent_nickname', 'attached_thread_parent_id', 'thread_source', 'archived', 'updated_at_ms', 'created_at_ms', 'tokens_used', 'source'].filter(has)];
    const where = has('archived') ? 'WHERE archived = 0' : '';
    const order = has('updated_at_ms') ? 'updated_at_ms' : 'updated_at';
    for (const r of db.prepare(`SELECT ${sel.join(', ')} FROM threads ${where} ORDER BY ${order} DESC LIMIT ?`).all(limit * 2)) {
     if (r.agent_path || r.agent_nickname || r.attached_thread_parent_id || /sub.?agent/i.test(str(r.thread_source)) || /subagent/i.test(str(r.source))) continue;
     if (own.has(str(r.originator))) continue;
     const first = str(r.first_user_message) || str(r.preview);
     if (!first.trim() && !str(r.name)) continue;
     if (first.startsWith('<instructions>')) continue;
     rows.push({ id: str(r.id), file: str(r.rollout_path), cwd: str(r.cwd), title: str(r.name) || str(r.title) || first, preview: first, model: str(r.model), effort: str(r.reasoning_effort), branch: str(r.git_branch),
      createdMs: Number(r.created_at_ms) || Number(r.created_at) * 1000, updatedMs: Number(r.updated_at_ms) || Number(r.updated_at) * 1000, tokens: Number(r.tokens_used) || 0 });
     if (rows.length >= limit) break;
    }
   } catch {} finally { db.close?.(); }
  }
  if (!rows.length) {
   for (const file of await rolloutFiles(dir, limit)) {
    const meta = await rolloutMeta(file);
    if (own.has(str(meta.originator)) || meta.agent_path || meta.source?.subagent) continue;
    const st = await fs.stat(file).catch(() => null);
    if (!st) continue;
    rows.push({ id: str(meta.id) || codexIdOf(file), file, cwd: str(meta.cwd), title: '', preview: '', createdMs: Date.parse(meta.timestamp) || st.birthtimeMs, updatedMs: st.mtimeMs });
   }
  }
  const out = [];
  const stale = [];
  for (const r of rows) {
   if (!r.id || !r.file) continue;
   const st = await fs.stat(r.file).catch(() => null);
   if (!st) continue;
   const c = counts.get(r.file);
   if (!c || c.size !== st.size || c.mtime !== st.mtimeMs) stale.push(r.file);
   const title = (r.title || r.preview || 'Codex CLI session').split('\n')[0].trim().slice(0, 120) || 'Codex CLI session';
   // The panel's own session on this thread: the dashboard shows the two as one row.
   const managedId = store?.sessions?.find(s => s.engine === 'codex' && s.codexThreadId === r.id && !s.hidden)?.id;
   out.push({ engine: 'codex', id: r.id, codexThreadId: r.id, file: r.file, cwd: r.cwd, title, ...(managedId ? { managedId } : {}), preview: codexUserVisible(r.preview).slice(0, 2000),
    ...(c ? { count: c.count } : {}), ...(r.model ? { model: r.model } : {}), ...(r.branch ? { branch: r.branch } : {}),
    createdAt: iso(r.createdMs), updatedAt: iso(Math.max(r.updatedMs || 0, st.mtimeMs)), size: st.size });
  }
  if (stale.length) scheduleCounts(stale);
  return out;
 }

 // Settings › Codex CLI (store.mjs keeps it valid): new sessions, Resume and the engine switch start from it.
 const codexDefaults = () => ({ defaultEngine: store?.claude?.defaultEngine || 'omp', model: store?.codex?.model || '', effort: store?.codex?.effort || '', permissionMode: store?.codex?.permissionMode || '' });

 async function codexFileFor(id) {
  const dir = home();
  if (!dir || !id) return '';
  const db = await openDb(codexStateDb(dir));
  if (db) { try { const r = db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(id); if (r?.rollout_path && existsSync(r.rollout_path)) return r.rollout_path; } catch {} finally { db.close?.(); } }
  for (const f of await rolloutFiles(dir, 5000)) if (codexIdOf(f) === id) return f;
  for (const f of await fs.readdir(path.join(dir, 'archived_sessions')).catch(() => [])) if (codexIdOf(f) === id) return path.join(dir, 'archived_sessions', f);
  return '';
 }
 // A rollout file the history may read: inside Codex's sessions or archived_sessions folder.
 function isCodexFile(file) {
  const dir = home();
  if (!dir || !file || !ROLLOUT.test(str(file))) return false;
  const f = path.resolve(file);
  return ['sessions', 'archived_sessions'].some(sub => { const rel = path.relative(path.join(dir, sub), f); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); });
 }
 function codexFileParam(file) {
  if (!isCodexFile(file)) throw error('Not a Codex CLI session file.', 400);
  return path.resolve(file);
 }

 // A thread's transcript: {id, file, cwd, title, model, updatedAt, count, total, messages, todos}.
 async function codexTranscript(idOrFile, limit = 150) {
  const file = isCodexFile(idOrFile) ? path.resolve(idOrFile) : await codexFileFor(idOrFile);
  const id = codexIdOf(file) || str(idOrFile);
  if (!file) throw error('Codex CLI session not found.', 404);
  const st = await fs.stat(file).catch(() => null);
  if (!st) throw error('Codex CLI session not found.', 404);
  const local = await rolloutTranscript(file, limit, null);
  const turns = await codexTurns(id, Math.max(10, Math.ceil(limit / 2)));
  let messages = local.messages;
  if (turns?.length) {
   const fromCodex = turnsMessages(turns, ctx.stashImages, local.meta.cwd || '');
   if (fromCodex.length) messages = keepLast(fromCodex, limit);
  } else if (ctx.stashImages) for (const m of messages) if (m.role === 'tool') cardImages(m.tool, null, ctx.stashImages, local.meta.cwd || '');
  const c = counts.get(file);
  const db = await openDb(codexStateDb(home()));
  let row = null;
  if (db) { try { row = db.prepare('SELECT * FROM threads WHERE id = ?').get(id) || null; } catch {} finally { db.close?.(); } }
  const title = str(row?.name) || local.title || str(row?.title) || str(row?.first_user_message) || messages.find(m => m.role === 'user')?.text || 'Codex CLI session';
  return { id, file, cwd: str(row?.cwd) || str(local.meta.cwd), title: title.split('\n')[0].slice(0, 120), model: str(row?.model), effort: str(row?.reasoning_effort), branch: str(row?.git_branch),
   updatedAt: iso(Math.max(Number(row?.updated_at_ms) || 0, st.mtimeMs)), count: c?.size === st.size ? c.count : local.count, total: local.total, messages, ...(local.todos ? { todos: local.todos } : {}), size: st.size, mtime: st.mtimeMs };
 }
 // The plan the thread's last update_plan set (a resumed session with no list of its own).
 async function codexLastTodos(id) {
  const file = await codexFileFor(id);
  if (!file) return null;
  let todos = null;
  for (const raw of await readLines(file, 8 * 1024 * 1024).catch(() => [])) {
   if (!raw.includes('update_plan')) continue;
   try { const j = JSON.parse(raw); const p = j.payload || {}; if (p.name === 'update_plan') { const a = parseJson(p.arguments); const ph = codexTodoPhases(a?.plan); if (ph) todos = ph; } } catch {}
  }
  return todos;
 }

 // Imports a thread into OMP's session store with OMP's own importer (codex-import.mjs: what `omp --from-codex` runs after
 // its terminal picker), on Bun like OMP. Resolves the new OMP session file.
 async function importCodex(file) {
  const meta = await rolloutMeta(file);
  const src = ompSources(ctx.ompEntry, dataDir)[0];
  const runtime = process.versions.bun ? process.execPath : 'bun';
  const script = fileURLToPath(new URL('./codex-import.mjs', import.meta.url));
  const id = str(meta.id) || codexIdOf(file);
  const fallback = str(meta.cwd) || os.homedir();
  return await new Promise((resolve, reject) => {
   let out = '', err = '';
   const child = spawn(runtime, [script, src, home() || codexHome(), file, id, fallback], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
   const timer = setTimeout(() => { child.kill(); reject(error('Importing into OMP took longer than 2 minutes.', 504)); }, 120000);
   child.stdout.setEncoding('utf8').on('data', d => { out += d; });
   child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-4000); });
   child.on('error', e => { clearTimeout(timer); reject(error(e.code === 'ENOENT' ? 'Importing into OMP needs Bun (https://bun.sh), which runs OMP’s importer.' : `Could not run OMP’s importer: ${e.message}`, 500)); });
   child.on('close', code => {
    clearTimeout(timer);
    let r; try { r = JSON.parse(out.trim().split('\n').pop()); } catch {}
    if (code === 0 && r?.file) resolve(r.file);
    else reject(error(`OMP could not import this Codex CLI session: ${(err.trim().split('\n').filter(Boolean).slice(-3).join(' ') || 'it exited with code ' + code).slice(0, 800)}`, 502));
   });
  });
 }

 return { listCodexSessions, codexDefaults, codexTranscript, codexLastTodos, codexFileFor, isCodexFile, codexFileParam, importCodex, codexHomeDir: home };
}

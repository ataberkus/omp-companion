// Antigravity CLI session history (~/.gemini/antigravity-cli/conversation_summaries.db): listing saved
// conversations beside OMP and Claude Code, previewing turns, and resuming a conversation in the panel.
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { agyAppDir } from './agy-cli.mjs';
import { agyAskInput, agyAskIntent, agyAnswerSummary } from './agy-questions.mjs';
import { agyTool, agyEditDetails, agyCleanText, agyPath, rowsDiff, agyTodoPhases } from './agy-tools.mjs';
import { toolRecord, toolSummary, editFiles } from '../sessions/transcript.mjs';
import { clip } from '../core/util.mjs';
import { cardImages } from '../media/images.mjs';

let sqliteOpen;
async function openDb(file) {
 if (!existsSync(file)) return null;
 if (!sqliteOpen) {
  try {
   const mod = await import('node:sqlite');
   sqliteOpen = f => new mod.DatabaseSync(f, { readOnly: true });
  } catch {
   const mod = await import('bun:sqlite');
   sqliteOpen = f => new mod.Database(f, { readonly: true });
  }
 }
 try { return sqliteOpen(file); } catch { return null; }
}

export function decodeWorkspaceUri(uri) {
 const raw = String(uri || '').trim();
 if (!raw) return '';
 if (!raw.startsWith('file://')) return raw;
 try {
  const u = new URL(raw);
  let p = decodeURIComponent(u.pathname);
  if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
  return path.normalize(p);
 } catch {
  return raw;
 }
}

function parseWorkspaceUris(raw) {
 if (!raw) return '';
 try {
  const arr = JSON.parse(raw);
  if (Array.isArray(arr) && arr.length) return decodeWorkspaceUri(arr[0]);
 } catch {}
 return '';
}

const isoOrNow = v => {
 const t = Date.parse(String(v || ''));
 return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString();
};

// One protobuf message's fields ([field, bytes], plus [field, number] for varints when asked), or null when the bytes
// are not a clean message. agy keeps each step as an undocumented protobuf; ask_question steps are read structurally
// (agyAskSteps), other tool steps by the few fields agyToolSteps names.
function pbFields(buf, varints = false) {
 const out = [];
 let i = 0;
 const varint = () => {
  let v = 0, s = 0, x;
  do { if (i >= buf.length || s > 49) return null; x = buf[i++]; v += (x & 127) * 2 ** s; s += 7; } while (x & 128);
  return v;
 };
 while (i < buf.length) {
  const key = varint();
  if (key === null) return null;
  const f = Math.floor(key / 8), w = key % 8;
  if (f === 0) return null;
  if (w === 0) { const v = varint(); if (v === null) return null; if (varints) out.push([f, v]); }
  else if (w === 1) i += 8;
  else if (w === 5) i += 4;
  else if (w === 2) {
   const len = varint();
   if (len === null || i + len > buf.length) return null;
   out.push([f, buf.subarray(i, i + len)]);
   i += len;
  } else return null;
  if (i > buf.length) return null;
 }
 return out;
}
const utf8 = b => { const t = Buffer.from(b).toString('utf8'); return t.includes('\ufffd') || /[\x00-\x08\x0e-\x1f]/.test(t) ? null : t; };
// Every nested message ({strings: its direct string fields, all: every string under it}) in a step payload. Bytes that
// read as text and do not open with a low field key (0x08-0x1a: fields 1-3) are text, not a message that happens to parse.
function pbMessages(buf, depth = 0, out = []) {
 const fields = depth < 14 && buf.length ? pbFields(buf) : null;
 if (!fields) return null;
 const msg = { strings: [], all: [] };
 out.push(msg);
 for (const [, b] of fields) {
  const t = utf8(b);
  const sub = b.length > 1 && !(t !== null && b[0] >= 0x20) ? pbMessages(b, depth + 1, out) : null;
  if (sub) msg.all.push(...sub.all);
  else if (t !== null) { msg.strings.push(t); msg.all.push(t); }
 }
 return msg;
}

// agy's ask_question calls in a conversation file: each with its questions (from the call's JSON input) and, when the
// user answered on a form, the answers. A question's own record lists every option; a record of the same question that
// names only some (or a typed answer instead) is the answer. Questions asked in the reply text have no answer record:
// the user's typed reply follows them as their next message.
export async function agyAskSteps(file) {
 const db = await openDb(file);
 if (!db) return [];
 try {
  const rows = db.prepare("SELECT idx, step_payload FROM steps WHERE instr(step_payload, CAST('\"questions\"' AS BLOB)) > 0 ORDER BY idx").all();
  const calls = new Map();
  for (const r of rows) {
   const msgs = [];
   if (!pbMessages(Buffer.from(r.step_payload || []), 0, msgs)) continue;
   for (const m of msgs) {
    for (const s of m.strings) {
     if (!s.startsWith('{') || !s.includes('"questions"') || s.length > 200000) continue;
     let raw; try { raw = JSON.parse(s); } catch { continue; }
     const input = agyAskInput(raw);
     if (!input.questions.length) continue;
     const prev = calls.get(s);
     calls.set(s, { step: Number(r.idx), input, msgs: prev ? [...prev.msgs, ...msgs] : msgs });
    }
   }
  }
  return [...calls.values()].map(({ step, input, msgs }) => {
   const questions = input.questions.map((q, i) => ({ ...q, id: 'q' + (i + 1) }));
   const answers = [];
   for (const q of questions) {
    const labels = new Set(q.options.map(o => o.label));
    for (const m of msgs) {
     if (!m.strings.includes(q.question)) continue;
     const picked = [...new Set(m.all.filter(t => labels.has(t)))];
     const typed = m.all.filter(t => t !== q.question && !labels.has(t) && !/^\d{1,3}$/.test(t) && t.trim());
     if (picked.length === labels.size && labels.size) continue;
     if (!picked.length && !typed.length) continue;
     answers.push({ id: q.id, selectedOptions: picked, ...(typed.length ? { customInput: typed.join(', ') } : {}) });
     break;
    }
   }
   return { step, input, questions, answers: answers.length ? answers : null };
  }).sort((a, b) => a.step - b.step);
 } catch { return []; } finally { db.close?.(); }
}

function askMessage(a, at) {
 const tool = toolRecord('ask', a.input, agyAskIntent(a.input));
 tool.status = 'done';
 if (a.answers) tool.result = agyAnswerSummary(a.questions.filter(q => a.answers.some(x => x.id === q.id)), a.answers);
 return { id: `tool-agy-ask-${a.step}`, role: 'tool', tool, text: toolSummary(tool), at };
}

// agy's tool-result steps (step_type 132) as agy 1.x writes them: field 4 the status (3 done, 6 cancelled, 7 failed),
// 5.4 the call ({1 id, 2 name, 3 JSON input}), 31.2 the error, 140.2.1 the result text and 140.2.6 an Any whose
// FileEdit (2 path) holds every line of the edited file, each tagged unchanged (3), removed (2) or added (1).
const STEP_CANCELLED = 6, STEP_FAILED = 7;
const ROW_OP = { 1: 1, 2: -1, 3: 0 };
const bytesText = b => Buffer.isBuffer(b) ? b.toString('utf8') : '';
function pbAt(buf, ...path) {
 let cur = buf;
 for (const f of path) {
  if (!Buffer.isBuffer(cur)) return undefined;
  cur = pbFields(cur, true)?.find(([n]) => n === f)?.[1];
 }
 return cur;
}
function fileEditRows(buf, rows, depth = 0) {
 const fields = depth < 10 ? pbFields(buf, true) : null;
 for (const [, b] of fields || []) {
  if (!Buffer.isBuffer(b) || !b.length || b[0] >= 0x20) continue;
  const f = pbFields(b, true);
  const kind = f?.filter(([n]) => n === 2) || [], text = f?.filter(([n]) => n === 1) || [];
  if (f && kind.length === 1 && typeof kind[0][1] === 'number' && ROW_OP[kind[0][1]] !== undefined && text.length <= 1 && (!text.length || Buffer.isBuffer(text[0][1])) && f.length === kind.length + text.length) {
   rows.push([ROW_OP[kind[0][1]], bytesText(text[0]?.[1]).replace(/\r$/, '')]);
  } else fileEditRows(b, rows, depth + 1);
 }
 return rows;
}
function decodeToolStep(buf, idx, rowStatus) {
 const call = pbAt(buf, 5, 4);
 const name = bytesText(pbAt(call, 2));
 if (!name) return null;
 let input = {};
 try { input = JSON.parse(bytesText(pbAt(call, 3)) || '{}'); } catch {}
 const out = pbAt(buf, 140, 2);
 const edits = [];
 for (const [f, any] of (Buffer.isBuffer(out) && pbFields(out, true)) || []) {
  if (f !== 6 || !/FileEdit$/.test(bytesText(pbAt(any, 1)))) continue;
  const fe = pbAt(any, 2);
  if (Buffer.isBuffer(fe)) edits.push({ path: agyPath(bytesText(pbAt(fe, 2))), rows: fileEditRows(fe, []) });
 }
 const status = Number(pbAt(buf, 4) ?? rowStatus);
 return { step: idx, id: bytesText(pbAt(call, 1)), name, input, status, error: bytesText(pbAt(buf, 31, 2)), result: bytesText(pbAt(out, 1)), edits };
}

// Decoded steps per conversation file, reused while a step's status is unchanged: a live conversation is reread on
// every step it takes (agy-live.mjs).
const stepCache = new Map();
export async function agyToolSteps(file) {
 const db = await openDb(file);
 if (!db) return [];
 try {
  const rows = db.prepare('SELECT idx, status FROM steps WHERE step_type = 132 ORDER BY idx').all();
  const prev = stepCache.get(file) || new Map(), next = new Map();
  const payload = db.prepare('SELECT step_payload FROM steps WHERE idx = ?');
  for (const r of rows) {
   const idx = Number(r.idx), status = Number(r.status);
   let hit = prev.get(idx);
   if (!hit || hit.status !== status) hit = { status, step: decodeToolStep(Buffer.from(payload.get(r.idx)?.step_payload || []), idx, status) };
   next.set(idx, hit);
  }
  stepCache.delete(file);
  stepCache.set(file, next);
  while (stepCache.size > 8) stepCache.delete(stepCache.keys().next().value);
  return [...next.values()].map(h => h.step).filter(Boolean);
 } catch { return []; } finally { db.close?.(); }
}

// A saved tool step as the card the live run showed: same names, arguments, result and diff.
function toolMessage(t, at) {
 const call = agyTool({ title: t.name, rawInput: t.input });
 const tool = toolRecord(call.name, call.args, call.intent);
 const failed = t.status === STEP_FAILED || t.status === STEP_CANCELLED || !!t.error;
 tool.status = failed ? 'error' : 'done';
 const result = t.error || t.result || (t.status === STEP_CANCELLED ? 'Cancelled.' : '');
 if (result) tool.result = clip(agyCleanText(result), 8000);
 if (!failed) {
  const per = t.edits.filter(e => (e.path || call.path) && e.rows.some(r => r[0])).map(e => ({
   path: e.path || call.path,
   op: e.rows.every(r => r[0] > 0) ? 'create' : call.name === 'write' ? 'write' : 'edit',
   diff: rowsDiff(e.rows),
  }));
  const files = editFiles(per.length ? { perFileResults: per } : agyEditDetails(call, []));
  if (files) tool.files = files;
 } else delete tool.files;
 return { id: `tool-${t.id || 'agy-' + t.step}`, role: 'tool', tool, text: toolSummary(tool), at };
}

// The plan a conversation's last todo step (update_steps) set, as the panel's todo phases; null when it has none. Every
// call counts, as it does live (agy-runner.mjs _toolCard), so the same steps read the same list either way.
function lastPlan(steps) {
 for (let i = steps.length - 1; i >= 0; i--) {
  const call = agyTool({ title: steps[i].name, rawInput: steps[i].input });
  const phases = call.name === 'todo' ? agyTodoPhases(call.args.todos) : null;
  if (phases) return phases;
 }
 return null;
}
export async function agyLastTodos(id, appDir = agyAppDir()) {
 return lastPlan(await agyToolSteps(path.join(appDir, 'conversations', `${id}.db`)));
}

export async function agySummary(id, appDir = agyAppDir()) {
 const db = await openDb(path.join(appDir, 'conversation_summaries.db'));
 if (!db) return null;
 try {
  return db.prepare(
   'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, not_fully_idle FROM conversation_summaries WHERE conversation_id = ?'
  ).get(id) || null;
 } catch { return null; } finally { db.close?.(); }
}

// stash: stashImages, which shows an image read's file on its card (agy keeps only "Showing binary file of type …").
export async function agyTranscript(id, limit = 150, appDir = agyAppDir(), stash) {
 const db = await openDb(path.join(appDir, 'conversation_summaries.db'));
 const file = path.join(appDir, 'conversations', `${id}.db`);
 if (!db) return { id, file, cwd: '', title: 'Antigravity CLI session', messages: [] };
 try {
  const row = db.prepare(
   'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, not_fully_idle FROM conversation_summaries WHERE conversation_id = ?'
  ).get(id);
  const cwd = parseWorkspaceUris(row?.workspace_uris);
  const updatedAt = isoOrNow(row?.last_modified_time);
  const title = String(row?.title || '').trim() || String(row?.preview || '').split('\n')[0].slice(0, 80) || 'Antigravity CLI session';
  const chunks = db.prepare(
   'SELECT chunk_first_step, chunk_last_step, user_body, agent_body FROM conversations_fts WHERE conversation_id = ? ORDER BY chunk_index ASC'
  ).all(id);
  // Past questions read as the question cards they were: an answered one before the reply that went on from it, one
  // asked in the reply text after that reply (the user's typed answer follows). Other tool calls read as the cards the
  // live run showed, in step order before the reply (a chunk's reply text is one block, written after its tools).
  // A one-message read (agy-live's scan for a title and folder) skips the step tables.
  const deep = limit > 1;
  const asks = deep ? await agyAskSteps(file) : [];
  const steps = deep ? await agyToolSteps(file) : [];
  const tools = steps.filter(t => !['ask', 'think'].includes(agyTool({ title: t.name, rawInput: t.input }).name));
  // The plan as it stood at the end: the panel's todo list for this conversation.
  const todos = lastPlan(steps);
  const placed = new Set();
  const inChunk = (ch, x) => !placed.has(x) && x.step >= Number(ch.chunk_first_step) && x.step <= Number(ch.chunk_last_step);
  const before = ch => [...asks.filter(a => a.answers && inChunk(ch, a)), ...tools.filter(t => inChunk(ch, t))]
   .sort((x, y) => x.step - y.step)
   .map(x => { placed.add(x); return x.questions ? askMessage(x, updatedAt) : toolMessage(x, updatedAt); });
  const asksAfter = ch => asks.filter(a => !a.answers && inChunk(ch, a)).map(a => { placed.add(a); return askMessage(a, updatedAt); });
  const messages = [];
  for (const ch of chunks) {
   const u = String(ch.user_body || '').trim();
   const a = String(ch.agent_body || '').trim();
   if (u) messages.push({ id: randomUUID(), role: 'user', text: u, at: updatedAt });
   messages.push(...before(ch));
   if (a) messages.push({ id: randomUUID(), role: 'assistant', text: a, at: updatedAt });
   messages.push(...asksAfter(ch));
  }
  if (!messages.length && row?.preview) {
   messages.push({ id: randomUUID(), role: 'user', text: String(row.preview).trim(), at: updatedAt });
  }
  for (const x of [...asks, ...tools].sort((p, q) => p.step - q.step)) if (!placed.has(x)) messages.push(x.questions ? askMessage(x, updatedAt) : toolMessage(x, updatedAt));
  // `limit` counts conversation messages; tool cards between them come along, up to four times `limit` messages in all.
  let start = messages.length, said = 0;
  while (start > 0 && messages.length - start < limit * 4) {
   if (messages[start - 1].role !== 'tool' && ++said > limit) break;
   start--;
  }
  const kept = messages.slice(start);
  if (stash) for (const m of kept) if (m.role === 'tool') cardImages(m.tool, null, stash, cwd);
  return {
   id,
   file,
   cwd,
   title,
   updatedAt,
   count: row?.step_count || messages.length,
   total: messages.length,
   messages: kept,
   ...(todos ? { todos } : {}),
  };
 } catch {
  return { id, file, cwd: '', title: 'Antigravity CLI session', messages: [] };
 } finally {
  db.close?.();
 }
}

export function createAgyHistory(ctx) {
 const { store, options = {} } = ctx;
 const appDir = () => options.agyAppDir ? path.resolve(options.agyAppDir) : options.ompSessionsDir ? '' : agyAppDir();

 function agyDefaults() {
  const s = store?.settings || {};
  const a = s.agy || {};
  return {
   defaultEngine: s.defaultEngine === 'claude' ? 'claude' : s.defaultEngine === 'agy' ? 'agy' : 'omp',
   model: typeof a.model === 'string' && a.model ? a.model : 'gemini-4-carbon',
   effort: typeof a.effort === 'string' && a.effort ? a.effort : 'medium',
   approvalMode: ['always-ask', 'write', 'yolo'].includes(a.approvalMode) ? a.approvalMode : 'write',
  };
 }

 async function listAgySessions(limit = 200) {
  const dir = appDir();
  if (!dir) return [];
  const db = await openDb(path.join(dir, 'conversation_summaries.db'));
  if (!db) return [];
  try {
   const rows = db.prepare(
    'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, parent_conversation_id, not_fully_idle FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT ?'
   ).all(limit);
   const out = [];
   for (const r of rows) {
    if (r.parent_conversation_id) continue;
    const id = String(r.conversation_id || '');
    if (!id) continue;
    const dbFile = path.join(dir, 'conversations', `${id}.db`);
    const st = await fs.stat(dbFile).catch(() => null);
    if (!st) continue;
    const cwd = parseWorkspaceUris(r.workspace_uris);
    const updatedAt = isoOrNow(r.last_modified_time);
    const preview = String(r.preview || '').trim();
    // An Enhance prompt run (enhance.mjs, `agy acp`) is the companion's own one-shot, not a conversation of the user's.
    if (preview.startsWith('<instructions>')) continue;
    const title = String(r.title || '').trim() || preview.split('\n')[0].slice(0, 120) || 'Antigravity CLI session';
    out.push({
     engine: 'agy',
     agySessionId: id,
     file: dbFile,
     cwd,
     title,
     preview,
     count: Number(r.step_count || 0),
     createdAt: new Date(st.birthtimeMs || st.mtimeMs).toISOString(),
     updatedAt,
     size: st.size,
    });
   }
   return out;
  } catch {
   return [];
  } finally {
   db.close?.();
  }
 }

 return {
  listAgySessions,
  agyDefaults,
  agyTranscript: (id, limit) => agyTranscript(id, limit, appDir() || agyAppDir(), ctx.stashImages),
  // A resumed panel session's plan when it kept none (agy-runner.mjs _start); none where agy's history is not watched.
  agyLastTodos: id => { const dir = appDir(); return dir ? agyLastTodos(id, dir) : null; },
  // A conversation's own database (conversations/<id>.db), which Delete conversation erases; '' where agy's history is not read.
  agyFileFor: id => { const dir = appDir(); return dir && /^[0-9a-f-]{8,80}$/i.test(String(id || '')) ? path.join(dir, 'conversations', `${id}.db`) : ''; },
 };
}

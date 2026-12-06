// Antigravity CLI session history (~/.gemini/antigravity-cli/conversation_summaries.db): listing saved
// conversations beside OMP and Claude Code, previewing turns, and resuming a conversation in the panel.
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { agyAppDir } from './agy-cli.mjs';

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

export async function agySummary(id, appDir = agyAppDir()) {
 const db = await openDb(path.join(appDir, 'conversation_summaries.db'));
 if (!db) return null;
 try {
  return db.prepare(
   'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, not_fully_idle FROM conversation_summaries WHERE conversation_id = ?'
  ).get(id) || null;
 } catch { return null; } finally { db.close?.(); }
}

export async function agyTranscript(id, limit = 150, appDir = agyAppDir()) {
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
   'SELECT user_body, agent_body FROM conversations_fts WHERE conversation_id = ? ORDER BY chunk_index ASC'
  ).all(id);
  const messages = [];
  for (const ch of chunks) {
   const u = String(ch.user_body || '').trim();
   const a = String(ch.agent_body || '').trim();
   if (u) messages.push({ id: randomUUID(), role: 'user', text: u, at: updatedAt });
   if (a) messages.push({ id: randomUUID(), role: 'assistant', text: a, at: updatedAt });
  }
  if (!messages.length && row?.preview) {
   messages.push({ id: randomUUID(), role: 'user', text: String(row.preview).trim(), at: updatedAt });
  }
  return {
   id,
   file,
   cwd,
   title,
   updatedAt,
   count: row?.step_count || messages.length,
   messages: messages.slice(-limit),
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

 return { listAgySessions, agyDefaults, agyTranscript: (id, limit) => agyTranscript(id, limit, appDir() || agyAppDir()) };
}

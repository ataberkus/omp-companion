// HTTP routes for Antigravity CLI (`agy`): CLI status and Re-check, Settings defaults, MCP servers,
// Antigravity CLI's own session history (preview, resume, takeover), and moving a panel session to Antigravity CLI.
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { now, error, exists, resolveDir } from '../core/util.mjs';
import { agyStatus, recheckAgy, findAgy, agyModels, agyMcpList } from '../antigravity/agy-cli.mjs';
import { AGY_MODEL_RE } from '../sessions/launch.mjs';
import { AGY_EFFORTS, AGY_PERMISSION_MODES } from '../antigravity/agy-runner.mjs';
import { agyTranscript } from '../antigravity/agy-history.mjs';
import { handoffSummary } from './claude.mjs';
import { chatImages } from '../media/images.mjs';
import { chatPdfs } from '../media/pdfs.mjs';

const TERMINAL_HOLDS = 'This session is open in Antigravity CLI in a terminal. Take it over to write here.';
const UUID_RE = /^[0-9a-f-]{8,80}$/i;

function agyIdOf(raw) {
 const s = String(raw || '').trim();
 if (UUID_RE.test(s)) return s;
 const b = path.basename(s, '.db');
 if (UUID_RE.test(b)) return b;
 throw error('Invalid Antigravity CLI session ID.');
}

export async function openAgyInPanel(ctx, idOrFile, { model: asked, thinking = '', takeover } = {}) {
 const id = agyIdOf(idOrFile);
 const { store, ensureProject, createSession, persist } = ctx;
 // A deleted conversation is never brought back, nor a session deleted with its worktree or folder copy (its folder is
 // gone or being removed).
 ctx.refuseDeleted?.({ agy: id });
 const existing = store.sessions.find(s => s.engine === 'agy' && s.agySessionId === id && !s.hidden && !s.deleted) ||
  store.sessions.find(s => s.engine === 'agy' && s.agySessionId === id && !s.worktreeRemoved && !s.deleted);
 if (existing) {
  existing.hidden = false;
  if (asked && AGY_MODEL_RE.test(asked)) { existing.agyModel = asked; existing.model = asked; }
  if (thinking && AGY_EFFORTS.includes(thinking)) { existing.thinkingChoice = thinking; existing.thinking = thinking; }
  if (takeover) {
   existing.messages.push({
    id: randomUUID(),
    role: 'system',
    text: `Taken over from Antigravity CLI in a terminal${takeover.pid ? ` (PID ${takeover.pid})` : ''}.${takeover.cut ? ' A tool call that was still running there was cut off.' : ''}`,
    at: now(),
   });
  }
  await ctx.syncAgySession?.(existing).catch(() => {});
  await persist(existing);
  return { s: existing, created: false };
 }

 const tr = await (ctx.agyTranscript ? ctx.agyTranscript(id, 150) : agyTranscript(id, 150));
 const cwd = tr.cwd && await exists(tr.cwd) ? await resolveDir(tr.cwd) : await resolveDir(process.cwd());
 const p = await ensureProject(cwd);
 const d = ctx.agyDefaults?.() || {};
 const model = (asked && AGY_MODEL_RE.test(asked) ? asked : '') || d.model || 'gemini-4-carbon';
 const effort = (thinking && AGY_EFFORTS.includes(thinking) ? thinking : '') || d.effort || 'medium';
 const messages = [...(tr.messages || [])];
 messages.push({
  id: randomUUID(),
  role: 'system',
  text: takeover
   ? `Taken over from Antigravity CLI in a terminal${takeover.pid ? ` (PID ${takeover.pid})` : ''}.${takeover.cut ? ' A tool call that was still running there was cut off.' : ''}`
   : 'Resumed from Antigravity CLI session history. Avoid prompting it here while the same session is open in a terminal.',
  at: now(),
 });

 const s = await createSession(p, {
  title: (tr.title || 'Antigravity CLI session').slice(0, 120),
  native: true,
  messages,
 });
 s.engine = 'agy';
 s.agySessionId = id;
 s.agyModel = model;
 s.model = model;
 s.provider = 'antigravity-cli';
 s.thinkingChoice = effort;
 s.thinking = effort;
 if (d.permissionMode) s.agyPermission = d.permissionMode;
 // The plan the conversation ended with: the panel's todo list (agy-live.mjs syncAgySession keeps it current).
 if (Array.isArray(tr.todos) && tr.todos.length) { s.todos = tr.todos; s.agyTodosSeen = JSON.stringify(tr.todos); }
 await persist(s);
 return { s, created: true };
}

export function agyRoutes(ctx) {
 const { store, persist, lock, command } = ctx;
 const prefs = () => ({ ...(store.agy || {}), defaultEngine: store.claude?.defaultEngine || 'omp' });
 const findSession = id => { const s = store.sessions.find(s => s.id === id); if (!s) throw error('Session not found.', 404); return s; };
 const idle = s => { if (['running', 'queued'].includes(s.status) || s.queuedMessages?.length) throw error('Stop the session and clear its queue first.', 409); };

 return {
  'GET /api/agy': async ({ json }) => {
   const [status, models, mcp] = await Promise.all([agyStatus(), agyModels(), agyMcpList()]);
   json({ ...status, prefs: prefs(), models, mcp });
  },
  'POST /api/agy/recheck': async ({ json }) => {
   recheckAgy();
   const [status, models, mcp] = await Promise.all([agyStatus(), agyModels(), agyMcpList()]);
   json({ ...status, prefs: prefs(), models, mcp });
  },
  'POST /api/agy/prefs': async ({ body, json }) => {
   const p = { ...(store.agy || {}) };
   if (body.defaultEngine !== undefined) {
    if (!['omp', 'claude', 'agy', 'codex'].includes(body.defaultEngine)) throw error('Default engine must be omp, claude, agy or codex.');
    store.claude = { ...(store.claude || {}), defaultEngine: body.defaultEngine };
   }
   if (body.model !== undefined) {
    const m = String(body.model || '').trim();
    if (!AGY_MODEL_RE.test(m)) throw error('Invalid Antigravity model.');
    p.model = m;
   }
   if (body.permissionMode !== undefined) {
    if (body.permissionMode !== '' && !AGY_PERMISSION_MODES.includes(body.permissionMode)) throw error('Unknown permission mode.');
    p.permissionMode = body.permissionMode;
   }
   if (body.effort !== undefined) {
    if (body.effort !== '' && !AGY_EFFORTS.includes(body.effort)) throw error('Effort must be low, medium, high, xhigh or max.');
    p.effort = body.effort;
   }
   store.agy = p;
   await persist([]);
   json({ ...p, defaultEngine: store.claude?.defaultEngine || 'omp' });
  },
  'GET /api/agy/mcp': async ({ json }) => {
   json({ servers: await agyMcpList() });
  },
  'GET /api/agy-sessions/preview': async ({ url, json }) => {
   const id = agyIdOf(url.searchParams.get('id') || url.searchParams.get('file'));
   // Antigravity's own search index keeps a deleted conversation's text, which the companion does not edit: not shown.
   ctx.refuseDeleted?.({ agy: id });
   const pv = await (ctx.agyTranscript ? ctx.agyTranscript(id, 150) : agyTranscript(id, 150));
   json(pv);
  },
  'GET /api/agy-live': async ({ tagged }) => {
   tagged(JSON.stringify(ctx.agyLive?.all() || { rev: 0, sessions: {}, taken: {} }));
  },
  'POST /api/agy-sessions/takeover': async ({ body, json }) => {
   if (!ctx.agyLive) throw error('Antigravity CLI sessions are not watched here.', 503);
   const id = agyIdOf(body.agySessionId || body.file);
   const r = await ctx.agyLive.takeover(id, body.when === undefined ? 'now' : body.when);
   json(r.pending ? r : r.session, r.pending ? 202 : 200);
  },
  'POST /api/agy-sessions/takeover/cancel': async ({ body, json }) => {
   if (!ctx.agyLive) throw error('Antigravity CLI sessions are not watched here.', 503);
   const id = agyIdOf(body.agySessionId || body.file);
   json(await ctx.agyLive.cancelTakeover(id));
  },
  'POST /api/agy-sessions/resume': async ({ body, json }) => {
   const id = agyIdOf(body.agySessionId || body.file);
   const message = typeof body.message === 'string' ? body.message.trim().slice(0, 200000) : '';
   const images = chatImages(body);
   chatPdfs(body);
   const thinking = typeof body.thinking === 'string' && body.thinking ? body.thinking : '';
   if (thinking && !AGY_EFFORTS.includes(thinking)) throw error('Effort must be low, medium, high, xhigh or max.');
   const submitted = !!message || images.length > 0 || !!body.pdfs?.length;
   if (submitted && ctx.agyLive?.terminalHolds(id)) throw error(TERMINAL_HOLDS, 409);
   const send = s => { ctx.noteActive(s, 'prompt'); return lock(s.id, () => command(s, { type: s.status === 'running' ? 'follow_up' : 'prompt', message, images, pdfs: body.pdfs, preview: body.preview }, images)); };
   const { s, created } = await openAgyInPanel(ctx, id, { model: body.model, thinking });
   json(submitted ? await send(s) : s, created ? 201 : 200);
  },
  'POST /api/sessions/continue-agy': async ({ body, json }) => {
   const s = findSession(body.id);
   if (s.engine === 'agy') throw error('This is already an Antigravity CLI session.');
   idle(s);
   if (!findAgy()) throw error('Antigravity CLI (`agy`) not found. Install it, then press Re-check.', 503);
   const summary = handoffSummary(s);
   json(await lock(s.id, async () => {
    await command(s, { type: 'engine', engine: 'agy' });
    s.agyHandoff = summary;
    delete s.sessionFile;
    s.native = false;
    delete s.claudeSessionId;
    delete s.agySessionId;
    await persist(s);
    return s;
   }));
  },
 };
}

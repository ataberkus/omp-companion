// HTTP routes for Codex CLI (`codex`): CLI status and Re-check, Settings › Codex CLI (the panel's defaults and Codex's own
// config.toml), the MCP servers a Codex session loads, Codex's own session history (preview, resume, takeover, import
// into OMP), and moving a panel session to Codex CLI.
import { randomUUID } from 'node:crypto';
import { now, error, exists, resolveDir } from '../core/util.mjs';
import { codexStatus, recheckCodex, findCodex, codexModels, codexMcpList, readCodexConfig, writeCodexConfig, runCodex, CODEX_EFFORTS, CODEX_CONFIG_KEYS } from '../codex/codex-cli.mjs';
import { CODEX_MODEL_RE, CODEX_PERMISSION_MODES } from '../sessions/launch.mjs';
import { codexIdOf } from '../codex/codex-history.mjs';
import { handoffSummary } from './claude.mjs';
import { chatImages } from '../media/images.mjs';
import { chatPdfs } from '../media/pdfs.mjs';

const TERMINAL_HOLDS = 'This session is open in Codex CLI in a terminal. Take it over to write here.';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EFFORT_MSG = `Effort must be one of ${CODEX_EFFORTS.join(', ')}.`;
const MCP_NAME_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;

// A thread id from a thread id or a rollout file path.
export function codexThreadOf(raw) {
 const s = String(raw || '').trim();
 if (UUID_RE.test(s)) return s.toLowerCase();
 const id = codexIdOf(s);
 if (id) return id.toLowerCase();
 throw error('Invalid Codex CLI session ID.');
}

const takeoverNote = t => `Taken over from Codex CLI in a terminal${t.pid ? ` (PID ${t.pid})` : ''}.${t.cut ? ' A command that was still running there was cut off.' : ''}`;

// Opens a Codex thread as a Codex CLI session in the panel (thread/resume on the next message), or the panel's own one on it.
export async function openCodexInPanel(ctx, idOrFile, { model: asked, thinking = '', takeover } = {}) {
 const id = codexThreadOf(idOrFile);
 const { store, ensureProject, createSession, persist } = ctx;
 // A deleted conversation is never brought back, nor a session deleted with its worktree or folder copy (its folder is
 // gone or being removed).
 ctx.refuseDeleted?.({ codex: id, file: ctx.isCodexFile?.(idOrFile) ? idOrFile : undefined });
 const existing = store.sessions.find(s => s.engine === 'codex' && s.codexThreadId === id && !s.hidden && !s.deleted) ||
  store.sessions.find(s => s.engine === 'codex' && s.codexThreadId === id && !s.worktreeRemoved && !s.deleted);
 if (existing) {
  existing.hidden = false;
  if (asked && CODEX_MODEL_RE.test(asked)) { existing.codexModel = asked; existing.model = asked; }
  if (thinking && CODEX_EFFORTS.includes(thinking)) { existing.thinkingChoice = thinking; existing.thinking = thinking; }
  if (takeover) existing.messages.push({ id: randomUUID(), role: 'system', text: takeoverNote(takeover), at: now() });
  await ctx.syncCodexSession?.(existing).catch(() => {});
  await persist(existing);
  return { s: existing, created: false };
 }
 if (!ctx.codexTranscript) throw error('Codex CLI history is not read here.', 503);
 const tr = await ctx.codexTranscript(idOrFile, 150);
 const cwd = tr.cwd && await exists(tr.cwd) ? await resolveDir(tr.cwd) : await resolveDir(process.cwd());
 const p = await ensureProject(cwd);
 const d = ctx.codexDefaults?.() || {};
 const model = (asked && CODEX_MODEL_RE.test(asked) ? asked : '') || tr.model || d.model || '';
 const effort = (thinking && CODEX_EFFORTS.includes(thinking) ? thinking : '') || d.effort || tr.effort || '';
 const messages = [...(tr.messages || [])];
 messages.push({
  id: randomUUID(), role: 'system', at: now(),
  text: takeover ? takeoverNote(takeover) : 'Resumed from Codex CLI session history. Avoid prompting it here while the same session is open in a terminal.',
 });
 const s = await createSession(p, { title: (tr.title || 'Codex CLI session').slice(0, 120), native: true, messages });
 s.engine = 'codex';
 s.codexThreadId = id;
 if (tr.file) s.codexRollout = tr.file;
 s.codexModel = model;
 s.model = model;
 s.provider = 'codex-cli';
 if (effort) { s.thinkingChoice = effort; s.thinking = effort; }
 if (d.permissionMode) s.codexPermission = d.permissionMode;
 // The plan the thread ended with: the panel's todo list (codex-live.mjs syncCodexSession keeps it current).
 if (Array.isArray(tr.todos) && tr.todos.length) { s.todos = tr.todos; s.codexTodosSeen = JSON.stringify(tr.todos); }
 s._codexTotal = tr.total;
 await persist(s);
 return { s, created: true };
}

export function codexRoutes(ctx) {
 const { store, persist, lock, command } = ctx;
 const prefs = () => ({ ...(store.codex || {}), defaultEngine: store.claude?.defaultEngine || 'omp' });
 const findSession = id => { const s = store.sessions.find(s => s.id === id); if (!s) throw error('Session not found.', 404); return s; };
 const idle = s => { if (['running', 'queued'].includes(s.status) || s.queuedMessages?.length) throw error('Stop the session and clear its queue first.', 409); };
 const everything = async () => {
  const [status, models, mcp, config] = await Promise.all([codexStatus(), codexModels(), codexMcpList(), readCodexConfig().catch(e => ({ invalid: e.message }))]);
  return { ...status, prefs: prefs(), models, mcp, config };
 };
 const threadOf = body => codexThreadOf(body.codexThreadId || body.id || body.file);

 return {
  // Settings › Codex CLI and New session: where codex is, its version, sign-in, models, MCP servers and config.toml.
  'GET /api/codex': async ({ json }) => { json(await everything()); },
  'POST /api/codex/recheck': async ({ json }) => { recheckCodex(); json(await everything()); },
  // The panel's own defaults for new Codex CLI sessions ('' = Codex's own default from config.toml).
  'POST /api/codex/prefs': async ({ body, json }) => {
   const p = { ...(store.codex || {}) };
   if (body.defaultEngine !== undefined) {
    if (!['omp', 'claude', 'agy', 'codex'].includes(body.defaultEngine)) throw error('Default engine must be omp, claude, agy or codex.');
    store.claude = { ...(store.claude || {}), defaultEngine: body.defaultEngine };
   }
   if (body.model !== undefined) {
    const m = String(body.model || '').trim().replace(/^codex\//, '');
    if (m && !CODEX_MODEL_RE.test(m)) throw error('Invalid Codex model.');
    p.model = m;
   }
   if (body.permissionMode !== undefined) {
    if (body.permissionMode !== '' && !CODEX_PERMISSION_MODES.includes(body.permissionMode)) throw error('Unknown permission mode.');
    p.permissionMode = body.permissionMode;
   }
   if (body.effort !== undefined) {
    if (body.effort !== '' && !CODEX_EFFORTS.includes(body.effort)) throw error(EFFORT_MSG);
    p.effort = body.effort;
   }
   store.codex = p;
   await persist([]);
   json(prefs());
  },
  // Codex's own config.toml, shared with `codex` in a terminal: {file, exists, text, base, values, effective, keys}.
  'GET /api/codex/settings': async ({ json }) => { json(await readCodexConfig()); },
  // {base, set:{key: value | null}}: null resets a key to Codex's default. 409 when the file changed since `base`.
  'POST /api/codex/settings': async ({ body, json }) => {
   if (typeof body.base !== 'string') throw error('Reload Settings: the version of config.toml you edited is missing.');
   const set = body.set && typeof body.set === 'object' && !Array.isArray(body.set) ? body.set : null;
   if (!set) throw error('Nothing to change.');
   for (const k of Object.keys(set)) if (!Object.hasOwn(CODEX_CONFIG_KEYS, k)) throw error(`${k} cannot be changed here.`);
   json(await writeCodexConfig(body.base, set));
  },
  'GET /api/codex/mcp': async ({ json }) => { json({ servers: await codexMcpList() }); },
  // {action:'add', name, url? | command + args?, env?: {K: V}} or {action:'remove', name}: Codex's own `codex mcp` commands.
  'POST /api/codex/mcp': async ({ body, json }) => {
   const name = String(body.name || '').trim();
   if (!MCP_NAME_RE.test(name)) throw error('Server name: letters, digits, dots, dashes and underscores.');
   if (body.action === 'remove') {
    await runCodex(['mcp', 'remove', name], { timeout: 30000 }).catch(e => { throw error(`Codex could not remove ${name}: ${String(e.stderr || e.message).trim().slice(0, 400)}`, 400); });
   } else if (body.action === 'add') {
    const args = ['mcp', 'add'];
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const cmd = typeof body.command === 'string' ? body.command.trim() : '';
    if (!!url === !!cmd) throw error('Give either a URL or a command.');
    if (url) {
     if (!/^https?:\/\/\S+$/.test(url) || url.length > 1000) throw error('URL must start with http:// or https://.');
     args.push('--url', url);
     if (body.bearerTokenEnvVar) {
      if (!/^[A-Za-z_]\w{0,63}$/.test(body.bearerTokenEnvVar)) throw error('Bearer token variable: an environment variable name.');
      args.push('--bearer-token-env-var', body.bearerTokenEnvVar);
     }
    } else {
     const env = body.env && typeof body.env === 'object' && !Array.isArray(body.env) ? body.env : {};
     for (const [k, v] of Object.entries(env)) {
      if (!/^[A-Za-z_]\w{0,127}$/.test(k) || typeof v !== 'string' || v.length > 4000 || /[\r\n\0]/.test(v)) throw error(`Environment variable ${k}: a NAME and a one-line value.`);
      args.push('--env', `${k}=${v}`);
     }
     const extra = Array.isArray(body.args) ? body.args : typeof body.args === 'string' ? body.args.split(/\s+/).filter(Boolean) : [];
     if (cmd.length > 1000 || /[\r\n\0]/.test(cmd) || extra.some(a => typeof a !== 'string' || a.length > 1000 || /[\r\n\0]/.test(a))) throw error('Command: one line.');
     args.push(name, '--', ...cmd.split(/\s+/).filter(Boolean), ...extra);
    }
    if (url) args.push(name);
    await runCodex(args, { timeout: 60000 }).catch(e => { throw error(`Codex could not add ${name}: ${String(e.stderr || e.message).trim().slice(0, 400)}`, 400); });
   } else throw error('Action must be add or remove.');
   json({ servers: await codexMcpList() });
  },
  'GET /api/codex-sessions/preview': async ({ url, json }) => {
   if (!ctx.codexTranscript) throw error('Codex CLI history is not read here.', 503);
   const q = url.searchParams;
   const raw = q.get('file') || q.get('id') || '';
   const pv = await ctx.codexTranscript(ctx.isCodexFile?.(raw) ? raw : codexThreadOf(raw), 150);
   const live = ctx.codexLive?.of(pv.id);
   json({ ...pv, engine: 'codex', codexThreadId: pv.id, ...(live ? { live } : {}) });
  },
  'GET /api/codex-live': async ({ tagged }) => {
   tagged(JSON.stringify(ctx.codexLive?.all() || { rev: 0, sessions: {}, taken: {} }));
  },
  // {codexThreadId | file, when:'now'|'idle'}: closes the terminal codex and continues the thread in the panel, now or
  // once its turn ends. Answers the panel session, or {pending:true} while it waits for the turn.
  'POST /api/codex-sessions/takeover': async ({ body, json }) => {
   if (!ctx.codexLive) throw error('Codex CLI sessions are not watched here.', 503);
   const r = await ctx.codexLive.takeover(threadOf(body), body.when === undefined ? 'now' : body.when);
   json(r.pending ? r : r.session, r.pending ? 202 : 200);
  },
  'POST /api/codex-sessions/takeover/cancel': async ({ body, json }) => {
   if (!ctx.codexLive) throw error('Codex CLI sessions are not watched here.', 503);
   json(await ctx.codexLive.cancelTakeover(threadOf(body)));
  },
  'POST /api/codex-sessions/resume': async ({ body, json }) => {
   const id = threadOf(body);
   const message = typeof body.message === 'string' ? body.message.trim().slice(0, 200000) : '';
   const images = chatImages(body);
   chatPdfs(body);
   const thinking = typeof body.thinking === 'string' && body.thinking ? body.thinking : '';
   if (thinking && !CODEX_EFFORTS.includes(thinking)) throw error(EFFORT_MSG);
   const submitted = !!message || images.length > 0 || !!body.pdfs?.length;
   if (submitted && ctx.codexLive?.terminalHolds(id)) throw error(TERMINAL_HOLDS, 409);
   const send = s => { ctx.noteActive(s, 'prompt'); return lock(s.id, () => command(s, { type: s.status === 'running' ? 'follow_up' : 'prompt', message, images, pdfs: body.pdfs, preview: body.preview }, images)); };
   const { s, created } = await openCodexInPanel(ctx, body.file && ctx.isCodexFile?.(body.file) ? body.file : id, { model: body.model, thinking });
   json(submitted ? await send(s) : s, created ? 201 : 200);
  },
  // Imports a Codex thread into OMP's own session history with OMP's --from-codex importer; the dashboard opens the file.
  'POST /api/codex-sessions/import': async ({ body, json }) => {
   if (!ctx.importCodex) throw error('Codex CLI history is not read here.', 503);
   const file = body.file && ctx.isCodexFile?.(body.file) ? ctx.codexFileParam(body.file) : await ctx.codexFileFor(threadOf(body));
   if (file) ctx.refuseDeleted?.({ file, codex: codexIdOf(file) || undefined });
   if (!file) throw error('Codex CLI session not found.', 404);
   json({ file: await ctx.importCodex(file) }, 201);
  },
  // Continue in Codex CLI: a panel session (OMP, Claude Code or Antigravity CLI) moves to Codex, which starts from a summary.
  'POST /api/sessions/continue-codex': async ({ body, json }) => {
   const s = findSession(body.id);
   if (s.engine === 'codex') throw error('This is already a Codex CLI session.');
   idle(s);
   if (!findCodex()) throw error('Codex CLI not found. Install it (npm install -g @openai/codex), then press Re-check.', 503);
   const summary = handoffSummary(s);
   const model = String(s.provider === 'openai' || s.provider === 'openai-codex' ? s.model || '' : '').replace(/^(openai|openai-codex)\//, '');
   json(await lock(s.id, async () => {
    await command(s, { type: 'engine', engine: 'codex' });
    if (model && CODEX_MODEL_RE.test(model) && /^(gpt|o\d|codex)/i.test(model)) { s.codexModel = model; s.model = model; }
    s.codexHandoff = summary;
    delete s.sessionFile;
    s.native = false;
    delete s.claudeSessionId;
    delete s.agySessionId;
    delete s.codexThreadId;
    delete s.codexRollout;
    await persist(s);
    return s;
   }));
  },
 };
}

export { TERMINAL_HOLDS as CODEX_TERMINAL_HOLDS };

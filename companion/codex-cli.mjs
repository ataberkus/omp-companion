// Codex CLI (OpenAI's `codex`) on this machine: where it is, its version, login state, models, MCP servers, rate limits
// and its own config.toml, plus the JSON-RPC client every Codex session and lookup talks to (`codex app-server`, one
// JSON object per line over stdio). Nothing runs through a shell. The desktop app starts without the shell's PATH
// (macOS: launchd's bare one), so the usual install folders are searched too; an npm install (codex.js, or codex.cmd on
// Windows) runs as node plus the package's codex.js, which finds the native binary and its helpers itself.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { exec } from './util.mjs';

const win = process.platform === 'win32';
const isFile = p => { try { return statSync(p).isFile(); } catch { return false; } };

// Codex's home ($CODEX_HOME, else ~/.codex): config.toml, auth.json, sessions/ (rollouts) and the state database.
export const codexHome = () => path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
export const codexConfigFile = () => path.join(codexHome(), 'config.toml');

// The oldest codex whose app-server speaks what the companion uses (thread/turn API v2, steering, plan updates).
export const CODEX_MIN_VERSION = '0.120.0';
// The name Codex records as each thread's originator; history tells the companion's own enhance runs apart by it.
export const CODEX_CLIENT = 'omp_control_room';
export const CODEX_ENHANCE_CLIENT = 'omp_control_room_enhance';

// Built-in roster when `model/list` cannot be reached (offline, logged out, before codex is installed).
export const CODEX_DEFAULT_MODELS = [
 { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', isDefault: true },
 { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
 { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
];
export const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

function fallbackDirs(home = os.homedir(), env = process.env) {
 if (win) return [
  path.join(home, '.codex', 'bin'), path.join(home, '.local', 'bin'),
  env.APPDATA && path.join(env.APPDATA, 'npm'),
  env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'codex'),
  env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Codex', 'resources'),
  env.ProgramFiles && path.join(env.ProgramFiles, 'Codex'),
  path.join(home, '.bun', 'bin'), path.join(home, 'scoop', 'shims'),
  env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'pnpm'),
 ].filter(Boolean);
 return [
  path.join(home, '.codex', 'bin'), path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin',
  path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.volta', 'bin'),
  path.join(home, '.local', 'share', 'pnpm'), path.join(home, 'Library', 'pnpm'),
  '/Applications/Codex.app/Contents/Resources', path.join(home, 'Applications', 'Codex.app', 'Contents', 'Resources'),
  '/usr/bin', '/snap/bin', ...nodeManagerDirs(home),
 ];
}
// npm's global bin under nvm or fnm, newest Node first: a desktop app started from the Dock or a launcher has no shell to set them.
function nodeManagerDirs(home) {
 const out = [];
 for (const root of [path.join(home, '.nvm', 'versions', 'node'), path.join(home, '.local', 'share', 'fnm', 'node-versions'), path.join(home, 'Library', 'Application Support', 'fnm', 'node-versions')]) {
  let names = [];
  try { names = readdirSync(root); } catch { continue; }
  const num = v => String(v).replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  names.sort((a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; });
  for (const n of names) out.push(path.join(root, n, 'bin'), path.join(root, n, 'installation', 'bin'));
 }
 return out;
}
function which(name, dirs) { for (const d of dirs) { const f = path.join(d, name); if (isFile(f)) return f; } return null; }
// An npm shim (codex.cmd) -> node plus the package's codex.js.
function resolveShim(cmd, dirs) {
 const dir = path.dirname(cmd);
 let script = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
 if (!isFile(script)) { try { const m = readFileSync(cmd, 'utf8').match(/%~?dp0%?\\([^"\r\n]+?\.(?:js|exe))/i); if (m) script = path.join(dir, m[1]); } catch {} }
 if (!isFile(script)) return null;
 if (/\.exe$/i.test(script)) return { command: script, prefix: [], path: script, kind: 'exe' };
 const node = which('node.exe', [dir]) || which('node.exe', dirs);
 return node ? { command: node, prefix: [script], path: script, kind: 'node' } : null;
}

let cached;
// The codex to run: { command, prefix, path, kind } or null. CODEX_BIN / PI_CODEX_PATH points at a specific one.
// Cached; recheckCodex() looks again.
export function findCodex({ env = process.env, home = os.homedir() } = {}) {
 if (cached !== undefined) return cached;
 const pathDirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
 const dirs = [...new Set([...pathDirs, ...fallbackDirs(home, env)])];
 const pick = f => {
  if (!f || !isFile(f)) return null;
  if (win && /\.(cmd|bat)$/i.test(f)) return resolveShim(f, dirs);
  let real = f;
  try { real = realpathSync(f); } catch {}
  // npm's bin link points at codex.js: run it with node, so a desktop app without node on PATH still starts it.
  if (/\.(c|m)?js$/i.test(real)) {
   const node = which(win ? 'node.exe' : 'node', [path.dirname(process.execPath), ...dirs]);
   return node ? { command: node, prefix: [real], path: real, kind: 'node' } : null;
  }
  return { command: f, prefix: [], path: f, kind: 'exe' };
 };
 const explicit = env.CODEX_BIN || env.PI_CODEX_PATH;
 let found = explicit ? pick(path.resolve(explicit)) : null;
 const names = win ? ['codex.exe', 'codex.cmd'] : ['codex'];
 for (const d of dirs) { if (found) break; for (const n of names) { found = pick(path.join(d, n)); if (found) break; } }
 cached = found;
 return cached;
}
export function recheckCodex() { cached = undefined; versionCache = undefined; modelsCache = undefined; closeUtility(); return findCodex(); }

// What every codex the companion starts gets: the companion's environment without other agents' credentials, the parent
// session's links (a companion started from inside a Codex, Claude Code or OMP session) or a sandbox marker that would
// make codex think it already runs inside one. OPENAI_API_KEY stays: it is one of Codex's own ways to sign in.
const FOREIGN_CODEX_ENV = /^(ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_CONFIG_DIR$|CLAUDE_PID$|CLAUDE_EFFORT$|OMP_|PI_|CODEX_SANDBOX|CODEX_THREAD_ID$|CODEX_CI$|CODEX_INTERNAL_|GEMINI_API_KEY$|AGY_)/i;
export function codexEnv(extra = {}) {
 const env = {};
 for (const [k, v] of Object.entries(process.env)) if (!FOREIGN_CODEX_ENV.test(k)) env[k] = v;
 return { ...env, NO_COLOR: '1', FORCE_COLOR: '0', ...extra };
}
const run = (bin, args, opts = {}) => exec(bin.command, [...bin.prefix, ...args], { timeout: 20000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, ...opts, env: codexEnv(opts.env) });
export const runCodex = async (args, opts) => { const bin = findCodex(); if (!bin) throw Object.assign(new Error('Codex CLI not found. Install it (npm install -g @openai/codex), then press Re-check.'), { status: 409 }); return run(bin, args, opts); };

// "0.177.3" < "0.180.0"
export const versionBelow = (v, min) => {
 const a = String(v || '').split(/[.-]/).map(n => parseInt(n, 10) || 0), b = String(min).split('.').map(Number);
 for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== b[i]) return (a[i] || 0) < b[i]; }
 return false;
};
let versionCache;
// "0.177.3" from `codex --version` ("codex-cli 0.177.3"); null when codex is missing or does not answer.
export async function codexVersion() {
 const bin = findCodex();
 if (!bin) return null;
 if (versionCache?.path === bin.path) return versionCache.version;
 try {
  const { stdout } = await run(bin, ['--version']);
  const version = (String(stdout).match(/(\d+\.\d+\.\d+(?:[-.][\w.]+)?)/) || [])[1] || String(stdout).trim().split(/\s+/).pop() || null;
  versionCache = { path: bin.path, version };
  return version;
 } catch { return null; }
}

// Signed in? `codex login status` ("Logged in using ChatGPT" / "Logged in using an API key" / "Not logged in", exit 1),
// with account/read's account (plan, email) when the app-server answers.
export async function codexLoginState() {
 const bin = findCodex();
 if (!bin) return { loggedIn: false, error: 'Codex CLI not found.' };
 let out = '';
 try { const r = await run(bin, ['login', 'status'], { timeout: 15000 }); out = `${r.stdout}${r.stderr}`; }
 catch (e) { out = `${e.stdout || ''}${e.stderr || ''}`; if (!out.trim()) return { loggedIn: null, error: String(e.message || '').slice(0, 300) }; }
 const text = out.trim();
 if (/not logged in|logged out/i.test(text)) return { loggedIn: false, error: 'Codex CLI is not signed in.' };
 if (!/logged in/i.test(text)) return { loggedIn: null, error: text.slice(0, 300) };
 const method = /chatgpt/i.test(text) ? 'ChatGPT' : /api key/i.test(text) ? 'API key' : /access token|agent identity/i.test(text) ? 'access token' : '';
 const acc = await codexRpc('account/read', { refreshToken: false }, { timeout: 8000 }).catch(() => null);
 const a = acc?.account;
 return { loggedIn: true, method, plan: a?.planType ? String(a.planType) : '', account: a?.email ? String(a.email) : '' };
}

let modelsCache;
const effortName = e => String(e?.reasoningEffort ?? e ?? '').toLowerCase();
// Codex's models ({id, label, efforts, defaultEffort, isDefault, description}), from model/list; the built-in roster
// when it cannot answer.
export async function codexModels() {
 const bin = findCodex();
 if (!bin) return CODEX_DEFAULT_MODELS;
 if (modelsCache && Date.now() - modelsCache.at < 5 * 60_000 && modelsCache.path === bin.path) return modelsCache.models;
 try {
  const data = [];
  let cursor = null;
  for (let i = 0; i < 5; i++) {
   const r = await codexRpc('model/list', { cursor, limit: 100 }, { timeout: 15000 });
   data.push(...(r?.data || []));
   if (!r?.nextCursor) break;
   cursor = r.nextCursor;
  }
  const models = data.filter(m => m && !m.hidden && (m.model || m.id)).map(m => ({
   id: String(m.model || m.id), label: String(m.displayName || m.model || m.id),
   efforts: (m.supportedReasoningEfforts || []).map(effortName).filter(Boolean),
   defaultEffort: effortName(m.defaultReasoningEffort) || '', isDefault: !!m.isDefault,
   description: String(m.description || ''), images: !Array.isArray(m.inputModalities) || m.inputModalities.includes('image'),
  }));
  if (!models.length) return CODEX_DEFAULT_MODELS;
  modelsCache = { path: bin.path, models, at: Date.now() };
  return models;
 } catch { return modelsCache?.models || CODEX_DEFAULT_MODELS; }
}

// `codex mcp list --json`: [{name, enabled, transport:{type, command, args, url}, auth_status}] as the panel's MCP rows.
export function parseCodexMcpList(out) {
 let list;
 try { list = JSON.parse(String(out || '[]')); } catch { return []; }
 if (!Array.isArray(list)) return [];
 return list.filter(s => s && s.name).map(s => {
  const t = s.transport || {};
  const target = t.type === 'stdio' ? [t.command, ...(Array.isArray(t.args) ? t.args : [])].filter(Boolean).join(' ') : String(t.url || '');
  return { name: String(s.name), type: t.type === 'stdio' ? 'stdio' : t.type ? 'http' : '', status: s.enabled === false ? (s.disabled_reason ? `disabled: ${s.disabled_reason}` : 'disabled') : 'enabled', target, ok: s.enabled !== false, auth: s.auth_status ? String(s.auth_status) : '' };
 });
}
export async function codexMcpList() {
 const bin = findCodex();
 if (!bin) return [];
 try { const { stdout } = await run(bin, ['mcp', 'list', '--json'], { timeout: 15000 }); return parseCodexMcpList(stdout); }
 catch { return []; }
}

// A rate-limit snapshot (account/rateLimits/read or account/rateLimits/updated) in the usage report shape the panel and
// iOS share (antigravity-usage.mjs): the 5-hour and weekly windows, and credits when the plan has them.
const windowLabel = mins => !mins ? 'Limit' : mins <= 360 ? `${Math.round(mins / 60) || 1}-hour` : mins >= 10000 && mins <= 10200 ? 'Weekly' : mins >= 40000 ? 'Monthly' : `${Math.round(mins / 1440)}-day`;
export function codexUsageReport(snapshot, account = '') {
 const snaps = snapshot?.rateLimitsByLimitId && typeof snapshot.rateLimitsByLimitId === 'object' ? Object.values(snapshot.rateLimitsByLimitId) : [snapshot?.rateLimits || snapshot].filter(Boolean);
 const windows = [];
 for (const s of snaps) {
  if (!s || typeof s !== 'object') continue;
  const group = s.limitName && !/^codex$/i.test(s.limitName) ? String(s.limitName) : '';
  for (const [key, w] of [['primary', s.primary], ['secondary', s.secondary]]) {
   if (!w || typeof w.usedPercent !== 'number') continue;
   const used = Math.max(0, Math.min(100, w.usedPercent)), rem = 100 - used;
   const label = `${windowLabel(w.windowDurationMins)}${group ? ` · ${group}` : ''}`;
   windows.push({
    id: `${s.limitId || 'codex'}-${key}`, label,
    status: rem <= 0 ? 'exhausted' : rem <= 10 ? 'warning' : 'ok',
    ...(w.resetsAt ? { resetsAt: (w.resetsAt > 1e12 ? w.resetsAt : w.resetsAt * 1000) } : {}),
    amount: { unit: 'percent', remainingFraction: rem / 100, usedFraction: used / 100, remaining: rem, used, limit: 100 },
   });
  }
  const c = s.credits;
  if (c && c.hasCredits && !c.unlimited && c.balance != null) windows.push({ id: `${s.limitId || 'codex'}-credits`, label: 'Credits', status: Number(c.balance) <= 0 ? 'exhausted' : 'ok', amount: { unit: 'credits', remaining: Number(c.balance) || 0 } });
 }
 if (!windows.length) return null;
 const plan = (snapshot?.rateLimits || snapshot)?.planType;
 return { provider: 'codex-cli', label: 'Codex CLI', accounts: [{ account: account || (plan ? `Codex · ${plan}` : 'Codex CLI'), windows }] };
}
export async function codexUsage() {
 if (!findCodex()) return null;
 try { return codexUsageReport(await codexRpc('account/rateLimits/read', null, { timeout: 15000 })); }
 catch { return null; }
}

// Everything Settings and New session show, in one call.
export async function codexStatus() {
 const bin = findCodex();
 if (!bin) return { found: false, path: '', version: null, login: { loggedIn: false }, home: codexHome(), reason: 'Codex CLI not found. Install it (npm install -g @openai/codex), then press Re-check' };
 const [version, login] = await Promise.all([codexVersion(), codexLoginState()]);
 const outdated = !!version && versionBelow(version, CODEX_MIN_VERSION);
 const reason = outdated ? `Codex CLI ${version} is too old for the companion (needs ${CODEX_MIN_VERSION} or newer). Update it (codex update), then press Re-check`
  : login.loggedIn === false ? 'Codex CLI is not signed in. Run `codex login` in a terminal, then press Re-check' : '';
 return { found: true, path: bin.path, kind: bin.kind, version, outdated, minVersion: CODEX_MIN_VERSION, login, home: codexHome(), reason };
}

// ── JSON-RPC over `codex app-server` ────────────────────────────────────────────────────────────────────────────────
// One client per process: request(method, params) -> result; notifications to onNotify(method, params); requests from
// codex (approvals, questions) to onRequest(method, params, id) whose answer is sent with respond(id, result).
export class CodexServer {
 constructor({ cwd, client = CODEX_CLIENT, title = 'OMP Control Room', version = '1', onNotify, onRequest, onExit, onStderr, env } = {}) {
  this.opts = { cwd, client, title, version, onNotify, onRequest, onExit, onStderr, env };
  this.pending = new Map();
  this.seq = 0;
  this.alive = false;
  this.stderr = '';
 }
 async start() {
  const bin = findCodex();
  if (!bin) throw Object.assign(new Error('Codex CLI not found. Install it (npm install -g @openai/codex), then press Re-check.'), { code: 'codex-missing' });
  const o = this.opts;
  const child = spawn(bin.command, [...bin.prefix, 'app-server'], { cwd: o.cwd || os.homedir(), env: codexEnv(o.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !win });
  this.child = child;
  this.pid = child.pid;
  this.alive = true;
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => {
   buf += d;
   let i;
   while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) this._line(line); }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => { this.stderr = (this.stderr + d).slice(-8000); o.onStderr?.(d); });
  child.stdin.on('error', () => {});
  const exited = new Promise(res => {
   child.on('error', e => { this.spawnError = e; });
   child.on('exit', (code, signal) => {
    this.alive = false;
    const err = Object.assign(new Error(this.exitMessage(code, signal)), { code: 'codex-exit' });
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
    res();
    o.onExit?.(code, signal, this.stderr);
   });
  });
  this.exited = exited;
  try {
   this.init = await this.request('initialize', { clientInfo: { name: o.client, title: o.title, version: o.version }, capabilities: { experimentalApi: true, requestAttestation: false } }, { timeout: 30000 });
  } catch (e) {
   this.kill();
   if (this.spawnError) throw Object.assign(new Error(`Could not start Codex CLI: ${this.spawnError.message}`), { code: 'codex-missing' });
   throw e;
  }
  this.notify('initialized');
  return this.init;
 }
 exitMessage(code, signal) {
  const tail = this.stderr.trim().split(/\r?\n/).filter(l => l.trim() && !/^\s*(WARN|INFO|DEBUG|TRACE)\b/.test(l)).slice(-3).join(' ').slice(0, 400);
  if (/unrecognized subcommand|unexpected argument 'app-server'/i.test(this.stderr)) return `This Codex CLI has no app-server. Update it (codex update), needs ${CODEX_MIN_VERSION} or newer.`;
  return `Codex CLI stopped${signal ? ` (${signal})` : code != null ? ` (exit code ${code})` : ''}${tail ? `: ${tail}` : '.'}`;
 }
 _line(line) {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id != null && (m.result !== undefined || m.error !== undefined) && !m.method) {
   const p = this.pending.get(m.id);
   if (!p) return;
   this.pending.delete(m.id);
   clearTimeout(p.timer);
   if (m.error) p.reject(Object.assign(new Error(String(m.error.message || 'Codex request failed.')), { rpc: m.error, code: m.error.code }));
   else p.resolve(m.result);
   return;
  }
  if (m.method && m.id != null) {
   if (!this.opts.onRequest) { this.respondError(m.id, 'Not supported by this client.', -32601); return; }
   // undefined: the handler answers later itself (an approval waiting on a person).
   Promise.resolve().then(() => this.opts.onRequest(m.method, m.params || {}, m.id)).then(r => { if (r !== undefined) this.respond(m.id, r); }, e => this.respondError(m.id, e?.message || 'Failed.'));
   return;
  }
  if (m.method) { try { this.opts.onNotify?.(m.method, m.params || {}); } catch (e) { console.error('[codex] notification', m.method, e); } }
 }
 _send(o) { if (!this.alive) return false; try { this.child.stdin.write(JSON.stringify(o) + '\n'); return true; } catch { return false; } }
 request(method, params, { timeout = 120000 } = {}) {
  if (!this.alive) return Promise.reject(Object.assign(new Error('Codex CLI is not running.'), { code: 'codex-exit' }));
  const id = ++this.seq;
  return new Promise((resolve, reject) => {
   const timer = timeout ? setTimeout(() => { this.pending.delete(id); reject(Object.assign(new Error(`Codex did not answer ${method} in ${Math.round(timeout / 1000)} s.`), { code: 'timeout' })); }, timeout) : null;
   this.pending.set(id, { resolve, reject, timer, method });
   if (!this._send(params === undefined || params === null ? { id, method } : { id, method, params })) { this.pending.delete(id); clearTimeout(timer); reject(Object.assign(new Error('Codex CLI is not running.'), { code: 'codex-exit' })); }
  });
 }
 notify(method, params) { this._send(params === undefined ? { method } : { method, params }); }
 respond(id, result) { this._send({ id, result }); }
 respondError(id, message, code = -32000) { this._send({ id, error: { code, message: String(message) } }); }
 kill(signal = 'SIGTERM') {
  if (!this.child || !this.alive) return;
  const pid = this.child.pid;
  try {
   if (win) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
   else { try { process.kill(-pid, signal); } catch { this.child.kill(signal); } }
  } catch {}
 }
 async close(ms = 3000) {
  if (!this.alive) return;
  try { this.child.stdin.end(); } catch {}
  const t = setTimeout(() => this.kill(), ms);
  await this.exited;
  clearTimeout(t);
 }
}

// A shared app-server for lookups (models, account, rate limits, config, thread history): started on first use, closed
// after a minute without one.
let utility = null, utilityIdle = null;
function closeUtility() { const u = utility; utility = null; clearTimeout(utilityIdle); u?.then(s => s.close(1000), () => {}); }
export function codexRpc(method, params, { timeout = 30000 } = {}) {
 if (!findCodex()) return Promise.reject(new Error('Codex CLI not found.'));
 clearTimeout(utilityIdle);
 if (!utility) {
  const s = new CodexServer({ cwd: os.homedir(), client: `${CODEX_CLIENT}_lookup`, onExit: () => { if (utility === p) utility = null; }, onRequest: () => ({ decision: 'decline' }) });
  const p = s.start().then(() => s);
  utility = p;
  p.catch(() => { if (utility === p) utility = null; });
 }
 const u = utility;
 const idle = () => { clearTimeout(utilityIdle); utilityIdle = setTimeout(closeUtility, 60_000); utilityIdle.unref?.(); };
 return u.then(s => s.request(method, params, { timeout })).finally(idle);
}
export const stopCodexUtility = closeUtility;

// ── config.toml ─────────────────────────────────────────────────────────────────────────────────────────────────────
// The keys Settings › Codex CLI edits in Codex's own config.toml (shared with `codex` in a terminal), each with its check.
export const CODEX_CONFIG_KEYS = {
 model: v => typeof v === 'string' && /^[\w.:/-]{1,120}$/.test(v),
 model_reasoning_effort: v => CODEX_EFFORTS.includes(v),
 model_reasoning_summary: v => ['auto', 'concise', 'detailed', 'none'].includes(v),
 model_verbosity: v => ['low', 'medium', 'high'].includes(v),
 approval_policy: v => ['untrusted', 'on-request', 'on-failure', 'never'].includes(v),
 sandbox_mode: v => ['read-only', 'workspace-write', 'danger-full-access'].includes(v),
 'sandbox_workspace_write.network_access': v => typeof v === 'boolean',
 web_search: v => ['disabled', 'cached', 'live'].includes(v),
 'tools.view_image': v => typeof v === 'boolean',
 hide_agent_reasoning: v => typeof v === 'boolean',
 show_raw_agent_reasoning: v => typeof v === 'boolean',
 file_opener: v => ['vscode', 'vscode-insiders', 'windsurf', 'cursor', 'none'].includes(v),
};
const digest = t => createHash('sha256').update(t).digest('hex').slice(0, 24);
const getPath = (o, key) => key.split('.').reduce((v, k) => v && typeof v === 'object' ? v[k] : undefined, o);
// The file as it stands: {file, exists, text, base, values (the edited keys' current values), mcpServers, invalid}.
export async function readCodexConfig() {
 const file = codexConfigFile();
 let text = '';
 let exists = false;
 try { text = readFileSync(file, 'utf8'); exists = true; } catch {}
 let config = null, invalid = '';
 if (findCodex()) {
  try { config = (await codexRpc('config/read', { includeLayers: false }, { timeout: 15000 }))?.config || null; }
  catch (e) { invalid = String(e.message || e).slice(0, 400); }
 }
 const user = parseTomlLoose(text);
 const values = Object.fromEntries(Object.keys(CODEX_CONFIG_KEYS).map(k => [k, getPath(user, k)]).filter(([, v]) => v !== undefined));
 const effective = config ? Object.fromEntries(Object.keys(CODEX_CONFIG_KEYS).map(k => [k, getPath(config, k)]).filter(([, v]) => v !== undefined && v !== null)) : {};
 const mcp = config?.mcp_servers && typeof config.mcp_servers === 'object' ? Object.keys(config.mcp_servers) : Object.keys(user.mcp_servers || {});
 return { file, exists, text, base: digest(text), values, effective, mcpServers: mcp, invalid, keys: Object.keys(CODEX_CONFIG_KEYS) };
}
// Set (or with null, remove) keys in config.toml through codex's own writer, which keeps comments and formatting. The
// file must still be what `base` describes (409 otherwise); a copy of it is kept as config.toml.omp-backup first.
export async function writeCodexConfig(base, changes) {
 const { promises: fs } = await import('node:fs');
 const file = codexConfigFile();
 let text = '';
 try { text = await fs.readFile(file, 'utf8'); } catch {}
 if (base !== digest(text)) throw Object.assign(new Error('config.toml changed since it was opened (Codex or another editor wrote it). Reload and try again.'), { status: 409 });
 const edits = [];
 for (const [key, value] of Object.entries(changes || {})) {
  const ok = CODEX_CONFIG_KEYS[key];
  if (!ok) throw Object.assign(new Error(`${key} cannot be changed here.`), { status: 400 });
  if (value !== null && !ok(value)) throw Object.assign(new Error(`${key}: ${JSON.stringify(value)} is not a valid value.`), { status: 400 });
  edits.push({ keyPath: key, value, mergeStrategy: 'replace' });
 }
 if (!edits.length) return readCodexConfig();
 if (!findCodex()) throw Object.assign(new Error('Codex CLI not found: config.toml is written through it.'), { status: 409 });
 await fs.mkdir(path.dirname(file), { recursive: true });
 if (text) await fs.writeFile(file + '.omp-backup', text);
 try { await codexRpc('config/batchWrite', { edits, filePath: file }, { timeout: 15000 }); }
 catch (e) {
  // An older codex without batchWrite: one key at a time.
  if (e.code !== -32601 && !/unknown variant|method not found/i.test(e.message)) throw Object.assign(new Error(`Codex refused the change: ${e.message}`), { status: 400 });
  for (const ed of edits) await codexRpc('config/value/write', { ...ed, filePath: file }, { timeout: 15000 });
 }
 return readCodexConfig();
}
// Enough TOML for reading the user's own values back (dotted tables, strings, booleans, numbers, inline arrays of strings).
export function parseTomlLoose(text) {
 const root = {};
 let cur = root;
 for (const raw of String(text || '').split(/\r?\n/)) {
  const line = raw.replace(/^\s+/, '');
  if (!line || line.startsWith('#')) continue;
  const t = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
  if (t) {
   cur = root;
   for (const part of t[1].match(/"[^"]*"|'[^']*'|[^.\s]+/g) || []) { const k = part.replace(/^["']|["']$/g, ''); cur = cur[k] && typeof cur[k] === 'object' ? cur[k] : (cur[k] = {}); }
   continue;
  }
  const kv = /^("[^"]*"|'[^']*'|[\w.-]+)\s*=\s*(.+)$/.exec(line);
  if (!kv) continue;
  const keys = kv[1].startsWith('"') || kv[1].startsWith("'") ? [kv[1].slice(1, -1)] : kv[1].split('.');
  let v = kv[2].trim(), val;
  if (/^"/.test(v)) { const m = /^"((?:[^"\\]|\\.)*)"/.exec(v); try { val = JSON.parse(`"${m ? m[1] : ''}"`); } catch { val = m ? m[1] : ''; } }
  else if (/^'/.test(v)) val = (/^'([^']*)'/.exec(v) || [])[1] ?? '';
  else if (/^(true|false)\b/.test(v)) val = v.startsWith('true');
  else if (/^[+-]?\d[\d_]*(\.\d+)?\b/.test(v)) val = Number(v.match(/^[+-]?[\d_.]+/)[0].replace(/_/g, ''));
  else if (/^\[/.test(v)) val = [...v.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map(m => m[1] ?? m[2]);
  else continue;
  let o = cur;
  for (const k of keys.slice(0, -1)) o = o[k] && typeof o[k] === 'object' ? o[k] : (o[k] = {});
  o[keys.at(-1)] = val;
 }
 return root;
}
export const codexInstalledHere = () => existsSync(codexHome());

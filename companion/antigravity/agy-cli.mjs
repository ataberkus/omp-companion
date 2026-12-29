// Antigravity CLI (`agy`) on this machine: where it is, its version, login state, models, MCP servers and quota usage.
// Nothing runs through a shell. The desktop app starts without the shell's PATH (macOS: launchd's bare one), so the
// usual install folders (including ~/.antigravity/bin, ~/.gemini/bin, Program Files, and OMP's managed install) are searched.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { exec } from '../core/util.mjs';

const win = process.platform === 'win32';
const isFile = p => { try { return statSync(p).isFile(); } catch { return false; } };
const isDir = p => { try { return statSync(p).isDirectory(); } catch { return false; } };

export const agyConfigDir = () => path.resolve(process.env.AGY_GEMINI_DIR || path.join(os.homedir(), '.gemini'));
export const agyAppDir = () => path.join(agyConfigDir(), 'antigravity-cli');

// Built-in model roster fallback when `agy models` cannot be reached (e.g. offline or before agy is installed).
export const AGY_DEFAULT_MODELS = [
 { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
 { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
 { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
 { id: 'gemini-4-argon', label: 'Gemini 4 Argon', efforts: ['low', 'medium', 'high'] },
 { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', efforts: ['low', 'medium', 'high'] },
 { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'] },
 { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
 { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)', efforts: [] },
];

// OMP's managed agy binary (~/.omp/antigravity-cli/bin/<version>/agy[.exe]) as a fallback if agy is not on PATH.
function managedAgyDirs(home = os.homedir()) {
 const base = path.join(home, '.omp', 'antigravity-cli', 'bin');
 if (!isDir(base)) return [];
 const dirs = [];
 try {
  const rec = JSON.parse(readFileSync(path.join(base, 'install.json'), 'utf8'));
  if (rec?.version && typeof rec.version === 'string') dirs.push(path.join(base, rec.version));
 } catch {}
 try {
  const entries = readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort().reverse();
  for (const name of entries) dirs.push(path.join(base, name));
 } catch {}
 return dirs;
}

function fallbackDirs(home = os.homedir(), env = process.env) {
 if (win) {
  return [
   path.join(home, '.antigravity', 'bin'),
   path.join(home, '.gemini', 'bin'),
   path.join(home, '.local', 'bin'),
   env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'antigravity', 'bin'),
   env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'bin'),
   env.ProgramFiles && path.join(env.ProgramFiles, 'Antigravity', 'bin'),
   env.APPDATA && path.join(env.APPDATA, 'npm'),
   path.join(home, '.bun', 'bin'),
   ...managedAgyDirs(home),
  ].filter(Boolean);
 }
 return [
  path.join(home, '.antigravity', 'bin'),
  path.join(home, '.gemini', 'bin'),
  path.join(home, '.local', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  path.join(home, '.npm-global', 'bin'),
  path.join(home, '.bun', 'bin'),
  '/usr/bin',
  ...managedAgyDirs(home),
 ];
}

function which(name, dirs) { for (const d of dirs) { const f = path.join(d, name); if (isFile(f)) return f; } return null; }

function resolveShim(cmd, dirs) {
 const dir = path.dirname(cmd);
 try {
  const m = readFileSync(cmd, 'utf8').match(/%~?dp0%?\\([^"\r\n]+?\.(?:js|exe))/i);
  if (m) {
   const target = path.join(dir, m[1]);
   if (isFile(target)) {
    if (/\.exe$/i.test(target)) return { command: target, prefix: [], path: target, kind: 'exe' };
    const node = which('node.exe', [dir]) || which('node.exe', dirs);
    if (node) return { command: node, prefix: [target], path: target, kind: 'node' };
   }
  }
 } catch {}
 return null;
}

let cached;
// The agy to run: { command, prefix, path, kind } or null. AGY_BIN / PI_AGY_PATH points at a specific one.
export function findAgy({ env = process.env, home = os.homedir() } = {}) {
 if (cached !== undefined) return cached;
 const pathDirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
 const dirs = [...new Set([...pathDirs, ...fallbackDirs(home, env)])];
 const pick = f => {
  if (!f || !isFile(f)) return null;
  if (win && /\.(cmd|bat)$/i.test(f)) return resolveShim(f, dirs);
  if (/\.js$/i.test(f)) {
   const node = which(win ? 'node.exe' : 'node', dirs);
   return node ? { command: node, prefix: [f], path: f, kind: 'node' } : null;
  }
  return { command: f, prefix: [], path: f, kind: 'exe' };
 };
 const explicit = env.AGY_BIN || env.PI_AGY_PATH;
 let found = explicit ? pick(path.resolve(explicit)) : null;
 const names = win ? ['agy.exe', 'agy.cmd'] : ['agy'];
 for (const d of dirs) {
  if (found) break;
  for (const n of names) { found = pick(path.join(d, n)); if (found) break; }
 }
 cached = found;
 return cached;
}

export function recheckAgy() {
 cached = undefined;
 versionCache = undefined;
 modelsCache = undefined;
 return findAgy();
}

// Strip foreign agent credentials, API keys, and parent session markers so `agy` runs purely on its own signed-in account.
const FOREIGN_AGY_ENV = /^(GOOGLE_APPLICATION_CREDENTIALS|GEMINI_API_KEY|GOOGLE_API_KEY|VERTEX_API_KEY|ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_CONFIG_DIR$|CLAUDE_PID$|CLAUDE_EFFORT$|OPENAI_API_KEY$|OMP_|PI_)/i;
export function agyEnv(extra = {}) {
 const env = {};
 for (const [k, v] of Object.entries(process.env)) if (!FOREIGN_AGY_ENV.test(k)) env[k] = v;
 return { ...env, NO_COLOR: '1', FORCE_COLOR: '0', AGY_CLI_DISABLE_AUTO_UPDATE: '1', ...extra };
}

const run = (bin, args, opts = {}) => exec(bin.command, [...bin.prefix, ...args], { timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, ...opts, env: agyEnv(opts.env) });

let versionCache;
export async function agyVersion() {
 const bin = findAgy();
 if (!bin) return null;
 if (versionCache?.path === bin.path) return versionCache.version;
 try {
  const { stdout } = await run(bin, ['--version']);
  const version = String(stdout).trim().split(/\s+/)[0] || null;
  versionCache = { path: bin.path, version };
  return version;
 } catch { return null; }
}

function readStoredAccount() {
 const dir = agyConfigDir();
 try {
  const acc = JSON.parse(readFileSync(path.join(dir, 'google_accounts.json'), 'utf8'));
  if (typeof acc?.active === 'string' && acc.active.trim()) return { loggedIn: true, method: 'stored credentials', account: acc.active.trim() };
 } catch {}
 if (existsSync(path.join(dir, 'antigravity-cli', 'antigravity-oauth-token')) || existsSync(path.join(dir, 'oauth_creds.json'))) {
  return { loggedIn: true, method: 'stored credentials', account: '' };
 }
 return null;
}

export async function agyLoginState() {
 const bin = findAgy();
 if (!bin) return { loggedIn: false, error: 'Antigravity CLI not found.' };
 const stored = readStoredAccount();
 if (stored) return stored;
 try {
  const { stdout } = await run(bin, ['usage'], { timeout: 10000 });
  if (/\d+%/.test(String(stdout))) return { loggedIn: true, method: 'oauth', account: '' };
  return { loggedIn: false, error: 'Antigravity CLI is not signed in.' };
 } catch (e) {
  const msg = String(e.stderr || e.stdout || e.message || '').trim().slice(0, 300);
  if (/sign.?in|login|auth|credential|unauthenticated/i.test(msg)) return { loggedIn: false, error: msg };
  return { loggedIn: null, error: msg };
 }
}

let modelsCache;
export async function agyModels() {
 const bin = findAgy();
 if (!bin) return AGY_DEFAULT_MODELS;
 if (modelsCache && Date.now() - modelsCache.at < 5 * 60_000 && modelsCache.path === bin.path) return modelsCache.models;
 try {
  const { stdout } = await run(bin, ['models'], { timeout: 15000 });
  const byId = new Map();
  for (const line of String(stdout).split(/\r?\n/)) {
   const m = /^([\w.:-]+)\t(.+)$/.exec(line.trim());
   if (!m) continue;
   const [, rawId, rawLabel] = m;
   if (/orchestrator/i.test(rawId)) continue;
   const effMatch = /-(low|medium|high|xhigh|max)$/i.exec(rawId);
   const baseId = effMatch ? rawId.slice(0, -effMatch[0].length) : rawId;
   const label = rawLabel.replace(/\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i, '').trim();
   let entry = byId.get(baseId);
   if (!entry) { entry = { id: baseId, label: label || baseId, efforts: [] }; byId.set(baseId, entry); }
   if (effMatch) {
    const eff = effMatch[1].toLowerCase();
    if (!entry.efforts.includes(eff)) entry.efforts.push(eff);
   }
  }
  const models = byId.size ? [...byId.values()] : AGY_DEFAULT_MODELS;
  modelsCache = { path: bin.path, models, at: Date.now() };
  return models;
 } catch {
  return AGY_DEFAULT_MODELS;
 }
}

// `agy mcp list` table: NAME TYPE STATUS COMMAND/URL
export function parseAgyMcpList(out) {
 const servers = [];
 for (const line of String(out || '').split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || /^NAME\s+TYPE\s+STATUS/i.test(trimmed)) continue;
  const m = /^(\S+)\s+(\S+)\s+(enabled|disabled|\S+)\s+(.+)$/i.exec(trimmed);
  if (m) servers.push({ name: m[1], type: m[2], status: m[3], target: m[4].trim(), ok: /^enabled$/i.test(m[3]) });
 }
 return servers;
}

export async function agyMcpList() {
 const bin = findAgy();
 if (!bin) return [];
 try {
  const { stdout } = await run(bin, ['mcp', 'list'], { timeout: 15000 });
  return parseAgyMcpList(stdout);
 } catch { return []; }
}

// Parse `agy usage` output ("Gemini Models\tWeekly Limit Remaining\t95%\t2026-12-13T11:11:21Z") into antigravity-usage.mjs's report shape.
export function parseAgyUsage(stdout) {
 const windows = [];
 for (const line of String(stdout || '').split(/\r?\n/)) {
  const parts = line.split('\t').map(s => s.trim());
  if (parts.length < 3) continue;
  const [group, rawWin, pctStr, resetIso] = parts;
  const m = /(\d+(?:\.\d+)?)%/.exec(pctStr);
  if (!m) continue;
  const remPct = Math.min(100, Math.max(0, Number(m[1])));
  const remFrac = remPct / 100;
  const usedFrac = 1 - remFrac;
  const is5h = /five hour|5h|5 hour/i.test(rawWin);
  const isWeekly = /weekly/i.test(rawWin);
  const label = `${group} (${isWeekly ? 'Weekly' : is5h ? '5 Hour' : rawWin})`;
  const resetsAt = resetIso ? Date.parse(resetIso) : undefined;
  windows.push({
   id: `${group.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${isWeekly ? 'weekly' : is5h ? '5h' : 'window'}`,
   label,
   status: remFrac <= 0 ? 'exhausted' : remFrac <= 0.1 ? 'warning' : 'ok',
   ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
   amount: { unit: 'percent', remainingFraction: remFrac, usedFraction: usedFrac, remaining: remPct, used: 100 - remPct, limit: 100 },
  });
 }
 if (!windows.length) return null;
 const stored = readStoredAccount();
 return {
  provider: 'antigravity-cli',
  label: 'Antigravity CLI',
  accounts: [{ account: stored?.account || 'Antigravity CLI', windows }],
 };
}

export async function agyUsageReport() {
 const bin = findAgy();
 if (!bin) return null;
 try {
  const { stdout } = await run(bin, ['usage'], { timeout: 15000 });
  return parseAgyUsage(stdout);
 } catch { return null; }
}

export async function agyStatus() {
 const bin = findAgy();
 if (!bin) return { found: false, path: '', version: null, login: { loggedIn: false }, reason: 'Antigravity CLI (`agy`) not found. Install it, then press Re-check' };
 const [version, login] = await Promise.all([agyVersion(), agyLoginState()]);
 const reason = login.loggedIn === false ? 'Antigravity CLI is not signed in. Run `agy` once in a terminal to sign in, then press Re-check' : '';
 return { found: true, path: bin.path, kind: bin.kind, version, login, reason };
}

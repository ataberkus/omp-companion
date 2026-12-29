// Claude Code (Anthropic's `claude` CLI) on this machine: where it is, its version and whether it is logged in.
// Nothing runs through a shell. An npm install on Windows is a .cmd shim that spawn cannot run without one, so it is
// resolved to node plus the package's cli.js (or the package's native claude.exe); the desktop app starts without the
// shell's PATH (macOS: launchd's bare one), so the usual install folders are searched too.
import { existsSync, statSync, readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { exec } from '../core/util.mjs';

const win = process.platform === 'win32';
const isFile = p => { try { return statSync(p).isFile(); } catch { return false; } };
// Folders searched after PATH: the native installer (~/.local/bin), the old local install (~/.claude/local), npm's global
// bin, Homebrew and Bun.
function fallbackDirs(home = os.homedir(), env = process.env) {
 if (win) return [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), env.APPDATA && path.join(env.APPDATA, 'npm'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'claude'), path.join(home, '.bun', 'bin')].filter(Boolean);
 return [path.join(home, '.claude', 'local'), path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), '/usr/bin'];
}
// node on PATH, for a .cmd shim whose folder holds no node.exe of its own.
function which(name, dirs) { for (const d of dirs) { const f = path.join(d, name); if (isFile(f)) return f; } return null; }
// An npm shim (claude.cmd) -> the package it starts: its native exe when it ships one, else node + cli.js.
function resolveShim(cmd, dirs) {
 const dir = path.dirname(cmd);
 let pkg = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
 // The shim names its target ("%dp0%\node_modules\...\cli.js"); read it when the usual layout is not there.
 if (!existsSync(pkg)) { try { const m = readFileSync(cmd, 'utf8').match(/%~?dp0%?\\([^"\r\n]+?\.(?:js|exe))/i); if (m) pkg = path.dirname(path.join(dir, m[1])); } catch {} }
 for (const exe of [path.join(pkg, 'bin', 'claude.exe'), path.join(pkg, 'claude.exe')]) if (isFile(exe)) return { command: exe, prefix: [], path: exe, kind: 'exe' };
 const cli = path.join(pkg, 'cli.js');
 if (!isFile(cli)) return null;
 const node = which('node.exe', [dir]) || which('node.exe', dirs);
 return node ? { command: node, prefix: [cli], path: cli, kind: 'node' } : null;
}
let cached;
// The claude to run: { command, prefix, path, kind } or null. CLAUDE_BIN points at a specific one. Cached; recheck() looks again.
export function findClaude({ env = process.env, home = os.homedir() } = {}) {
 if (cached !== undefined) return cached;
 const pathDirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
 const dirs = [...new Set([...pathDirs, ...fallbackDirs(home, env)])];
 const pick = f => { if (!f || !isFile(f)) return null; if (win && /\.(cmd|bat)$/i.test(f)) return resolveShim(f, dirs); if (/\.js$/i.test(f)) { const node = which(win ? 'node.exe' : 'node', dirs); return node ? { command: node, prefix: [f], path: f, kind: 'node' } : null; } return { command: f, prefix: [], path: f, kind: 'exe' }; };
 let found = env.CLAUDE_BIN ? pick(path.resolve(env.CLAUDE_BIN)) : null;
 const names = win ? ['claude.exe', 'claude.cmd'] : ['claude'];
 for (const d of dirs) { if (found) break; for (const n of names) { found = pick(path.join(d, n)); if (found) break; } }
 cached = found;
 return cached;
}
export function recheck() { cached = undefined; versionCache = undefined; return findClaude(); }
// The environment every claude this companion starts gets: the companion's own, without what would take Claude Code off
// the account `claude` is logged in to (~/.claude/.credentials.json). A companion started from a shell, an OMP session
// or another Claude Code session inherits their API keys, auth tokens, base URLs (a proxy that answers "Unsupported
// model"), Bedrock/Vertex/Foundry switches, another config dir, or the parent session's links; none of them reach claude.
const FOREIGN_CLAUDE_ENV = /^(ANTHROPIC_|CLAUDE_CODE_(OAUTH|USE_|SKIP_\w*AUTH|API_KEY|CLIENT_|SESSION_|CHILD_|MESSAGING_|REMOTE|SSE_PORT|EXECPATH|ENTRYPOINT)|CLAUDECODE$|CLAUDE_CONFIG_DIR$|CLAUDE_PID$|CLAUDE_EFFORT$|AWS_BEARER_TOKEN_BEDROCK$)/i;
export function claudeEnv(extra = {}) {
 const env = {};
 for (const [k, v] of Object.entries(process.env)) if (!FOREIGN_CLAUDE_ENV.test(k)) env[k] = v;
 return { ...env, NO_COLOR: '1', FORCE_COLOR: '0', ...extra };
}
const run = (bin, args, opts = {}) => exec(bin.command, [...bin.prefix, ...args], { timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, ...opts, env: claudeEnv(opts.env) });
let versionCache;
// "2.1.332" from `claude --version` ("2.1.332 (Claude Code)"); null when claude is missing or does not answer.
export async function claudeVersion() {
 const bin = findClaude();
 if (!bin) return null;
 if (versionCache?.path === bin.path) return versionCache.version;
 try { const { stdout } = await run(bin, ['--version']); const version = String(stdout).trim().split(/\s+/)[0] || null; versionCache = { path: bin.path, version }; return version; }
 catch { return null; }
}
// Whether Claude Code is logged in (`claude auth status --json`): { loggedIn, method, plan, provider } or { loggedIn: null, error }.
export async function claudeLoginState() {
 const bin = findClaude();
 if (!bin) return { loggedIn: false, error: 'Claude Code CLI not found.' };
 try {
  const { stdout } = await run(bin, ['auth', 'status', '--json']).catch(e => { if (e.stdout) return e; throw e; });
  const j = JSON.parse(String(stdout));
  return { loggedIn: j.loggedIn === true, method: String(j.authMethod || ''), plan: String(j.subscriptionType || j.planTier || ''), provider: String(j.apiProvider || '') };
 } catch (e) {
  // An older claude without `auth status`: stored credentials (claude's own login) still mean it can run.
  if (existsSync(path.join(os.homedir(), '.claude', '.credentials.json'))) return { loggedIn: true, method: 'stored credentials', plan: '', provider: 'firstParty' };
  return { loggedIn: null, error: String(e.stderr || e.message || '').trim().slice(0, 300) };
 }
}
// Everything Settings and New session show, in one call.
export async function claudeStatus() {
 const bin = findClaude();
 if (!bin) return { found: false, path: '', version: null, login: { loggedIn: false }, reason: 'Claude Code CLI not found. Install it, then press Re-check' };
 const [version, login] = await Promise.all([claudeVersion(), claudeLoginState()]);
 const reason = login.loggedIn === false ? 'Claude Code is not logged in. Run `claude` once in a terminal to log in, then press Re-check' : '';
 return { found: true, path: bin.path, kind: bin.kind, version, login, reason };
}

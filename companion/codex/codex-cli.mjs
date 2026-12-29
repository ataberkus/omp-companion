// Codex CLI (OpenAI's `codex`) on this machine: where it is, its version, login state, models, MCP servers, rate limits
// and its own config.toml, plus the JSON-RPC client every Codex session and lookup talks to (`codex app-server`, one
// JSON object per line over stdio). Nothing runs through a shell. The desktop app starts without the shell's PATH
// (macOS: launchd's bare one), so the usual install folders are searched too; an npm install (codex.js, or codex.cmd on
// Windows) runs as node plus the package's codex.js, which finds the native binary and its helpers itself.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { exec } from '../core/util.mjs';

const win = process.platform === 'win32';
const isFile = p => { try { return statSync(p).isFile(); } catch { return false; } };

// Codex's home ($CODEX_HOME, else ~/.codex): config.toml, auth.json, sessions/ (rollouts) and the state database.
export const codexHome = () => path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
export const codexConfigFile = () => path.join(codexHome(), 'config.toml');

// Computer Use (the computer-use plugins' cua_repl / node_repl MCP servers) reaches the desktop through a named pipe the
// Codex desktop app hosts while it runs: \\.\pipe\codex-computer-use-<uuid>, a new name on every launch, which the app
// writes into config.toml and its plugin cache. Codex CLI hands the name to those servers when it starts them; with the
// app closed, or restarted under another name, every call fails ("native pipe is unavailable … os error 2").
// The pipe names configured now (sorted, deduplicated); none outside Windows.
export function codexComputerUsePipes(home = codexHome()) {
 if (!win) return [];
 const files = [path.join(home, 'config.toml')];
 const cache = path.join(home, 'plugins', 'cache');
 const dirs = d => { try { return readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(d, e.name)); } catch { return []; } };
 for (const market of dirs(cache)) for (const plugin of dirs(market)) for (const version of dirs(plugin)) files.push(path.join(version, '.mcp.json'));
 const names = new Set();
 for (const f of files) {
  let text;
  try { text = readFileSync(f, 'utf8'); } catch { continue; }
  for (const m of text.matchAll(/SKY_CUA_NATIVE_PIPE_DIRECTORY[^\n]*?(codex-computer-use-[\w-]+)/g)) names.add(m[1].toLowerCase());
 }
 return [...names].sort();
}
// The Computer Use pipes being served now (names, lowercase): the Codex desktop app's own while it runs and its Computer
// Use is on, whatever config.toml says. null when the pipe namespace could not be listed (that says nothing either way).
export function codexServedPipes() {
 if (!win) return [];
 for (let attempt = 0; attempt < 2; attempt++) {
  try { return readdirSync('\\\\.\\pipe\\').filter(n => /^codex-computer-use-[\w-]+$/i.test(n)).map(n => n.toLowerCase()); } catch {}
 }
 return null;
}
// Whether that pipe is being served now (served: a codexServedPipes() list, so one listing answers several names).
export function codexPipeAlive(name, served = codexServedPipes()) {
 return !!served?.includes(String(name).toLowerCase());
}
// Whether the Codex desktop app is open: its main process is Codex.exe (packaged or installed), while Codex CLI is
// codex.exe in lower case, so the image name's case tells them apart. null when the process list could not be read.
export function codexDesktopAppRunning() {
 if (!win) return null;
 try {
  const out = execFileSync('tasklist', ['/fo', 'csv', '/nh', '/fi', 'imagename eq Codex.exe'], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  return /^"Codex\.exe",/m.test(out);
 } catch { return null; }
}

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
  ...desktopAppDirs(env),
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
// The Codex desktop app (Windows) keeps its own, usually newer, codex.exe in %LOCALAPPDATA%\OpenAI\Codex\bin\<build>\.
function desktopAppDirs(env) {
 if (!env.LOCALAPPDATA) return [];
 const root = path.join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
 try { return readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(root, d.name)); } catch { return []; }
}
const parseVersion = out => (String(out).match(/(\d+\.\d+\.\d+(?:[-.][\w.]+)?)/) || [])[1] || null;
// `codex --version` of one candidate, synchronously (findCodex is sync and cached); null when it does not answer.
function candidateVersion(bin) {
 try { return parseVersion(execFileSync(bin.command, [...bin.prefix, '--version'], { timeout: 10000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: codexEnv() })); } catch { return null; }
}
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
// The codex to run: { command, prefix, path, kind, version? } or null. CODEX_BIN / PI_CODEX_PATH points at a specific one.
// Every codex shares one config.toml (and whatever files it names, such as a model_catalog_json written for the Codex
// desktop app), and an older codex refuses keys and values newer ones added ("unknown variant `audio`"), failing every
// thread. So with several installed (an old npm global beside the desktop app's own), the newest one runs; on a tie,
// or when versions cannot be read, the first found (PATH order). Cached; recheckCodex() looks again.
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
 if (explicit) { const found = pick(path.resolve(explicit)); if (found) return (cached = found); }
 const names = win ? ['codex.exe', 'codex.cmd'] : ['codex'];
 const found = [], seen = new Set();
 for (const d of dirs) for (const n of names) {
  const c = pick(path.join(d, n));
  if (!c) continue;
  let key = c.path;
  try { key = realpathSync(c.path); } catch {}
  key = win ? key.toLowerCase() : key;
  if (!seen.has(key)) { seen.add(key); found.push(c); }
 }
 if (found.length < 2) return (cached = found[0] || null);
 let best = null;
 for (const c of found) {
  c.version = candidateVersion(c);
  if (c.version && (!best?.version || versionBelow(best.version, c.version.replace(/[-+].*$/, '')))) best = c;
 }
 return (cached = best || found[0]);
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
// One-off commands read the same config as the app-server: the catalog check settles first (not for `--version`).
const run = async (bin, args, { config = true, ...opts } = {}) => {
 if (config) await ensureCodexConfig();
 return exec(bin.command, [...bin.prefix, ...(config ? codexConfigArgs() : []), ...args], { timeout: 20000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, ...opts, env: codexEnv(opts.env) });
};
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
 if (bin.version) return bin.version;
 if (versionCache?.path === bin.path) return versionCache.version;
 try {
  const { stdout } = await run(bin, ['--version'], { config: false });
  const version = (String(stdout).match(/(\d+\.\d+\.\d+(?:[-.][\w.]+)?)/) || [])[1] || String(stdout).trim().split(/\s+/).pop() || null;
  versionCache = { path: bin.path, version };
  return version;
 } catch { return null; }
}

// ── a model_catalog_json this codex cannot parse ────────────────────────────────────────────────────────────────────
// config.toml's model_catalog_json is often written by other tools (a local router merging providers' model lists) for
// a newer codex: one value an older codex does not know (an `audio` input modality) fails its whole config, and with it
// every thread. CodexServer checks the catalog once per codex and catalog version; when this codex refuses entries, it
// and every later codex the companion starts read a copy without them (`-c model_catalog_json=<copy>`), and the user
// is told once. The user's config.toml and catalog are never written.
let catalogFix = null; // { key, args, note, noted }
const catalogCopies = new Map(); // copy path -> the user's catalog it was made from
function userCatalog() {
 try {
  const v = parseTomlLoose(readFileSync(codexConfigFile(), 'utf8')).model_catalog_json;
  if (typeof v !== 'string' || !v.trim()) return null;
  const file = path.resolve(codexHome(), v);
  return { file, mtime: statSync(file).mtimeMs };
 } catch { return null; }
}
function catalogKey(bin) { const c = bin && userCatalog(); return c ? `${bin.path}|${c.file}|${c.mtime}` : null; }
// The overrides every codex the companion starts gets (app-server, one-off commands): [] unless a copy is in use.
export function codexConfigArgs() { const key = catalogKey(findCodex()); return key && catalogFix?.key === key ? catalogFix.args : []; }
// What the workaround changed, for Settings; '' when none is in use.
export function codexConfigNote() { return codexConfigArgs().length ? catalogFix.note : ''; }
// The same note, once per catalog version, for a session's notice.
export function takeCodexConfigNote() { if (!codexConfigArgs().length || catalogFix.noted) return ''; catalogFix.noted = true; return catalogFix.note; }
// Settles the catalog check before a one-off command (cli-tools, `codex mcp …`) that cannot retry itself.
export async function ensureCodexConfig() {
 const key = catalogKey(findCodex());
 if (!key || catalogFix?.key === key) return;
 await codexRpc('config/read', { includeLayers: false }, { timeout: 30000 }).catch(() => {});
}
// "failed to parse model_catalog_json path `F` as JSON: unknown variant `audio`, expected `text` or `image` at line L
// column C": the entry's key is the nearest one before L:C; every value under that key that is not one of the expected
// ones goes (from arrays), or the model holding it does (a single value). null when nothing could be removed.
function sanitizeCatalog(message, original, version) {
 const m = /failed to parse model_catalog_json path `([^`]+)` as JSON: unknown variant `([^`]*)`, expected (.+?) at line (\d+) column (\d+)/i.exec(String(message || '').replace(/\s+/g, ' '));
 if (!m) return null;
 const [, file, variant, expectedText, line, column] = m;
 const ok = new Set([...expectedText.matchAll(/`([^`]*)`/g)].map(x => x[1]));
 if (!ok.size) return null;
 let text, json;
 try { text = readFileSync(file, 'utf8'); json = JSON.parse(text); } catch { return null; }
 const lines = text.split('\n');
 const offset = lines.slice(0, Number(line) - 1).reduce((n, l) => n + l.length + 1, 0) + Number(column) - 1;
 const key = [...text.slice(0, offset).matchAll(/"((?:[^"\\]|\\.)+)"\s*:/g)].at(-1)?.[1];
 if (!key) return null;
 const removed = new Set();
 let dropped = 0;
 const prune = node => {
  if (Array.isArray(node)) { for (let i = node.length - 1; i >= 0; i--) if (prune(node[i])) { node.splice(i, 1); dropped++; } return false; }
  if (!node || typeof node !== 'object') return false;
  for (const [k, v] of Object.entries(node)) {
   if (k === key && Array.isArray(v)) node[k] = v.filter(x => { const keep = typeof x !== 'string' || ok.has(x); if (!keep) removed.add(x); return keep; });
   else if (k === key && typeof v === 'string' && !ok.has(v)) { removed.add(v); return true; }
   else if (v && typeof v === 'object' && prune(v)) return true;
  }
  return false;
 };
 prune(json);
 if (!removed.size) return null;
 const from = catalogCopies.get(path.resolve(file)) || original || file;
 const dir = path.join(os.tmpdir(), 'omp-control-room-codex');
 const out = JSON.stringify(json, null, 2);
 const copy = path.join(dir, `catalog-${digest(out)}.json`);
 try { mkdirSync(dir, { recursive: true }); writeFileSync(copy, out); } catch { return null; }
 catalogCopies.set(path.resolve(copy), from);
 return { copy, file: from, key, values: [...removed], dropped, variant };
}
function catalogNote(fixes, version) {
 if (!fixes.length) return '';
 const parts = fixes.map(f => `${f.values.map(v => `\`${v}\``).join(', ')} in ${f.key}${f.dropped ? ` (${f.dropped} model${f.dropped === 1 ? '' : 's'} left out)` : ''}`);
 return `Codex CLI${version ? ` ${version}` : ''} cannot read ${parts.join('; ')} from ${fixes[0].file} (model_catalog_json in ${codexConfigFile()}), so the companion runs it with a copy without those entries; your file is unchanged. Update Codex CLI to use them.`;
}

// Codex's own config loader failing a request ("failed to load configuration: failed to parse model_catalog_json path
// `…` as JSON: unknown variant `audio`, …"). Codex starts on defaults (configWarning) when the user's config.toml, or a
// file it names, does not load, but every thread/start and thread/resume loads it again and fails. The text names the
// file and the reason, and the codex that refused it; null when the message is not a config failure.
export function codexConfigError(message, version) {
 let msg = String(message || '').replace(/\s+/g, ' ').trim();
 // A copy the companion made reads as the user's own file it came from (its line numbers are the copy's: dropped).
 for (const [copy, from] of catalogCopies) if (msg.includes(copy)) msg = msg.split(copy).join(from).replace(/ at line \d+ column \d+/i, '');
 if (!/failed to (?:load configuration|resolve feature override precedence)|failed to parse \w+ path `/i.test(msg)) return null;
 const who = `Codex CLI${version ? ` ${version}` : ''}`;
 const clip = t => t.length > 300 ? t.slice(0, 299) + '…' : t;
 // An unknown key or value is usually written for a newer codex; anything else (bad TOML or JSON) is the file itself.
 const fix = /unknown (?:variant|field)/i.test(msg) ? 'Update Codex CLI or fix that file.' : 'Fix that file.';
 const named = /failed to parse (\w+) path `([^`]+)`(?: as \w+)?:\s*(.+)$/i.exec(msg);
 if (named) return `${who} cannot read ${named[2]} (${named[1]} in ${codexConfigFile()}): ${clip(named[3].replace(/\.$/, ''))}. ${fix}`;
 const why = msg.replace(/^(?:Codex CLI:\s*)?(?:failed to (?:load configuration|resolve feature override precedence):\s*)+/i, '');
 return `${who} cannot load its configuration (${codexConfigFile()}): ${clip(why.replace(/\.$/, '') || 'invalid configuration')}. ${fix}`;
}

// Startup diagnostics: problems in the user's own Codex setup that Codex starts past (an agent role whose file is
// missing, an MCP server that did not start, a config entry it ignored). One record per cause, keyed by what it names
// (the role, the server) rather than by its text, so causes group and dedupe whatever language the OS error is in.
// null for a notification that is not one.
const clip = (t, n) => t.length > n ? t.slice(0, n - 1) + '…' : t;
// The OS error a path failed with, as a short reason; Codex prints the localized text before "(os error N)".
function osReason(text) {
 const t = String(text || '').trim(), code = /\(os error (\d+)\)/i.exec(t)?.[1];
 if (code === '2') return 'file not found';
 if (code === '3') return 'folder not found';
 if (code === '5' || code === '13') return 'access denied';
 return clip(t.replace(/\.$/, ''), 120);
}
// Why an MCP server did not start, in a few words instead of Codex's chained error.
export function codexMcpReason(error) {
 const t = String(error || '').replace(/\s+/g, ' ').trim();
 if (!t) return '';
 if (/connection closed|broken pipe|unexpected eof|initialize response/i.test(t)) return 'it exited or closed the connection while starting';
 if (/timed? ?out|deadline/i.test(t)) return 'it did not answer in time';
 if (/\(os error 2\)|not found|no such file|cannot find|ENOENT/i.test(t)) return 'its command was not found';
 if (/\(os error (?:5|13)\)|permission denied|access (?:is )?denied/i.test(t)) return 'its command could not be run (access denied)';
 if (/\b401\b|unauthori[sz]ed|authenticat/i.test(t)) return 'it needs signing in (codex mcp login)';
 const parts = [...new Set(t.split(/:\s+/).map(x => x.trim()).filter(x => x && !/^MCP (?:client for|startup failed)/i.test(x)))];
 return clip(parts.at(-1) || t, 120);
}
export function codexDiagnostic(method, p, version) {
 const s = v => typeof v === 'string' ? v : '';
 if (method === 'mcpServer/startupStatus/updated') {
  const name = s(p?.name);
  return s(p?.status) === 'failed' && name ? { key: 'mcp:' + name, kind: 'mcp', name, reason: codexMcpReason(p?.error) } : null;
 }
 const summary = s(p?.summary || p?.message), details = s(p?.details);
 const full = [summary, details].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
 if (!full) return null;
 const role = /agents\.([\w.-]+?)\.config_file\b.*?\bat\s+((?:[A-Za-z]:)?[^:]+?)(?::\s*(.*))?$/i.exec(full);
 if (role) return { key: 'role:' + role[1], kind: 'role', name: role[1], file: role[2].trim(), reason: osReason(role[3]) };
 const bad = /agent role definition:?\s*agents\.([\w-]+)\.?(.*)$/i.exec(full);
 if (bad) return { key: 'role-bad:' + bad[1], kind: 'role-bad', name: bad[1], reason: osReason(bad[2]) };
 if (method !== 'configWarning' && method !== 'deprecationNotice') return null;
 const named = method === 'configWarning' ? codexConfigError(details, version) : null;
 const text = named ? `Codex is running on its default settings: ${named}` : clip(`${summary || details}${details && summary ? ` ${details}` : ''}`, 500);
 return { key: 'config:' + text, kind: 'config', text };
}
const nameList = (names, max = 5) => names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
// The diagnostics grouped for reading: every missing role file in one group, each MCP server and config entry its own.
export function codexDiagGroups(items) {
 const groups = [], of = k => items.filter(i => i.kind === k);
 const roles = of('role'), bad = of('role-bad');
 if (roles.length) {
  const dirs = [...new Set(roles.map(r => path.dirname(r.file)))];
  const reasons = [...new Set(roles.map(r => r.reason).filter(Boolean))];
  groups.push({ kind: 'roles', title: roles.length === 1 ? '1 agent role in config.toml points to a missing file' : `${roles.length} agent roles in config.toml point to missing files`, names: roles.map(r => r.name), path: dirs.length === 1 ? dirs[0] : '', detail: `${dirs.length === 1 ? `Expected in ${dirs[0]}` : `Expected in ${dirs.join(', ')}`}${reasons.length === 1 ? ` (${reasons[0]})` : ''}. Add the files, or remove the [agents.…] entries from config.toml.` });
 }
 if (bad.length) groups.push({ kind: 'roles', title: bad.length === 1 ? '1 agent role in config.toml is malformed' : `${bad.length} agent roles in config.toml are malformed`, names: bad.map(r => r.name), detail: bad[0].reason ? `First: ${bad[0].reason}` : '' });
 for (const m of of('mcp')) groups.push({ kind: 'mcp', title: `MCP server ${m.name} did not start`, name: m.name, detail: m.reason });
 for (const c of of('config')) groups.push({ kind: 'config', title: c.text });
 return groups;
}
// One compact line for a toast or a phone banner: a long list of roles or servers stays one sentence.
export function codexDiagSummary(groups) {
 const mcp = groups.filter(g => g.kind === 'mcp');
 const parts = groups.filter(g => g.kind !== 'mcp').map(g => g.names?.length ? `${g.title} (${nameList(g.names)})` : g.title);
 if (mcp.length === 1) parts.push(`${mcp[0].title}${mcp[0].detail ? ` (${mcp[0].detail})` : ''}`);
 else if (mcp.length) parts.push(`${mcp.length} MCP servers did not start (${nameList(mcp.map(g => g.name))})`);
 return parts.length ? `Codex config: ${parts.join('; ')}. Codex runs without them. Fix in ${codexConfigFile()}.` : '';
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
 // A config this codex cannot load (even with the catalog workaround) fails every thread: a config problem, named as one.
 const configError = outdated ? '' : await codexRpc('config/read', { includeLayers: false }, { timeout: 15000 }).then(() => '', e => codexConfigError(e.message, version) || '');
 const reason = outdated ? `Codex CLI ${version} is too old for the companion (needs ${CODEX_MIN_VERSION} or newer). Update it (codex update), then press Re-check`
  : configError ? `${configError.replace(/\.$/, '')}, then press Re-check`
  : login.loggedIn === false ? 'Codex CLI is not signed in. Run `codex login` in a terminal, then press Re-check' : '';
 return { found: true, path: bin.path, kind: bin.kind, version, outdated, minVersion: CODEX_MIN_VERSION, login, home: codexHome(), reason, configError, configNote: codexConfigNote() };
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
 async start() { return this._start(0, null, []); }
 async _start(attempt, tryArgs, notes) {
  const bin = findCodex();
  if (!bin) throw Object.assign(new Error('Codex CLI not found. Install it (npm install -g @openai/codex), then press Re-check.'), { code: 'codex-missing' });
  const o = this.opts;
  const child = spawn(bin.command, [...bin.prefix, ...(tryArgs || codexConfigArgs()), 'app-server'], { cwd: o.cwd || os.homedir(), env: codexEnv(o.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !win });
  this.child = child;
  this.pid = child.pid;
  this.alive = true;
  this.stderr = '';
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
  // A process replaced while the catalog check retries ends quietly: its owner only hears of the one that stays.
  let replaced = false;
  // Notifications before the catalog check settles (a configWarning about the very catalog being worked around) wait,
  // and are dropped when this process is replaced.
  this._held = [];
  const exited = new Promise(res => {
   child.on('error', e => { this.spawnError = e; });
   child.on('exit', (code, signal) => {
    if (this.child !== child) { res(); return; }
    this.alive = false;
    const err = Object.assign(new Error(this.exitMessage(code, signal)), { code: 'codex-exit' });
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
    res();
    if (!replaced) o.onExit?.(code, signal, this.stderr);
   });
  });
  this.exited = exited;
  try {
   this.init = await this.request('initialize', { clientInfo: { name: o.client, title: o.title, version: o.version }, capabilities: { experimentalApi: true, requestAttestation: false } }, { timeout: 30000 });
  } catch (e) {
   this._held = null;
   this.kill();
   if (this.spawnError) throw Object.assign(new Error(`Could not start Codex CLI: ${this.spawnError.message}`), { code: 'codex-missing' });
   throw e;
  }
  this.notify('initialized');
  // The running codex's version, for messages that judge it (codexError's "too old").
  if (!bin.version) bin.version = (String(this.init?.userAgent || '').match(/\d+\.\d+\.\d+/) || [])[0] || undefined;
  // The user's model_catalog_json, checked once per codex and catalog version: when this codex cannot parse it, the
  // process is replaced by one reading a copy without the entries it refused (the user's file stays as it is).
  const key = catalogKey(bin);
  if (key && catalogFix?.key !== key) {
   const err = await this.request('config/read', { includeLayers: false }, { timeout: 15000 }).then(() => null, e => e);
   const version = (String(this.init?.userAgent || '').match(/\d+\.\d+\.\d+/) || [])[0] || bin.version || '';
   const fix = err && attempt < 4 ? sanitizeCatalog(err.message, notes[0]?.file, version) : null;
   if (fix) {
    replaced = true;
    this._held = null;
    try { this.child.stdin.end(); } catch {}
    this.kill();
    await exited;
    return this._start(attempt + 1, ['-c', `model_catalog_json=${JSON.stringify(fix.copy)}`], [...notes, fix]);
   }
   if (catalogKey(bin) === key) catalogFix = { key, args: tryArgs || [], note: catalogNote(notes, version), noted: false };
  }
  const held = this._held || [];
  this._held = null;
  for (const [m, p] of held) { try { this.opts.onNotify?.(m, p); } catch (e) { console.error('[codex] notification', m, e); } }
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
  if (m.method) {
   if (this._held) { this._held.push([m.method, m.params || {}]); return; }
   try { this.opts.onNotify?.(m.method, m.params || {}); } catch (e) { console.error('[codex] notification', m.method, e); }
  }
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
  catch (e) { invalid = codexConfigError(e.message, findCodex()?.version) || `Codex could not read its configuration: ${String(e.message || e).slice(0, 400)}`; }
 }
 const user = parseTomlLoose(text);
 const values = Object.fromEntries(Object.keys(CODEX_CONFIG_KEYS).map(k => [k, getPath(user, k)]).filter(([, v]) => v !== undefined));
 const effective = config ? Object.fromEntries(Object.keys(CODEX_CONFIG_KEYS).map(k => [k, getPath(config, k)]).filter(([, v]) => v !== undefined && v !== null)) : {};
 const mcp = config?.mcp_servers && typeof config.mcp_servers === 'object' ? Object.keys(config.mcp_servers) : Object.keys(user.mcp_servers || {});
 return { file, exists, text, base: digest(text), values, effective, mcpServers: mcp, invalid, note: codexConfigNote(), keys: Object.keys(CODEX_CONFIG_KEYS) };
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

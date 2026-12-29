// OMP's SDK for in-process sessions. The companion ships one (@oh-my-pi/pi-coding-agent in its node_modules), but
// `omp update` only replaces the OMP CLI. So each update also installs the SDK release matching the updated CLI under
// <data dir>/omp-sdk/<version>, and sessions load the newest copy there when it is newer than the shipped one and fits
// this companion (unfitParts): a copy that does not is never imported, and one that failed to load is set aside for good.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync, readdirSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { PACKAGE, bundledSrc, RUNTIME_FILES, RUNTIME_PACKAGES, HOST_FILES, HOST_PACKAGES, unfitParts } from './omp-compat.mjs';
export { RUNTIME_FILES, RUNTIME_PACKAGES, HOST_FILES, HOST_PACKAGES, unfitParts };
import { promisify } from 'node:util';

const exec = promisify(execFile);
const VERSION = /^\d+\.\d+\.\d+$/;

export function compareVersions(a, b) {
 const x = a.split('.').map(Number), y = b.split('.').map(Number);
 for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
 return 0;
}

/** Whether the CLI is newer than the SDK sessions run, and that release has not already failed to load here: an SDK to
 *  install (and a restart to run sessions on it). A version that is not plain semver never counts as newer. */
export function sdkDrift(cliVersion, sdkVersion, skippedVersion) {
 const semver = v => VERSION.test(String(v ?? ''));
 return semver(cliVersion) && semver(sdkVersion) && skippedVersion !== cliVersion && compareVersions(cliVersion, sdkVersion) > 0;
}

export const versionAt = src => { try { return JSON.parse(readFileSync(path.join(src, '..', 'package.json'), 'utf8')).version; } catch { return undefined; } };
const store = dataDir => path.join(dataDir, 'omp-sdk');
const srcIn = dir => path.join(dir, 'node_modules', ...PACKAGE.split('/'), 'src');

// A version whose copy does not fit this companion, or failed to load in it, leaves <version>.unfit in the store: newer
// copies skip it, and syncOmpSdk installs it again only once the companion changed. The companion is its app version and
// what it imports (the manifests above), so a companion that adapts to a reorganised OMP retries the versions its
// predecessor set aside even without a version bump.
const companionId = (() => {
 let id;
 return () => id ??= (() => {
  let version = '?';
  try { version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '?'; } catch {}
  const imports = createHash('sha256').update(JSON.stringify([RUNTIME_FILES, RUNTIME_PACKAGES, HOST_FILES, HOST_PACKAGES])).digest('hex').slice(0, 12);
  return `${version}+${imports}`;
 })();
})();
const unfitFile = (dataDir, version) => path.join(store(dataDir), `${version}.unfit`);
function unfitReason(dataDir, version) {
 try { const note = JSON.parse(readFileSync(unfitFile(dataDir, version), 'utf8')); return note?.companion === companionId() ? String(note.reason || 'unknown') : null; }
 catch { return null; }
}

// Keep the lease for the process lifetime. OMP imports some modules only when a tool is first used.
// A host can be running a previous build after the companion that started it is gone.
export function pinSdk(dataDir,src){
 if(!dataDir||!src)return;
 const version=path.relative(store(dataDir),src).split(path.sep)[0];
 if(VERSION.test(version))writeFileSync(path.join(store(dataDir),version,'.user-'+process.pid),'',{mode:0o600});
}
function alive(pid){try{process.kill(Number(pid),0);return true;}catch(e){return e.code!=='ESRCH';}}
function inUse(dir){
 try{return readdirSync(dir).some(n=>/^\.user-\d+$/.test(n)&&alive(n.slice(6)));}
 catch(e){return e.code!=='ENOENT';}
}

/** Sets an SDK version aside: records why in <version>.unfit and removes its copy (no session in this process loaded it).
 *  `src` is the copy's src/ folder; anything outside the store (the bundled SDK, a checkout) is left alone. */
export async function setAside(dataDir, src, reason) {
 const rel = path.relative(store(dataDir), src).split(/[\\/]/);
 if (!dataDir || rel.length < 2 || !VERSION.test(rel[0])) return;
 const version = rel[0];
 console.error(`OMP SDK ${version} does not fit this companion (${reason}); it is set aside and sessions use the next SDK.`);
 try {
  await fs.writeFile(unfitFile(dataDir, version), JSON.stringify({ at: Date.now(), companion: companionId(), reason: String(reason).slice(0, 500) }));
  if (!inUse(path.join(store(dataDir), version))) await fs.rm(path.join(store(dataDir), version), { recursive: true, force: true });
 } catch (e) { console.error(`Could not set OMP SDK ${version} aside: ${e.message}`); }
}

/** Installed SDK copies newer than the bundled SDK that fit this companion, newest first: their src/ folders. */
function newerCopies(dataDir) {
 const bundled = versionAt(bundledSrc());
 let names;
 try { names = readdirSync(store(dataDir)); } catch { return []; }
 return names.filter(n => VERSION.test(n) && (!bundled || compareVersions(n, bundled) > 0) && !unfitReason(dataDir, n))
  .sort((a, b) => compareVersions(b, a)).map(n => srcIn(path.join(store(dataDir), n)))
  .filter(src => !unfitParts(src).length);
}

/** Folders of OMP's TypeScript sources to load sessions from, preferred first: the checkout whose cli.ts OMP_BIN names,
 *  else the newest installed SDK copy (when newer than the bundled one), then the bundled SDK. */
export function ompSources(entry, dataDir) {
 if (/\.ts$/i.test(entry || '')) return [path.dirname(path.resolve(entry))];
 return [...(dataDir ? newerCopies(dataDir).slice(0, 1) : []), bundledSrc()];
}

/** Environment for running the OMP CLI (a copy of `base`): an absolute executable path also puts its folder on PATH. */
export function cliEnv(entry, base = process.env) {
 const env = { ...base };
 if (path.isAbsolute(entry) && !/\.ts$/i.test(entry)) {
  const key = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  env[key] = path.dirname(entry) + path.delimiter + (env[key] || '');
 }
 return env;
}

const errorTail = e => String(e?.stderr || e?.message || e).trim().split('\n').slice(-3).join(' ').slice(0, 500);

/** Reads the OMP CLI's semver (`omp/X.Y.Z`) without throwing: { version, raw?, error? }. */
export async function readCliVersion(entry, { env = process.env, timeout = 15000 } = {}) {
 let stdout;
 try { stdout = (await exec(entry, ['--version'], { env: cliEnv(entry, env), timeout, windowsHide: true })).stdout; }
 catch (e) { return { version: null, error: e }; }
 // `omp --version` prints `omp/18.22.0`; anything else (a prerelease, another program) is not an SDK release to install.
 const version = /^omp\/(\d+\.\d+\.\d+)\s*$/m.exec(String(stdout))?.[1] ?? null;
 return { version, raw: String(stdout) };
}

let syncing;
/**
 * Installs the OMP SDK release matching the OMP CLI's version (`entry --version`) when it is newer than the copy sessions
 * load now. `prune()` returning true (startup, before any session loads OMP) also deletes older copies and leftovers of
 * interrupted installs. Never throws: { status: 'installed'|'current'|'skipped'|'error', version?, output? }.
 */
export function syncOmpSdk(options) {
 return syncing ??= sync(options).finally(() => { syncing = undefined; });
}

async function sync({ entry, dataDir, prune = () => false, timeout = 20 * 60 * 1000, env = process.env }) {
 const root = store(dataDir);
 try {
  const cli = await readCliVersion(entry, { env, timeout: 30000 });
  if (cli.error) return { status: 'skipped', output: `OMP SDK not updated: could not read the OMP CLI version (${errorTail(cli.error)}).` };
  const version = cli.version;
  if (!version) return { status: 'skipped', output: `OMP SDK not updated: unrecognized OMP CLI version "${cli.raw.trim().slice(0, 100)}".` };
  const copy = newerCopies(dataDir)[0], active = versionAt(copy ?? bundledSrc());
  if (active && compareVersions(version, active) <= 0) {
   if (prune()) await pruneStore(dataDir, copy ? active : undefined);
   return { status: 'current', version: active, output: `Sessions run OMP SDK ${active}.` };
  }
  const unfit = unfitReason(dataDir, version);
  if (unfit) return { status: 'skipped', version, output: `OMP SDK ${version} does not fit this companion (${unfit}); sessions keep OMP ${active}. Update the companion.` };
  // A copy of this version that is there but not used (files gone, a dependency missing) is installed again: a repair.
  // Should the fresh install not fit either, the version is set aside (setAside) and not installed again.
  const dir = path.join(root, version), tmp = `${dir}.partial-${process.pid}`;
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.mkdir(tmp, { recursive: true });
  await fs.writeFile(path.join(tmp, 'package.json'), JSON.stringify({ name: 'omp-companion-sdk', private: true, dependencies: { [PACKAGE]: version } }, null, 1));
  try { await exec(process.versions.bun ? process.execPath : 'bun', ['install', '--production', '--no-progress'], { cwd: tmp, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }); }
  catch (e) { await fs.rm(tmp, { recursive: true, force: true }).catch(() => {}); return { status: 'error', output: `Installing OMP SDK ${version} failed; sessions keep OMP ${active}. ${errorTail(e)}` }; }
  const src = srcIn(tmp), missing = versionAt(src) === version ? unfitParts(src) : ['package.json'];
  if (missing.length) {
   await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
   await setAside(dataDir, srcIn(dir), `missing ${missing.join(', ')}`);
   return { status: 'error', version, output: `OMP SDK ${version} does not fit this companion (missing ${missing.join(', ')}); sessions keep OMP ${active}. Update the companion.` };
  }
  if (inUse(dir)) {
   await fs.rm(tmp, { recursive: true, force: true });
   return { status: 'skipped', output: 'This OMP SDK is in use. Repair it after those sessions finish.' };
  }
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rename(tmp, dir);
  if (prune()) await pruneStore(dataDir, version);
  return { status: 'installed', version, output: `Installed OMP SDK ${version} for sessions.` };
 } catch (e) { return { status: 'error', output: `OMP SDK update failed: ${errorTail(e)}` }; }
}

/** Deletes every entry of the SDK store except `keep` (a version folder) and the notes of versions this companion set
 *  aside (an earlier companion's notes no longer apply). */
export async function pruneStore(dataDir, keep) {
 const root = store(dataDir);
 let names;
 try { names = await fs.readdir(root); } catch { return; }
 const kept = n => n === keep || (n.endsWith('.unfit') && unfitReason(dataDir, n.slice(0, -'.unfit'.length)));
 await Promise.all(names.filter(n => {
  if (kept(n)) return false;
  const partial = /^\d+\.\d+\.\d+\.partial-(\d+)$/.exec(n);
  if (partial) return !alive(partial[1]);
  return VERSION.test(n) && !inUse(path.join(root, n));
 }).map(n => fs.rm(path.join(root, n), { recursive: true, force: true }).catch(() => {})));
}

// Bun loads a module graph on its JavaScript thread, file after file: importing OMP's SDK (~8000 files) held the event
// loop for its whole length. Warm, that is under a second; right after the PC starts, with a cold disk and antivirus
// scanning each file as it opens, it took 16 s here and more than 30 s on slower PCs, and nothing else ran meanwhile.
// preheat() reads those files first with asynchronous reads (other threads; the antivirus scan happens there too), so the
// import that follows finds them cached and scanned. Once per folder per process; never throws.
const PREHEAT_EXT = /\.(?:[cm]?js|tsx?|json|node|wasm)$/i, PREHEAT_SKIP = new Set(['.bin', '.cache']);
const preheats = new Map();
export function preheat(src) {
 // The node_modules folder holding the SDK and its dependencies; a checkout (OMP_BIN=…/cli.ts) has its package folder.
 const parts = path.resolve(src).split(/[\\/]/), at = parts.lastIndexOf('node_modules');
 const root = at > 0 ? parts.slice(0, at + 1).join(path.sep) : path.dirname(path.resolve(src));
 let run = preheats.get(root);
 if (!run) { run = readTree(root).catch(e => console.error(`Reading OMP's files ahead failed (${e.message}); loading it directly.`)); preheats.set(root, run); }
 return run;
}
async function readTree(root) {
 const started = Date.now(), files = [], dirs = [root];
 while (dirs.length) {
  const dir = dirs.pop();
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
   if (e.isDirectory()) { if (!PREHEAT_SKIP.has(e.name)) dirs.push(path.join(dir, e.name)); }
   else if (e.isFile() && PREHEAT_EXT.test(e.name) && !e.name.endsWith('.d.ts')) files.push(path.join(dir, e.name));
  }
 }
 let bytes = 0, next = 0;
 const worker = async () => {
  const buf = Buffer.allocUnsafe(1 << 20);
  while (next < files.length) {
   const fh = await fs.open(files[next++], 'r').catch(() => null);
   if (!fh) continue;
   try { for (let n; (n = (await fh.read(buf, 0, buf.length, null)).bytesRead) > 0;) bytes += n; } catch {} finally { await fh.close().catch(() => {}); }
  }
 };
 await Promise.all(Array.from({ length: 16 }, worker));
 const ms = Date.now() - started;
 console.error(`OMP: read ${files.length} files (${Math.round(bytes / 1048576)} MB) under ${root} in ${ms} ms before loading it${ms > 5000 ? ' (a cold disk or an antivirus scan)' : ''}.`);
}

// A desktop session may outlive the app bundle. In particular, a running bun.exe or
// native addon keeps the Windows installer from replacing the original. Copy the
// signed distribution once per release. A hard link would keep the same file open.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { hostDir } from './host-protocol.mjs';

const versionDir = /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?$/;
const binary = process.platform === 'win32' ? 'bun.exe' : 'bun';
const samePath = file => process.platform === 'win32' ? path.toNamespacedPath(file).toLowerCase() : file;
const files = dir => ({ bun: path.join(dir, binary), script: path.join(dir, 'companion', 'session-host-main.mjs') });

async function records(dataDir) {
 const dir = hostDir(dataDir);
 let names;
 try { names = await fs.readdir(dir); }
 catch (e) { if (e.code === 'ENOENT') return []; throw e; }
 const result = [];
 for (const name of names.filter(n => n.endsWith('.json') && n !== 'handoff.json')) {
  try {
   const { runtime } = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
   result.push(runtime);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
 }
 return result;
}

export function sessionRuntime({ dataDir, version, launch, resources = path.resolve(import.meta.dirname, '..'), bun = process.execPath }) {
 const root = path.resolve(dataDir, 'session-runtimes'), name = 'v' + version;
 const folder = path.join(root, name);
 let preparing, starting = 0, fallback = false;

 async function prepare() {
  if (!versionDir.test(name)) return null;
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(root)).isDirectory()) throw new Error('Invalid session runtime root.');
  const target = files(folder);
  // A published folder is immutable. Interrupted copies have a different name.
  try {
   if ((await fs.lstat(folder)).isDirectory()) {
    for (const file of [target.bun, target.script]) if (!(await fs.lstat(file)).isFile()) throw new Error('Incomplete session runtime.');
    if (await fs.readFile(path.join(folder, '.release'), 'utf8') !== version) throw new Error('Incomplete session runtime.');
    return target;
   }
   throw new Error('Invalid session runtime folder.');
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const stage = await fs.mkdtemp(path.join(root, '.copy-'));
  try {
   await fs.copyFile(bun, files(stage).bun);
   // Release packages contain ordinary files. A linked dependency could still
   // point into the install tree and keep that version open.
   const filter = async source => {
    if ((await fs.lstat(source)).isSymbolicLink()) throw new Error('Linked desktop resource.');
    return true;
   };
   for (const item of ['companion', 'node_modules', 'local-dist']) {
    await fs.cp(path.join(resources, item), path.join(stage, item), { recursive: true, filter });
   }
   await fs.access(files(stage).script);
   await fs.writeFile(path.join(stage, '.release'), version);
   await fs.rename(stage, folder);
   return target;
  } catch (e) {
   await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
   throw e;
  }
 }

 async function start(options) {
  starting++;
  try {
   const isolated = await (preparing ??= prepare().catch(e => {
    console.error('The session runtime could not be copied. Updates will pause working sessions.', e.code || '');
    return null;
   }));
   if (isolated) {
    try { return await launch(options, isolated); }
    catch (e) {
     // A timeout is ambiguous. Never start another process with the same identity.
     if (e.code === 'ETIMEDOUT') throw e;
     console.error('Could not start the separate session runtime. Updates will pause working sessions.');
    }
   }
   fallback = true;
   return await launch(options, null);
  } finally { starting--; }
 }

 async function canDetach() {
  try {
   const current = await records(dataDir);
   // A restart can have attached to older processes, including one that fell
   // back to a bundled executable or predates runtime records.
   return !starting && !fallback && current.every(file => {
    if (!file || path.basename(file) !== binary) return false;
    const dir = path.dirname(path.resolve(file));
    return samePath(path.dirname(dir)) === samePath(root) && versionDir.test(path.basename(dir));
   });
  } catch { return false; }
 }

 async function prune() {
  // Run before the first launch. An unreadable host record means we cannot
  // know which copies are in use, so defer cleanup until the next start.
  if (!(await fs.lstat(root).catch(() => null))?.isDirectory()) return;
  const live = new Set((await records(dataDir)).map(file => file && samePath(path.dirname(path.resolve(file)))));
  if ([...live].some(dir => !dir)) return;
  for (const entry of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
   if (!entry.isDirectory() || entry.name === name || !(versionDir.test(entry.name) || /^\.copy-[\w-]+$/.test(entry.name))) continue;
   if (starting && entry.name.startsWith('.copy-')) continue;
   const dir = path.join(root, entry.name);
   if (!live.has(samePath(dir))) await fs.rm(dir, { recursive: true, force: true });
  }
 }
 return { launch: start, canDetach, prune };
}

// A turn spans one dispatched prompt, including any steers and shell commands.
// Use the actual files at both boundaries, independent of tool names and Git's index.
import * as fs from 'node:fs/promises';
import { createReadStream, constants, realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { gitRun } from './git.mjs';
import { parseIgnore, ignoredBy } from './folder-copy.mjs';
import { error, samePath, within } from './util.mjs';

const key = name => createHash('sha256').update(name).digest('hex');
const missing = e => { if (e.code !== 'ENOENT') throw e; return null; };
const state = async file => {
 const stat = await fs.lstat(file).catch(missing);
 if (!stat) return null;
 if (!stat.isFile()) throw error('A folder or link is in the way. Resolve it manually.', 409);
 const hash = createHash('sha256');
 for await (const chunk of createReadStream(file)) hash.update(chunk);
 return { hash: hash.digest('hex'), mode: stat.mode & 0o777 };
};
const equal = (a, b) => a?.hash === b?.hash && a?.mode === b?.mode;

async function checked(root, name, mkdir = false) {
 const parts = name.split('/');
 if (parts.some(p => !p || p === '.' || p === '..' || /^\.git$/i.test(p) || (process.platform === 'win32' && /[\\:]/.test(p)))) throw error('Invalid turn path.');
 const target = path.resolve(root, ...parts);
 if (!within(target, root)) throw error('Invalid turn path.');
 let dir = root;
 for (const part of parts.slice(0, -1)) {
  dir = path.join(dir, part);
  let st = await fs.lstat(dir).catch(missing);
  if (!st && mkdir) { await fs.mkdir(dir); st = await fs.lstat(dir); }
  if (!st) break;
  if (!st.isDirectory() || st.isSymbolicLink()) throw error('A parent folder changed or became a link. Resolve it manually.', 409);
 }
 return target;
}

async function list(root, dataDir, excluded) {
 let dir = root;
 for (;;) {
  const meta = path.join(dir, '.git'), info = await fs.lstat(meta).catch(missing);
  if (info?.isFile() || (info?.isDirectory() && await fs.lstat(path.join(meta, 'HEAD')).catch(missing))) {
   const files = async flags => (await gitRun(root, ['-c','core.fsmonitor=false','ls-files','-z','--exclude-standard', ...flags, '--', '.'],
    { env: { GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 128 * 1024 * 1024 })).split('\0').filter(Boolean);
   for (const f of await files(['--others','--ignored','--directory'])) excluded.add(f);
   return [...new Set(await files(['--cached','--others']))].filter(name => !within(path.join(root, name), dataDir) || within(root, dataDir));
  }
  if (path.dirname(dir) === dir) break;
  dir = path.dirname(dir);
 }
 const files = [];
 async function walk(folder, base, sets) {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  if (entries.some(e => e.name === '.gitignore' && e.isFile())) {
   const rules = parseIgnore(await fs.readFile(path.join(folder, '.gitignore'), 'utf8'));
   sets = [...sets, { base, rules }];
  }
  for (const entry of entries) {
   const rel = base ? base + '/' + entry.name : entry.name, abs = path.join(folder, entry.name);
   if (entry.name.toLowerCase() === '.git' || samePath(abs, dataDir)) continue;
   if (ignoredBy(sets, rel, entry.isDirectory()) || !(entry.isFile() || entry.isDirectory())) excluded.add(rel + (entry.isDirectory() ? '/' : ''));
   else if (entry.isDirectory()) await walk(abs, rel, sets);
   else files.push(rel);
  }
 }
 await walk(root, '', []);
 return files;
}

// Avoid creating a second copy only to unlink it for unchanged small files.
// A short read or a growing file follows the regular capture path.
async function unchangedSmallFile(file, stat, prior) {
 if (!prior || prior.mode !== (stat.mode & 0o777) || stat.size > 256 * 1024) return false;
 const handle = await fs.open(file, 'r');
 try {
  const buf = Buffer.allocUnsafe(stat.size + 1);
  const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
  return bytesRead === stat.size && createHash('sha256').update(buf.subarray(0, bytesRead)).digest('hex') === prior.hash;
 } finally { await handle.close(); }
}

async function capture(root, dataDir, folder, excluded, before) {
 await fs.mkdir(folder, { recursive: true, mode: 0o700 });
 const names = await list(root, dataDir, excluded), files = new Map();
 async function next() {
  while (names.length) {
   const name = names.pop();
   try {
    const file = await checked(root, name), stat = await fs.lstat(file).catch(missing);
    if (!stat) continue; // A tracked file already deleted in the working tree.
    if (!stat.isFile()) { excluded.add(name); continue; }
    const prior = before?.get(name);
    if (prior && await unchangedSmallFile(file, stat, prior)) {
     files.set(name, prior);
     continue;
    }
    const dest = path.join(folder, key(name));
    await fs.copyFile(file, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    await fs.chmod(dest, 0o600);
    files.set(name, { ...await state(dest), mode: stat.mode & 0o777 });
   } catch (e) {
    if (e.code === 'ENOSPC') throw e;
    excluded.add(name);
   }
  }
 }
 const work = await Promise.allSettled(Array.from({ length: 6 }, next));
 const failed = work.find(r => r.status === 'rejected');
 if (failed) throw failed.reason;
 return files;
}
const busy = s => ['running','queued'].includes(s.status) || s._bash || s._task;
const warn = 'Turn history could not capture this folder. Check disk space and file access.';
const remove = file => fs.rm(file, { recursive: true, force: true, maxRetries: 3 });
export function createTurns(ctx) {
 const { db, store } = ctx;
 // Compare both paths in realpath form, including /var and /private/var on macOS.
 const dataDir = realpathSync.native(ctx.dataDir);
 db.exec('CREATE TABLE IF NOT EXISTS turns (session TEXT, id TEXT, active INTEGER, snapshot TEXT, PRIMARY KEY(session,id))');
 const write = db.prepare('INSERT OR REPLACE INTO turns VALUES(?,?,?,?)');
 const save = (s, t) => write.run(s.id, t.id, t.before ? 1 : 0, JSON.stringify(t));
 const base = s => path.join(dataDir, 'turns', key(s.id));
 const folder = (s, t) => path.join(base(s), t.id);
 const pending = new Map();
 for (const row of db.prepare('SELECT session,snapshot FROM turns WHERE active=1').all()) pending.set(row.session, JSON.parse(row.snapshot));
 const finishing = new Map();
 async function beginTurn(s) {
  await finishTurn(s);
  const t = { id: randomUUID(), at: new Date().toISOString(), files: [], excluded: [] };
  try {
   t.root = await fs.realpath(s.cwd);
   // The companion's own workspace has live locks and credentials. Never snapshot it.
   if (samePath(t.root, dataDir) || t.root === path.parse(t.root).root) throw error('Choose a project folder.');
   const excluded = new Set();
   t.before = [...await capture(t.root, dataDir, path.join(folder(s,t), 'before'), excluded)];
   t.excluded = [...excluded];
   for (const [id, other] of pending) if (within(other.root, t.root) || within(t.root, other.root)) {
    other.overlap = true; t.overlap = true;
    save({ id }, other);
   }
   save(s, t);
   pending.set(s.id, t);
  } catch {
   await remove(folder(s,t)).catch(() => {});
   delete t.before; t.warning = warn;
   save(s, t);
  }
 }
 async function finish(s, t) {
  const dir = folder(s,t);
  try {
   if (!samePath(await fs.realpath(s.cwd), t.root)) throw error('The session folder moved.');
   const excluded = new Set(t.excluded);
   const before = new Map(t.before);
   const after = await capture(t.root, dataDir, path.join(dir, 'after'), excluded, before);
   const skip = name => {
    if (excluded.has(name)) return true;
    for (let i = name.indexOf('/'); i !== -1; i = name.indexOf('/', i + 1)) if (excluded.has(name.slice(0,i+1))) return true;
    return false;
   };
   for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name) || null, b = after.get(name) || null;
    if (skip(name) || equal(a,b)) {
     for (const side of a === b ? ['before'] : ['before','after']) await fs.unlink(path.join(dir, side, key(name))).catch(missing);
    } else t.files.push({ path:name, before:a, after:b, undone:false });
   }
   t.excluded = [...excluded].sort();
   if (t.overlap) t.warning = 'Another session worked in this folder during the turn. Check which files belong to this turn.';
  } catch {
   t.warning = warn;
   t.files = [];
  }
  delete t.before;
  save(s, t);
  if (!t.files.length) await remove(dir).catch(() => {});
 }
 function finishTurn(s) {
  if (finishing.has(s.id)) return finishing.get(s.id);
  const t = pending.get(s.id);
  if (!t) return;
  pending.delete(s.id);
  const task = finish(s,t).catch(() => console.error('Could not save a turn snapshot.')).finally(() => finishing.delete(s.id));
  finishing.set(s.id, task);
  return task;
 }
 async function forgetTurns(s) {
  pending.delete(s.id);
  await finishing.get(s.id);
  db.prepare('DELETE FROM turns WHERE session=?').run(s.id);
  await remove(base(s)).catch(() => console.error('Could not clean up removed turn snapshots.'));
 }
 async function closeTurns(handed) {
  if (!handed) for (const s of store.sessions) await finishTurn(s);
  await Promise.all(finishing.values());
 }
 const expected = file => file.undone ? file.before : file.after;
 const conflict = (t,f,st) => !!t.overlap || !equal(expected(f),st);
 async function history(s) {
  const turns = [];
  for (const row of db.prepare('SELECT snapshot FROM turns WHERE session=? AND active=0 ORDER BY rowid DESC').all(s.id)) {
   const t = JSON.parse(row.snapshot), files = [];
   for (const f of t.files) {
    let changed = true;
    try { changed = conflict(t, f, await state(await checked(t.root, f.path))); } catch {}
    files.push({ path:f.path, undone:f.undone, conflict:changed });
   }
   turns.push({ id:t.id, at:t.at, files, excluded:t.excluded, warning:t.warning });
  }
  return { turns };
 }
 async function restore(s, body) {
  const undo = body.action === 'undo';
  if (!undo && body.action !== 'redo') throw error('Choose Undo or Redo.');
  const row = db.prepare('SELECT snapshot FROM turns WHERE session=? AND id=? AND active=0').get(s.id,String(body.turn));
  if (!row) throw error('Turn not found.',404);
  const t = JSON.parse(row.snapshot);
  if (!samePath(await fs.realpath(s.cwd),t.root)) throw error('The session folder moved.',409);
  const names = body.paths === undefined ? null : Array.isArray(body.paths) && new Set(body.paths);
  const files = t.files.filter(f => f.undone !== undo && (!names || names.has(f.path)));
  if (names === false || !files.length || (names && names.size !== files.length)) throw error('This selection changed. Refresh turn history.',409);
  const changes = [], conflicts = [];
  for (const f of files) {
   const target = await checked(t.root, f.path);
   const current = await state(target), desired = undo ? f.before : f.after;
   const source = path.join(folder(s,t), undo ? 'before' : 'after', key(f.path));
   if (desired && (await state(source))?.hash !== desired.hash) throw error('A saved file is missing or damaged.',409);
   if (conflict(t,f,current)) conflicts.push(f.path);
   changes.push({ f, current, desired, source, target });
  }
  const confirmation = key(JSON.stringify([s.id,t.id,body.action,changes.map(c => [c.f.path,c.current])]));
  if (conflicts.length && !(body.force === true && body.confirmation === confirmation)) return { ok:false, conflicts, confirmation };
  for (const { f, current, desired, source, target } of changes) {
   await checked(t.root, f.path, !!desired);
   // Move the original aside first. A new file at this name must never be clobbered.
   const backup = path.join(path.dirname(target), '.omp-restore-' + randomUUID());
   let moved = false;
   try {
    if (!equal(await state(target), current)) throw error('A file changed during restore. Refresh turn history.',409);
    if (current) {
     await fs.rename(target, backup);
     moved = true;
     if (!equal(await state(backup),current)) throw error('A file changed during restore.',409);
    }
    if (desired) {
     await fs.copyFile(source, target, constants.COPYFILE_EXCL);
     await fs.chmod(target,desired.mode);
    }
    f.undone = undo;
    save(s,t);
   } catch (e) {
    if (moved) {
     try { await fs.copyFile(backup, target, constants.COPYFILE_EXCL); await fs.unlink(backup); }
     catch { throw error('Concurrent change. The previous file was preserved next to it as ' + path.basename(backup),409); }
    }
    throw e.status ? e : error('Could not restore this file. Check permissions and refresh turn history.',409);
   }
   if (moved) await fs.unlink(backup);
  }
  return { ok:true, conflicts:[] };
 }
 const withSession = (id, fn) => ctx.lock(id, async () => {
  const s = store.sessions.find(x => x.id === id && !x.deleted && !x._deleting && !x.worktreeRemoved);
  if (!s) throw error('Session not found.',404);
  if (!busy(s)) await finishTurn(s);
  return fn(s);
 });
 const turnRoutes = {
  'GET /api/turns': async ({url,json}) => json(await withSession(url.searchParams.get('id'), history)),
  'POST /api/turns': async ({body,json}) => json(await withSession(body.id, s => {
   if (busy(s)) throw error('Wait for the turn to finish.',409);
   return restore(s,body);
  })),
 };
 return { beginTurn, finishTurn, closeTurns, forgetTurns, turnRoutes };
}

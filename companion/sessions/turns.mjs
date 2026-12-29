// A turn spans one dispatched prompt, including any steers and shell commands.
// Use the actual files at both boundaries, independent of tool names and Git's index.
import * as fs from 'node:fs/promises';
import { createReadStream, constants, realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { gitRun } from '../workspaces/git.mjs';
import { parseIgnore, ignoredBy } from '../workspaces/folder-copy.mjs';
import { error, samePath, within } from '../core/util.mjs';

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
// A prompt waits for the capture before its turn. Past these limits the turn runs without undo files instead.
const LIMITS = { begin: 3000, finish: 5000, files: 50000, bytes: 1024 ** 3, retry: 10 * 60000 };
const tooLarge = () => Object.assign(new Error('This folder is too large to capture.'), { tooLarge: true });
// Settles in time even when a read hangs (a network drive, a cloud placeholder). stop ends the work at its next file.
async function limited(ms, stop, work) {
 let timer;
 try {
  return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => { stop.now = true; reject(tooLarge()); }, ms); })]);
 } finally { clearTimeout(timer); }
}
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

async function list(root, dataDir, excluded, stop) {
 let dir = root;
 for (;;) {
  const meta = path.join(dir, '.git'), info = await fs.lstat(meta).catch(missing);
  if (info?.isFile() || (info?.isDirectory() && await fs.lstat(path.join(meta, 'HEAD')).catch(missing))) {
   const files = async flags => (await gitRun(root, ['-c','core.fsmonitor=false','ls-files','-z','--exclude-standard', ...flags, '--', '.'],
    { env: { GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 128 * 1024 * 1024, timeout: LIMITS.finish })).split('\0').filter(Boolean);
   for (const f of await files(['--others','--ignored','--directory'])) excluded.add(f);
   return [...new Set(await files(['--cached','--others']))].filter(name => !within(path.join(root, name), dataDir) || within(root, dataDir));
  }
  if (path.dirname(dir) === dir) break;
  dir = path.dirname(dir);
 }
 const files = [];
 async function walk(folder, base, sets) {
  if (stop.now || files.length > LIMITS.files) throw tooLarge();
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

// Hashes a file's first `size` bytes, writing them to `pack` at `at` when given.
async function digest(file, size, buffer, pack, at) {
 const handle = await fs.open(file, 'r'), hash = createHash('sha256');
 let done = 0;
 try {
  while (done < size) {
   const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - done), done);
   if (!bytesRead) break;
   hash.update(buffer.subarray(0, bytesRead));
   if (pack) await writeAll(pack, buffer.subarray(0, bytesRead), at + done);
   done += bytesRead;
  }
 } finally { await handle.close(); }
 return { hash: hash.digest('hex'), size: done };
}
async function writeAll(handle, bytes, at) {
 const { bytesWritten } = await handle.write(bytes, 0, bytes.length, at);
 if (bytesWritten !== bytes.length) throw Object.assign(new Error('The disk is full.'), { code: 'ENOSPC' });
}

// Before a turn every file goes into one pack file. Creating a file per source took 2 to 5 ms each on Windows, so a
// prompt in a folder of 5,000 files waited over 20 seconds. After the turn only the files that changed are copied.
async function capture(root, dataDir, folder, excluded, stop, before) {
 await fs.mkdir(folder, { recursive: true, mode: 0o700 });
 const names = await list(root, dataDir, excluded, stop), files = new Map();
 if (names.length > LIMITS.files) throw tooLarge();
 const pack = before ? null : await fs.open(path.join(folder, 'pack'), 'wx', 0o600);
 let end = 0;
 async function next() {
  const buffer = Buffer.allocUnsafe(256 * 1024);
  while (names.length) {
   if (stop.now) throw tooLarge();
   const name = names.pop();
   try {
    const file = await checked(root, name), stat = await fs.lstat(file).catch(missing);
    if (!stat) continue; // A tracked file already deleted in the working tree.
    if (!stat.isFile()) { excluded.add(name); continue; }
    const mode = stat.mode & 0o777;
    if (pack) {
     const at = end;
     end += stat.size;
     if (end > LIMITS.bytes) throw tooLarge();
     files.set(name, { ...await digest(file, stat.size, buffer, pack, at), mode, at });
     continue;
    }
    const prior = before.get(name);
    if (prior && prior.mode === mode && (prior.size ?? stat.size) === stat.size) {
     const now = await digest(file, stat.size, buffer);
     if (now.size === stat.size && now.hash === prior.hash) { files.set(name, prior); continue; }
    }
    const dest = path.join(folder, key(name));
    await fs.copyFile(file, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    await fs.chmod(dest, 0o600);
    files.set(name, { ...await state(dest), mode });
   } catch (e) {
    if (e.code === 'ENOSPC' || e.tooLarge) { stop.now = true; throw e; }
    excluded.add(name);
   }
  }
 }
 const work = await Promise.allSettled(Array.from({ length: 12 }, next));
 await pack?.close();
 const failed = work.find(r => r.status === 'rejected');
 if (failed) throw failed.reason;
 return files;
}

// Gives a changed file its own copy, as undo and turns saved before the pack expect.
async function unpack(pack, { at, size }, dest) {
 const out = await fs.open(dest, 'wx', 0o600), buffer = Buffer.allocUnsafe(Math.min(size, 256 * 1024));
 try {
  for (let done = 0; done < size;) {
   const { bytesRead } = await pack.read(buffer, 0, Math.min(buffer.length, size - done), at + done);
   if (!bytesRead) throw new Error('The turn snapshot is incomplete.');
   await writeAll(out, buffer.subarray(0, bytesRead), done);
   done += bytesRead;
  }
 } finally { await out.close(); }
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
 // Folders past the limits, so each prompt there does not wait for the limit again.
 const large = new Map();
 async function snapshot(root, ms, folder, excluded, before) {
  const stop = {}, work = capture(root, dataDir, folder, excluded, stop, before);
  try { return await limited(ms, stop, work); }
  catch (e) {
   if (!e.tooLarge) throw e;
   large.set(root, Date.now() + LIMITS.retry);
   // Reads still under way hold files in the folder; the prompt does not wait for them.
   void work.catch(() => {}).then(() => remove(path.dirname(folder))).catch(() => {});
   throw e;
  }
 }
 async function beginTurn(s) {
  await finishTurn(s);
  const t = { id: randomUUID(), at: new Date().toISOString(), files: [], excluded: [] };
  try {
   t.root = await fs.realpath(s.cwd);
   // The companion's own workspace has live locks and credentials. Never snapshot it.
   if (samePath(t.root, dataDir) || samePath(t.root, homedir()) || t.root === path.parse(t.root).root) throw error('Choose a project folder.');
   if (large.get(t.root) > Date.now()) throw tooLarge();
   const excluded = new Set();
   t.before = [...await snapshot(t.root, LIMITS.begin, path.join(folder(s,t), 'before'), excluded)];
   t.excluded = [...excluded];
   for (const [id, other] of pending) if (within(other.root, t.root) || within(t.root, other.root)) {
    other.overlap = true; t.overlap = true;
    save({ id }, other);
   }
   save(s, t);
   pending.set(s.id, t);
  } catch (e) {
   if (!e.tooLarge) await remove(folder(s,t)).catch(() => {});
   delete t.before; t.warning = warn;
   save(s, t);
  }
 }
 async function finish(s, t) {
  const dir = folder(s,t);
  let pack, stopped = false;
  try {
   if (!samePath(await fs.realpath(s.cwd), t.root)) throw error('The session folder moved.');
   const excluded = new Set(t.excluded);
   const before = new Map(t.before);
   const after = await snapshot(t.root, LIMITS.finish, path.join(dir, 'after'), excluded, before);
   const skip = name => {
    if (excluded.has(name)) return true;
    for (let i = name.indexOf('/'); i !== -1; i = name.indexOf('/', i + 1)) if (excluded.has(name.slice(0,i+1))) return true;
    return false;
   };
   for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name) || null, b = after.get(name) || null;
    if (skip(name) || equal(a,b)) {
     if (a && a.at == null) await fs.unlink(path.join(dir, 'before', key(name))).catch(missing);
     if (b && a !== b) await fs.unlink(path.join(dir, 'after', key(name))).catch(missing);
    } else {
     if (a?.at != null) await unpack(pack ??= await fs.open(path.join(dir, 'before', 'pack'), 'r'), a, path.join(dir, 'before', key(name)));
     t.files.push({ path:name, before:a && { hash:a.hash, mode:a.mode }, after:b, undone:false });
    }
   }
   t.excluded = [...excluded].sort();
   if (t.overlap) t.warning = 'Another session worked in this folder during the turn. Check which files belong to this turn.';
  } catch (e) {
   stopped = e.tooLarge;
   t.warning = warn;
   t.files = [];
  } finally { await pack?.close().catch(() => {}); }
  delete t.before;
  save(s, t);
  if (!stopped) await remove(t.files.length ? path.join(dir, 'before', 'pack') : dir).catch(() => {});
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
  if (!handed) await Promise.all(store.sessions.map(finishTurn));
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

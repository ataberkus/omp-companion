// Project setup is approved separately from the checkout. A file in the repository
// can suggest a recipe, but only a confirmed save in the panel makes it executable.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { error, killTree, resolveDir } from '../core/util.mjs';
import { gitRun } from './git.mjs';
import { pullRequest } from './github-pr.mjs';
import { sessionPorts } from '../session-host/session-ports.mjs';

function recipe({ command = '', files = [], portStart = 0, portEnd = 0, ports = 0 }) {
 if (typeof command !== 'string' || command.length > 8192 || command.includes('\0')) throw error('Enter a setup command up to 8,192 characters.');
 if (!Array.isArray(files) || files.length > 100) throw error('Choose up to 100 ignored files.');
 for (const file of files) {
  if (typeof file !== 'string' || file.length > 500 || /[\\:\x00-\x1f*?"<>|]/.test(file) ||
   file.split('/').some(part => !part || /[ .]$/.test(part) || /^\.git$/i.test(part))) throw error('Use relative file paths with forward slashes, one per line.');
 }
 if (![portStart, portEnd, ports].every(Number.isInteger) ||
    ((ports || portStart || portEnd) && (portStart < 1024 || portEnd > 65535 || ports < 1 || ports > portEnd - portStart + 1))) {
  throw error('Choose consecutive ports within 1024–65535, or set all port fields to zero.');
 }
 return { command: command.trim(), files: [...new Set(files)], portStart, portEnd, ports };
}

function assignPorts(config, sessions) {
 if (!config.ports) return {};
 const used = sessions.filter(s => !s.worktreeRemoved && !s.deleted && s.setup?.portStart).map(s => s.setup);
 const port = Number(process.env.OMP_WEB_PORT || 4545);
 used.push({ portStart: port, portEnd: port });
 let low = config.portStart;
 for (const taken of used.sort((a,b) => a.portStart - b.portStart)) {
  if (low + config.ports <= taken.portStart) break;
  low = Math.max(low, taken.portEnd + 1);
 }
 const high = low + config.ports - 1;
 if (high > config.portEnd) throw error('No free worktree port range. Remove an old worktree or expand the project range.',409);
 return { portStart: low, portEnd: high };
}

// Never follow a link from a checkout to a secret elsewhere or write through a
// link created by a setup command during a previous attempt.
async function checkedPath(root, file, create) {
 let dir = root;
 for (const part of file.split('/').slice(0,-1)) {
  dir = path.join(dir, part);
  if (create) await fs.mkdir(dir, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
  if (!(await fs.lstat(dir)).isDirectory()) throw error('Only ordinary folders are allowed in copied paths.');
 }
 return path.join(root, file);
}

async function copyIgnored(root, cwd, file, git) {
 const src = await checkedPath(root, file, false), dst = await checkedPath(cwd, file, true);
 const stat = await fs.lstat(src);
 if (!stat.isFile()) throw error('Only ordinary ignored files can be copied.');
 await git(root,['check-ignore','-q','--',file]).catch(() => { throw error('The file must be ignored and untracked in the project.'); });
 if ((await git(cwd,['--literal-pathspecs','ls-files','--',file])).trim()) throw error('The destination is tracked by git.');
 const prior = await fs.lstat(dst).catch(e => { if (e.code !== 'ENOENT') throw e; });
 if (prior) {
  if (prior.isFile() && prior.size === stat.size && (await fs.readFile(src)).equals(await fs.readFile(dst))) return;
  throw error('A different file is already present in the worktree.');
 }
 const handle = await fs.open(dst,'wx',0o600);
 try { await handle.writeFile(await fs.readFile(src)); }
 finally { await handle.close(); }
}

async function runCommand(cwd, command, env, signal, output) {
 signal.throwIfAborted();
 const proc = spawn(command, { shell: true, cwd, windowsHide: true, env: { ...process.env, ...env }, stdio: ['ignore','pipe','pipe'] });
 const stop = () => { if (proc.pid) void killTree(proc); };
 const timer = setTimeout(stop, 10*60_000);
 signal.addEventListener('abort', stop, { once: true });
 for (const pipe of [proc.stdout, proc.stderr]) pipe.setEncoding('utf8').on('data', output);
 try {
  const code = await new Promise((resolve,reject) => { proc.once('close',resolve); proc.once('error',reject); });
  if (code !== 0) throw error(code == null ? 'The setup process stopped or timed out.' : 'Setup exited with code ' + code + '.');
 } finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
}

// The exclusion is independent of .gitignore. Stop even if somebody explicitly
// staged one of these files before clicking Finish worktree.
export async function guardCopiedFiles(s, files, git = gitRun) {
 if (!files.length) return [];
 const tracked = await git(s.cwd,['--literal-pathspecs','ls-files','-z','--',...files]);
 if (tracked) throw error('A copied private file is tracked or staged. Remove it from the index before finishing.',409);
 if (s.baseSha && (await git(s.cwd,['--literal-pathspecs','log','-1','--format=%H',s.baseSha + '..HEAD','--',...files])).trim()) {
  throw error('A commit in this branch includes a copied private file. Remove it from the history before publishing.',409);
 }
 return ['--','.',...files.map(file => ':(exclude,icase,literal)' + file)];
}

export function createWorktreeSetup(ctx, { git = gitRun, run = runCommand, gh } = {}) {
 const { db, store } = ctx;
 db.exec(`CREATE TABLE IF NOT EXISTS worktree_recipes (folder TEXT PRIMARY KEY, config TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS worktree_runs (session TEXT PRIMARY KEY, config TEXT NOT NULL, pending TEXT, output TEXT);`);
 const saved = db.prepare('SELECT config FROM worktree_recipes WHERE folder=?');
 const info = db.prepare('SELECT config,pending,output FROM worktree_runs WHERE session=?');
 const drop = db.prepare('DELETE FROM worktree_runs WHERE session=?');
 const key = folder => process.platform === 'win32' ? folder.toLowerCase() : folder;
 const jobs = new Map();
 const configFor = s => {
  const row = info.get(s.id);
  if (!row && s.setup) throw error('The worktree setup record is missing. Check the private files manually.',409);
  return row && JSON.parse(row.config);
 };

 for (const s of store.sessions) {
  if (!s.setup || s.deleted || s.worktreeRemoved) continue;
  if (['running','pending'].includes(s.setup.status) || info.get(s.id)?.pending) {
   s.setup.status = 'failed';
   s.setup.error = 'Setup was interrupted. Retry or continue without it.';
   s.status = 'paused';
   delete s._task;
  }
 }

 async function project(body) {
  const folder = await resolveDir(body.path), id = key(folder);
  if (body.approved === true) {
   const config = recipe(body);
   db.prepare('INSERT OR REPLACE INTO worktree_recipes VALUES(?,?)').run(id, JSON.stringify(config));
   return { ...config, source: 'saved' };
  }
  if (Object.keys(body).some(k => k !== 'path')) throw error('Review and approve this setup before saving.',409);
  const row = saved.get(id);
  if (row) return { ...JSON.parse(row.config), source: 'saved' };
  const file = path.join(folder,'.omp-worktree.json');
  try {
   const stat = await fs.lstat(file);
   if (stat.isFile() && stat.size <= 65536) return { ...recipe(JSON.parse(await fs.readFile(file,'utf8'))), source: 'repository' };
  } catch (e) { if (e.code !== 'ENOENT') return { ...recipe({}), source: 'none', warning: 'The repository setup suggestion could not be read.' }; }
  return { ...recipe({}), source: 'none' };
 }

 async function release(s, status) {
  const row = info.get(s.id);
  s.setup.status = status;
  delete s.setup.error;
  delete s._task;
  s.status = 'paused';
  await ctx.persist(s);
  if (!row?.pending) return;
  // Consume before dispatch. After a crash an ambiguous send must never be replayed.
  db.prepare('UPDATE worktree_runs SET pending=NULL WHERE session=?').run(s.id);
  try { await ctx.command(s, JSON.parse(row.pending)); }
  catch (e) {
   s.status = 'error';
   s.error = 'Could not start the first turn. ' + e.message;
   await ctx.persist(s);
  }
 }

 function begin(s, folder, config) {
  const abort = new AbortController(), job = { abort, log: '' };
  jobs.set(s.id, job);
  s.setup.status = 'running';
  delete s.setup.error;
  s._task = 'Setting up the worktree…';
  s.status = 'paused';
  const output = chunk => { job.log = (job.log + chunk).slice(-65536); };
  job.execution = (async () => {
   let failure;
   try {
    await ctx.persist(s);
    if (!s.setup.portStart) Object.assign(s.setup, assignPorts(config, store.sessions));
    for (const file of config.files) {
     abort.signal.throwIfAborted();
     try { await copyIgnored(folder, s.cwd, file, git); }
     catch (e) { throw error('Could not copy ' + file + '. ' + (e.status ? e.message : e.code || 'Check file permissions.')); }
    }
    if (config.command) await run(s.cwd, config.command, sessionPorts(s.setup), abort.signal, output);
   } catch (e) { failure = e.status ? e.message : 'Setup could not run. Check the command and the worktree folder.'; }
   return failure;
  })();
  job.done = job.execution.then(async failure => {
   if (abort.signal.aborted || ctx.closing) return;
   await ctx.lock(s.id, async () => {
    if (abort.signal.aborted || ctx.closing) return;
    db.prepare('UPDATE worktree_runs SET output=? WHERE session=?').run(job.log,s.id);
    if (!failure) return release(s,'ready');
    s.setup.status = 'failed';
    s.setup.error = failure;
    delete s._task;
    await ctx.persist(s);
   });
  }).catch(() => console.error('Could not save the worktree setup result.')).finally(() => { if (jobs.get(s.id) === job) jobs.delete(s.id); });
 }

 function prepareSetup(s, p) {
  const row = saved.get(key(p.path));
  if (!row) return;
  const config = JSON.parse(row.config);
  if (!config.command && !config.files.length && !config.ports) return;
  db.prepare('INSERT INTO worktree_runs(session,config) VALUES(?,?)').run(s.id,row.config);
  s.setup = { status: 'pending' };
  begin(s,p.path,config);
 }

 async function holdForSetup(s, body) {
  if (!info.get(s.id)) throw error('The worktree setup record is missing.',409);
  if (info.get(s.id)?.pending) throw error('The first message is waiting for setup. Retry or continue without setup.',409);
  const { message, images, pdfs, preview } = body;
  // Quick start passes a checked empty array. Dispatch after setup validates the wire format again.
  const pending = { type: 'prompt', message, images:images?.length ? images : undefined, pdfs, preview };
  db.prepare('UPDATE worktree_runs SET pending=? WHERE session=?').run(JSON.stringify(pending),s.id);
  delete s.draft;
  await ctx.persist(s);
  return s;
 }

 function dropSetup(s) { drop.run(s.id); }
 async function stopSetup(s) {
  const job = jobs.get(s.id);
  if (!job) return;
  job.abort.abort();
  await job.execution;
  s.setup.status = 'failed';
  s.setup.error = 'Setup was stopped.';
  delete s._task;
 }
 async function closeSetups() {
  for (const job of jobs.values()) job.abort.abort();
  await Promise.allSettled([...jobs.values()].map(job => job.done));
 }

 function find(id) {
  const s = store.sessions.find(x => x.id === id && x.isolated && x.isolation !== 'copy' && !x.worktreeRemoved && !x.deleted);
  if (!s) throw error('Worktree session not found.',404);
  return s;
 }
 const worktreeRoutes = {
  'POST /api/worktree/setup': async ({ body, json }) => json(await project(body)),
  'POST /api/worktree/session': async ({ body, json }) => {
   const s = find(body.id);
   if (!s.setup) throw error('This session has no worktree setup.',404);
   if (body.action !== 'status') await ctx.lock(s.id, async () => {
    if (s.setup.status !== 'failed' || s.worktreeRemoved) throw error('Only a failed setup can be retried or skipped.',409);
    if (body.action === 'continue') await release(s,'skipped');
    else if (body.action === 'retry') {
     const p = store.projects.find(p => p.id === s.projectId);
     if (!p) throw error('The original project was removed.',409);
     begin(s,p.path,configFor(s));
    } else throw error('Choose retry or continue.');
   });
   json({ ...s.setup, output: jobs.get(s.id)?.log ?? info.get(s.id)?.output ?? '' });
  },
  'POST /api/worktree/pr': async ({ body, json }) => {
   const s = find(body.id);
   json(await ctx.lock(s.id, () => pullRequest(ctx,s,body,{ git, gh })));
  }
 };
 const copiedFiles = s => configFor(s)?.files || [];
 const protectFiles = s => guardCopiedFiles(s, copiedFiles(s), git);
 return { worktreeRoutes, prepareSetup, holdForSetup, closeSetups, stopSetup, dropSetup, protectFiles, copiedFiles };
}

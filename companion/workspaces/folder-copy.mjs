// Isolation without a git worktree: a session's own copy of the project folder, for folders that are not a Git repository
// or have no commits yet (workspaces.mjs createSession falls back to it when addWorktree refuses). The copy lives where
// worktrees do (<dataDir>/worktrees/<session id>), so Disk space and the folder browser treat both alike. The project
// folder is only ever read, until the user applies changes back from Finish copy:
// - copyTree copies it without dependencies and build output (COPY_EXCLUDES), without what its .gitignore files list, and
//   without .git; symlinks are copied as links, never followed; unreadable or locked files are skipped and reported.
// - A private git repository is made inside the copy (branch omp-web/<id8>, one "Snapshot of <folder>" commit) only to
//   track the session's changes: Changes, Commits, the git guard and Disk space's clean work on it as on a worktree.
// - A manifest (<dataDir>/snapshots/<id>.json: path, size, mtime and SHA-1 of every copied file as it was in the project
//   folder) says whether the folder changed a file since it was copied: such a file is a conflict, never overwritten
//   unless the user picks the copy's version for it.
// - Applying backs up every folder file it overwrites or deletes (<dataDir>/apply-backups/<id>/<stamp>/), so the last
//   apply can be undone; refreshing pulls into the copy what changed in the folder and the session did not touch.
// Node's fs on Windows takes paths past 260 characters as they are (it adds the \\?\ prefix itself).
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import * as path from 'node:path';
import * as os from 'node:os';
import { error, samePath } from '../core/util.mjs';
import { gitRun, discardFolder } from './git.mjs';
// Folders left out of every copy (any depth): installed dependencies and build output the session can recreate.
export const COPY_EXCLUDES=['node_modules','.venv','venv','__pycache__','target','dist','build','.next','.cache'];
// Paths left out relative to the folder: Claude Code's own worktrees.
const EXCLUDED_PATHS=['.claude/worktrees'];
// New session warns before a copy past this size.
export const BIG_COPY=1024**3;
const PARALLEL=16;
const ci=process.platform==='win32';
export const isCopy=s=>!!s?.isolated&&s.isolation==='copy';
export const manifestFile=(dataDir,id)=>path.join(dataDir,'snapshots',id+'.json');
export const backupsDir=(dataDir,id)=>path.join(dataDir,'apply-backups',id);
const rel2abs=(root,rel)=>path.join(root,...rel.split('/'));
export const shortList=(list,n=5)=>list.slice(0,n).join(', ')+(list.length>n?` and ${list.length-n} more`:'');
export const fmtBytes=n=>n>=1073741824?(n/1073741824).toFixed(1)+' GB':n>=1048576?Math.round(n/1048576)+' MB':Math.max(1,Math.round(n/1024))+' KB';
// ---------- .gitignore ----------
// One gitignore glob as a regular expression source, matched against a path relative to the .gitignore's folder.
function globRe(glob){
 let re='';const esc=c=>c.replace(/[.*+?^${}()|[\]\\/]/g,'\\$&');
 for(let i=0;i<glob.length;i++){
  const c=glob[i];
  if(c==='*'){
   if(glob[i+1]==='*'){if(glob[i+2]==='/'){re+='(?:.*/)?';i+=2;}else{re+='.*';i++;}}
   else re+='[^/]*';
  }
  else if(c==='?')re+='[^/]';
  else if(c==='['){const j=glob.indexOf(']',i+2);if(j<0){re+='\\[';continue;}let cls=glob.slice(i+1,j);if(cls[0]==='!')cls='^'+cls.slice(1);re+='['+cls.replace(/\\/g,'\\\\')+']';i=j;}
  else if(c==='\\'&&i+1<glob.length){re+=esc(glob[++i]);}
  else re+=esc(c);
 }
 return re;
}
// A .gitignore's rules: {re, neg, dirOnly}. Later rules win, as in git; a rule with a slash is anchored to its folder.
export function parseIgnore(text){
 const rules=[];
 for(let line of String(text||'').split(/\r?\n/)){
  if(!line||line.startsWith('#'))continue;
  line=line.replace(/(?<!\\)\s+$/,'');if(!line)continue;
  let neg=false;if(line[0]==='!'){neg=true;line=line.slice(1);}else if(line.startsWith('\\!')||line.startsWith('\\#'))line=line.slice(1);
  let dirOnly=false;if(line.endsWith('/')){dirOnly=true;line=line.replace(/\/+$/,'');}
  if(!line)continue;
  const anchored=line.includes('/');line=line.replace(/^\//,'');
  try{rules.push({re:new RegExp('^'+(anchored?'':'(?:.*/)?')+globRe(line)+'$',ci?'i':''),neg,dirOnly});}catch{}
 }
 return rules;
}
// True when rel (a path under the walked folder) is left out by the .gitignore rule sets in force (outer first; in each,
// the last matching rule decides).
export function ignoredBy(sets,rel,isDir){
 let out=false;
 for(const set of sets){
  const sub=set.base?rel.slice(set.base.length+1):rel;
  for(const r of set.rules){if(r.dirOnly&&!isDir)continue;if(r.re.test(sub))out=!r.neg;}
 }
 return out;
}
const lower=s=>ci?s.toLowerCase():s;
const DEFAULT_SKIP=new Set(COPY_EXCLUDES.map(lower));
const PATH_SKIP=new Set(EXCLUDED_PATHS.map(lower));
const abortError=()=>Object.assign(new Error('The copy was cancelled.'),{aborted:true,status:409});
// ---------- walking ----------
// Every entry under root a copy takes, folders before their contents: {rel, abs, st, kind: 'file'|'dir'|'link'} or
// {rel, abs, error}. skip: absolute folders never entered (the companion's own data folder, the copy being made).
async function* walk(root,{skip=[],signal,gitignore=true}={}){
 const stack=[{rel:'',abs:root,sets:[]}];
 while(stack.length){
  if(signal?.aborted)throw abortError();
  const {rel,abs,sets:outer}=stack.pop();
  let entries;try{entries=await fs.readdir(abs,{withFileTypes:true});}catch(e){if(rel)yield {rel,abs,error:e};continue;}
  let sets=outer;
  if(gitignore&&entries.some(e=>e.name==='.gitignore'&&!e.isDirectory())){const t=await fs.readFile(path.join(abs,'.gitignore'),'utf8').catch(()=>'');const rules=parseIgnore(t);if(rules.length)sets=[...outer,{base:rel,rules}];}
  const dirs=[];
  for(const e of entries){
   const r=rel?rel+'/'+e.name:e.name,a=path.join(abs,e.name),name=lower(e.name);
   if(name==='.git')continue;
   const isDir=e.isDirectory();
   if(isDir&&(DEFAULT_SKIP.has(name)||PATH_SKIP.has(lower(r))||skip.some(d=>samePath(d,a))))continue;
   if(ignoredBy(sets,r,isDir))continue;
   if(e.isSymbolicLink()){yield {rel:r,abs:a,kind:'link'};continue;}
   if(isDir){dirs.push({rel:r,abs:a,sets});continue;}
   if(!e.isFile())continue;
   let st;try{st=await fs.stat(a);}catch(err){yield {rel:r,abs:a,error:err};continue;}
   yield {rel:r,abs:a,st,kind:'file'};
  }
  for(let i=dirs.length-1;i>=0;i--){yield {rel:dirs[i].rel,abs:dirs[i].abs,kind:'dir'};stack.push(dirs[i]);}
 }
}
// What a copy of root would hold: file count and bytes, stopping early (partial: true) after limitMs.
export async function estimateCopy(root,{skip=[],limitMs=8000}={}){
 const end=Date.now()+limitMs;let files=0,bytes=0,partial=false;
 for await(const e of walk(root,{skip})){if(e.kind==='file'){files++;bytes+=e.st.size;}if(Date.now()>end){partial=true;break;}}
 return {files,bytes,partial,big:bytes>BIG_COPY,limit:BIG_COPY};
}
// SHA-1 of a file's bytes.
export function sha1File(file){
 return new Promise((resolve,reject)=>{const h=createHash('sha1');const r=createReadStream(file);r.on('error',reject);r.on('data',c=>h.update(c));r.on('end',()=>resolve(h.digest('hex')));});
}
// Copies one file and hashes it in the same read.
function copyHashed(src,dst){
 return new Promise((resolve,reject)=>{
  const h=createHash('sha1'),r=createReadStream(src),w=createWriteStream(dst);let failed=false;
  const fail=e=>{if(failed)return;failed=true;r.destroy();w.destroy();reject(e);};
  r.on('error',fail);w.on('error',fail);r.on('data',c=>h.update(c));
  w.on('finish',()=>{if(!failed)resolve(h.digest('hex'));});r.pipe(w);
 });
}
// ---------- manifest ----------
// {root, createdAt, files: Map(rel → {size, mtimeMs, sha1})}. Written as JSON with one entry per line, streamed, so a
// folder of 100 000+ files never builds the whole text in memory.
async function writeManifest(file,{root,createdAt},files){
 await fs.mkdir(path.dirname(file),{recursive:true});
 const tmp=file+'.tmp',w=createWriteStream(tmp,{encoding:'utf8'});
 const put=async t=>{if(!w.write(t))await once(w,'drain');};
 await put(JSON.stringify({version:1,root,createdAt}).slice(0,-1)+',"files":[');
 let first=true;for(const [rel,m] of files){await put((first?'\n':',\n')+JSON.stringify([rel,m.size,m.mtimeMs,m.sha1]));first=false;}
 await put('\n]}\n');w.end();await once(w,'finish');
 await fs.rename(tmp,file);
}
export async function readManifest(file){
 const j=JSON.parse(await fs.readFile(file,'utf8'));
 return {root:j.root,createdAt:j.createdAt,files:new Map((j.files||[]).map(([rel,size,mtimeMs,sha1])=>[rel,{size,mtimeMs,sha1}]))};
}
// ---------- making a copy ----------
// Git is how a copy's changes are tracked: without it no copy is made.
export async function gitAvailable(){
 try{await gitRun(os.tmpdir(),['--version'],{timeout:15000});return true;}catch(e){return !/ENOENT|not found|not recognized/i.test(e.message);}
}
// Copies root into dir (which must not exist yet), with progress ({files, bytes}, at most every 400 ms) and cancel
// (signal). Returns the manifest's files and the files that could not be read.
async function copyTree(root,dir,{skip=[],signal,onProgress}){
 await fs.mkdir(path.dirname(dir),{recursive:true});await fs.mkdir(dir);
 const files=new Map(),skipped=[];let count=0,bytes=0,last=0;const pool=new Set();
 const tick=()=>{const t=Date.now();if(onProgress&&t-last>=400){last=t;onProgress({files:count,bytes});}};
 const run=async e=>{
  const dst=rel2abs(dir,e.rel);
  try{
   if(e.kind==='link'){const target=await fs.readlink(e.abs);const st=await fs.stat(e.abs).catch(()=>null);await fs.symlink(target,dst,st?.isDirectory()?'junction':'file').catch(()=>fs.symlink(target,dst));return;}
   const sha1=await copyHashed(e.abs,dst);
   if(!ci)await fs.chmod(dst,e.st.mode&0o777).catch(()=>{});
   files.set(e.rel,{size:e.st.size,mtimeMs:Math.round(e.st.mtimeMs),sha1});count++;bytes+=e.st.size;tick();
  }catch{await fs.rm(dst,{force:true}).catch(()=>{});skipped.push(e.rel);}
 };
 for await(const e of walk(root,{skip:[...skip,dir],signal})){
  if(signal?.aborted)throw abortError();
  if(e.error){skipped.push(e.rel);continue;}
  if(e.kind==='dir'){await fs.mkdir(rel2abs(dir,e.rel),{recursive:true});continue;}
  const p=run(e).finally(()=>pool.delete(p));pool.add(p);
  if(pool.size>=PARALLEL)await Promise.race(pool);
 }
 await Promise.all(pool);
 if(signal?.aborted)throw abortError();
 onProgress?.({files:count,bytes});
 return {files,skipped,count,bytes};
}
const GIT_USER=['-c','user.name=OMP Control Room','-c','user.email=omp-control-room@localhost'];
// The copy's repository settings: exact bytes (no CRLF conversion), no signing or hooks from the user's global config,
// and COPY_EXCLUDES ignored, so reinstalled dependencies and rebuilt output never show as changes.
async function initRepo(dir,branch){
 await gitRun(dir,['init','-q'],{timeout:60000});
 await gitRun(dir,['symbolic-ref','HEAD','refs/heads/'+branch]);
 const gitDir=path.join(dir,'.git'),slash=p=>p.replace(/\\/g,'/');
 for(const [k,v] of [['user.name','OMP Control Room'],['user.email','omp-control-room@localhost'],['core.autocrlf','false'],['core.safecrlf','false'],['commit.gpgsign','false'],['core.hooksPath',slash(path.join(gitDir,'hooks'))],['core.excludesFile',slash(path.join(gitDir,'info','exclude'))],['core.quotepath','false']])await gitRun(dir,['config',k,v]);
 await fs.mkdir(path.join(gitDir,'info'),{recursive:true});
 await fs.writeFile(path.join(gitDir,'info','exclude'),'# Left out of the folder copy (OMP Control Room)\n'+COPY_EXCLUDES.map(n=>n+'/').join('\n')+'\n'+EXCLUDED_PATHS.map(p=>'/'+p+'/').join('\n')+'\n');
}
// Makes the session's copy of root in dir with its private repository and the manifest; returns {baseSha, files, bytes,
// skipped}. Leaves nothing behind when it fails or is cancelled (the error then has aborted: true).
export async function addFolderCopy(root,dir,branch,{manifest,skip=[],signal,onProgress}={}){
 if(!await gitAvailable())throw error('Git is needed to track changes in a folder copy. Install Git and try again.',409);
 try{
  const {files,skipped,count,bytes}=await copyTree(root,dir,{skip,signal,onProgress});
  await initRepo(dir,branch);
  if(signal?.aborted)throw abortError();
  await gitRun(dir,['add','-A'],{timeout:10*60000});
  await gitRun(dir,[...GIT_USER,'commit','-q','--no-verify','--allow-empty','-m','Snapshot of '+root],{timeout:10*60000});
  const baseSha=(await gitRun(dir,['rev-parse','HEAD'])).trim();
  if(manifest)await writeManifest(manifest,{root,createdAt:new Date().toISOString()},files);
  return {baseSha,files:count,bytes,skipped};
 }catch(e){
  await discardFolder(dir).catch(()=>{});
  if(manifest)await fs.rm(manifest,{force:true}).catch(()=>{});
  if(e.aborted)throw e;
  throw error(`Could not copy ${root}: ${String(e.message).replace(/\.?$/,'.')}`,409);
 }
}
// Removes a session's copy, its manifest and its apply backups; false when Windows still holds the folder (attempts:
// git.mjs discardFolder).
export async function removeFolderCopy(s,dataDir,{attempts}={}){
 if(!await discardFolder(s.cwd,{attempts}))return false;
 await fs.rm(manifestFile(dataDir,s.id),{force:true}).catch(()=>{});
 await fs.rm(backupsDir(dataDir,s.id),{recursive:true,force:true}).catch(()=>{});
 return true;
}
// What the agent is told about its folder (claude-runner.mjs and runner.mjs append it to the system prompt).
export function copyPrompt(s){
 return `This session works in a copy of the folder ${s.copyOf||'the user chose'}, at ${s.cwd}. The original folder is not changed until the user applies the changes from OMP Control Room, so work only inside ${s.cwd}. Left out of the copy: ${COPY_EXCLUDES.join(', ')}, and whatever .gitignore lists. Install dependencies or rebuild in this folder when you need them (npm install, pip install, cargo build and the like); they stay out of the changes. The folder has its own git repository (branch ${s.branch}, starting from a snapshot commit) only to track the changes: committing there is fine, but do not create or switch branches.`;
}
// ---------- changes ----------
const isFile=p=>fs.lstat(p).then(st=>st.isFile(),()=>false);
const sameFile=async(a,b)=>{const [x,y]=await Promise.all([fs.stat(a).catch(()=>null),fs.stat(b).catch(()=>null)]);if(!x||!y||!x.isFile()||!y.isFile()||x.size!==y.size)return false;const [h1,h2]=await Promise.all([sha1File(a),sha1File(b)]);return h1===h2;};
// Whether the folder's file at rel is still what was copied (or still absent when the manifest has no entry).
async function rootUnchanged(root,rel,m){
 const st=await fs.lstat(rel2abs(root,rel)).catch(()=>null);
 if(!m)return !st;
 if(!st||!st.isFile()||st.size!==m.size)return false;
 if(Math.round(st.mtimeMs)===m.mtimeMs)return true;
 return (await sha1File(rel2abs(root,rel)).catch(()=>''))===m.sha1;
}
// The session's changes in its copy since the snapshot, as git sees them (its commits and uncommitted work, untracked
// files included): [{path, op}] with op create | modify | delete and '/'-separated paths.
async function copyDiff(s){
 const opt={timeout:120000,maxBuffer:256*1024*1024};
 const [diff,untracked]=await Promise.all([gitRun(s.cwd,['-c','core.quotepath=off','diff','--name-status','--no-renames','-z',s.baseSha,'--'],opt),gitRun(s.cwd,['-c','core.quotepath=off','ls-files','--others','--exclude-standard','-z'],opt)]);
 const out=new Map(),parts=diff.split('\0');
 for(let i=0;i+1<parts.length;i+=2){const st=parts[i][0],p=parts[i+1];if(!p)continue;out.set(p,st==='A'?'create':st==='D'?'delete':'modify');}
 for(const p of untracked.split('\0').filter(Boolean))out.set(p,out.get(p)==='delete'?'modify':'create');
 return [...out].map(([p,op])=>({path:p,op}));
}
// Each change still to apply: {path, op, conflict}. One the folder already matches (applied before, or made there the same
// way) is left out. conflict: the folder changed that file since it was copied (or now has a file the copy added).
export async function copyChanges(s,root,manifest){
 const list=await copyDiff(s),out=[];
 for(let i=0;i<list.length;i+=PARALLEL)out.push(...(await Promise.all(list.slice(i,i+PARALLEL).map(async c=>{
  const there=await fs.lstat(rel2abs(root,c.path)).catch(()=>null);
  if(c.op==='delete'?!there:there?.isFile()&&await sameFile(rel2abs(root,c.path),rel2abs(s.cwd,c.path)))return null;
  return {...c,conflict:!await rootUnchanged(root,c.path,manifest.files.get(c.path))};
 }))).filter(Boolean));
 return out.sort((a,b)=>b.conflict-a.conflict||a.path.localeCompare(b.path));
}
// Files the folder changed since the snapshot: [{path, op}], walking it with the same exclusions as the copy.
export async function rootChanges(root,manifest,{skip=[]}={}){
 const seen=new Set(),out=[];const pool=new Set();
 for await(const e of walk(root,{skip})){
  if(e.kind!=='file')continue;
  seen.add(e.rel);const m=manifest.files.get(e.rel);
  if(!m){out.push({path:e.rel,op:'create'});continue;}
  if(e.st.size===m.size&&Math.round(e.st.mtimeMs)===m.mtimeMs)continue;
  if(e.st.size!==m.size){out.push({path:e.rel,op:'modify'});continue;}
  const p=sha1File(e.abs).then(h=>{if(h!==m.sha1)out.push({path:e.rel,op:'modify'});},()=>{}).finally(()=>pool.delete(p));pool.add(p);
  if(pool.size>=PARALLEL)await Promise.race(pool);
 }
 await Promise.all(pool);
 for(const rel of manifest.files.keys())if(!seen.has(rel)&&!await fs.lstat(rel2abs(root,rel)).then(()=>true,()=>false))out.push({path:rel,op:'delete'});
 return out.sort((a,b)=>a.path.localeCompare(b.path));
}
async function fileEntry(file,sha1){const st=await fs.stat(file);return {size:st.size,mtimeMs:Math.round(st.mtimeMs),sha1:sha1||await sha1File(file)};}
const writeBack=(file,man)=>writeManifest(file,{root:man.root,createdAt:man.createdAt},man.files);
const reason=e=>['EPERM','EACCES','EBUSY'].includes(e.code)?'read-only or in use':String(e.message);
// Applies the copy's changes to the folder: every change in paths (all when omitted) that is not a conflict, and the
// conflicts named in overwrite with the copy's version. Each folder file overwritten or deleted is backed up first.
// Returns {applied, skipped (conflicts kept), failed: [{path, reason}], backup}.
export async function applyToFolder(s,{root,dataDir,paths,overwrite=[]}){
 const mf=manifestFile(dataDir,s.id),man=await readManifest(mf);
 const changes=await copyChanges(s,root,man),want=Array.isArray(paths)?new Set(paths):null,force=new Set(overwrite);
 const chosen=changes.filter(c=>!want||want.has(c.path));
 const todo=chosen.filter(c=>!c.conflict||force.has(c.path)),skipped=chosen.filter(c=>c.conflict&&!force.has(c.path)).map(c=>c.path);
 const stamp=new Date().toISOString().replace(/[:.]/g,'-'),dir=path.join(backupsDir(dataDir,s.id),stamp);
 const record=[],failed=[];
 for(const c of todo){
  const dst=rel2abs(root,c.path),src=rel2abs(s.cwd,c.path),prev=await fs.lstat(dst).catch(()=>null),entry=man.files.get(c.path)||null;
  try{
   if(prev&&!prev.isFile())throw Object.assign(new Error('the folder has a folder or link at this path'),{code:'EISDIR'});
   if(prev){const b=rel2abs(path.join(dir,'files'),c.path);await fs.mkdir(path.dirname(b),{recursive:true});await fs.copyFile(dst,b);}
   if(c.op==='delete'){if(prev)await fs.unlink(dst);man.files.delete(c.path);}
   else{await fs.mkdir(path.dirname(dst),{recursive:true});const sha=await sha1File(src);await fs.copyFile(src,dst);man.files.set(c.path,await fileEntry(dst,sha));}
   record.push({path:c.path,op:c.op,existed:!!prev,entry});
  }catch(e){failed.push({path:c.path,reason:reason(e)});}
 }
 if(record.length){await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'apply.json'),JSON.stringify({at:new Date().toISOString(),files:record}));await writeBack(mf,man);}
 else await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
 return {applied:record.length,skipped,failed,backup:record.length?stamp:null};
}
// The applies that can still be undone, oldest first.
export async function applyBackups(dataDir,id){
 return (await fs.readdir(backupsDir(dataDir,id)).catch(()=>[])).sort();
}
// Puts back what the last apply changed in the folder: overwritten and deleted files from its backup, files it created
// removed, and the manifest entries as they were before it.
export async function undoApply(s,{root,dataDir}){
 const stamps=await applyBackups(dataDir,s.id);if(!stamps.length)throw error('There is no apply to undo.',409);
 const dir=path.join(backupsDir(dataDir,s.id),stamps.at(-1)),mf=manifestFile(dataDir,s.id);
 const {files}=JSON.parse(await fs.readFile(path.join(dir,'apply.json'),'utf8')),man=await readManifest(mf),failed=[];let restored=0;
 for(const f of [...files].reverse()){
  const dst=rel2abs(root,f.path);
  try{
   if(f.existed){await fs.mkdir(path.dirname(dst),{recursive:true});await fs.copyFile(rel2abs(path.join(dir,'files'),f.path),dst);}
   else await fs.rm(dst,{force:true});
   // The restored file has a new mtime: its entry keeps the copied content's hash, so it reads as unchanged when equal.
   if(f.entry)man.files.set(f.path,f.existed&&await isFile(dst)?{...await fileEntry(dst),...((await sha1File(dst))===f.entry.sha1?{}:{sha1:f.entry.sha1,size:f.entry.size,mtimeMs:f.entry.mtimeMs})}:f.entry);
   else man.files.delete(f.path);
   restored++;
  }catch(e){failed.push({path:f.path,reason:reason(e)});}
 }
 await writeBack(mf,man);
 if(!failed.length)await fs.rm(dir,{recursive:true,force:true});
 return {restored,failed};
}
// Pulls into the copy what the folder changed since the snapshot and the session did not touch; files changed on both
// sides are listed as conflicts and left alone. The snapshot moves forward: the manifest takes the folder's new state and
// a new base commit (the old one plus the pulled files) keeps Changes showing only the session's own work. The pulled
// files are also committed on the session's branch, so its working tree shows no change it did not make.
export async function refreshFromFolder(s,{root,dataDir,skip=[]}){
 const mf=manifestFile(dataDir,s.id),man=await readManifest(mf);
 const mine=new Set((await copyDiff(s)).map(c=>c.path)),theirs=await rootChanges(root,man,{skip});
 const pulled=[],conflicts=[];
 for(const c of theirs){
  const src=rel2abs(root,c.path),dst=rel2abs(s.cwd,c.path);
  if(mine.has(c.path)){
   if(c.op==='delete'?!await fs.lstat(dst).then(()=>true,()=>false):await sameFile(src,dst)){if(c.op==='delete')man.files.delete(c.path);else man.files.set(c.path,await fileEntry(src));}
   else conflicts.push(c.path);
   continue;
  }
  try{
   if(c.op==='delete'){await fs.rm(dst,{force:true});man.files.delete(c.path);}
   else{await fs.mkdir(path.dirname(dst),{recursive:true});const sha=await sha1File(src);await fs.copyFile(src,dst);man.files.set(c.path,await fileEntry(src,sha));}
   pulled.push(c.path);
  }catch{conflicts.push(c.path);}
 }
 if(pulled.length){
  const list=path.join(s.cwd,'.git','omp-refresh-paths'),index=path.join(s.cwd,'.git','omp-base-index'),env={GIT_LITERAL_PATHSPECS:'1'},alt={...env,GIT_INDEX_FILE:index};
  const spec=['--pathspec-from-file='+list,'--pathspec-file-nul'];
  await fs.writeFile(list,pulled.join('\0')+'\0');
  try{
   // With no commit of the session's own yet, the branch's refresh commit is the new base itself.
   if((await gitRun(s.cwd,['rev-parse','HEAD']).catch(()=>'')).trim()===s.baseSha){
    await gitRun(s.cwd,['add','-A',...spec],{timeout:120000,env});
    await gitRun(s.cwd,[...GIT_USER,'commit','-q','--no-verify','-m','Refresh from '+root,...spec],{timeout:120000,env});
    s.baseSha=(await gitRun(s.cwd,['rev-parse','HEAD'])).trim();
    await writeBack(mf,man);return {pulled:pulled.length,conflicts};
   }
   // The new base: the old base's tree with the pulled files as they now are, built in a separate index.
   await gitRun(s.cwd,['read-tree',s.baseSha],{env:alt});
   await gitRun(s.cwd,['add','-A',...spec],{timeout:120000,env:alt});
   const tree=(await gitRun(s.cwd,['write-tree'],{env:alt})).trim();
   const base=(await gitRun(s.cwd,[...GIT_USER,'commit-tree',tree,'-p',s.baseSha,'-m',`Snapshot of ${root} (refreshed)`])).trim();
   await gitRun(s.cwd,['add','-A',...spec],{timeout:120000,env}).catch(()=>{});
   await gitRun(s.cwd,[...GIT_USER,'commit','-q','--no-verify','-m','Refresh from '+root,...spec],{timeout:120000,env}).catch(()=>{});
   s.baseSha=base;
  }finally{await fs.rm(list,{force:true}).catch(()=>{});await fs.rm(index,{force:true}).catch(()=>{});}
 }
 await writeBack(mf,man);
 return {pulled:pulled.length,conflicts};
}
// Status of a copy session for Finish copy and Disk space (workspaces.mjs worktreeStatus). Git never runs in the project
// folder. light: skip walking the folder for its own changes (Disk space measures many sessions).
export async function copyStatus(s,{root,dataDir,skip=[],light=false}){
 const dirHere=p=>fs.stat(p).then(st=>st.isDirectory(),()=>false);
 const here=await dirHere(s.cwd),rootHere=!!root&&await dirHere(root);
 const st={root,cwd:s.cwd,exists:here,rootExists:rootHere,branch:s.branch,mode:'copy',base:'',ahead:null,behind:null,commits:[],dirty:null,rootDirty:null,remote:'',upstream:'',changed:[],rootChanged:null,undo:0,counts:{create:0,modify:0,delete:0,conflict:0}};
 st.undo=(await applyBackups(dataDir,s.id)).length;
 if(s.copying){st.problem='The folder is still being copied.';return st;}
 if(s.copyFailed){st.problem=s.copyFailed;return st;}
 if(!here){st.problem=`The folder copy ${s.cwd} is gone, so its changes can\u2019t be read. Only removing the session is left.`;return st;}
 const man=await readManifest(manifestFile(dataDir,s.id)).catch(()=>null);
 if(!man||!s.baseSha){st.problem='The record of what was copied is missing, so the changes can\u2019t be compared with the folder. Open the copy to save its files elsewhere, or delete it.';return st;}
 if(!rootHere){st.problem=`${root} no longer exists (moved or deleted), so the changes can\u2019t be applied to it. Open the copy to save its files elsewhere, or delete it.`;return st;}
 try{st.changed=await copyChanges(s,root,man);}
 catch(e){if(e.status===504)throw e;st.problem=`Git could not read the folder copy ${s.cwd}, so its changes can\u2019t be listed.`;return st;}
 for(const c of st.changed){st.counts[c.op]++;if(c.conflict)st.counts.conflict++;}
 st.dirty=st.changed.length;
 if(!light)st.rootChanged=(await rootChanges(root,man,{skip}).catch(()=>null))?.length??null;
 return st;
}

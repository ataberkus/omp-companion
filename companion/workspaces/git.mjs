// Git for sessions and workspaces: git runs, diffs in OMP's line-numbered format, branch reads, worktree add/remove,
// and the Changes views (working tree, commits). Stateless: every function takes the folder it works on.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { exec, error, within } from '../core/util.mjs';
// A folder copy is the isolation for folders git cannot make a worktree of; its git work is in folder-copy.mjs.
export { addFolderCopy, removeFolderCopy } from './folder-copy.mjs';
// Every run sets core.longPaths for that run only (the user's config is untouched): without it Git for Windows cannot
// open paths past 260 characters, such as Gradle build/ output deep in a worktree, and `git clean` fails on them.
const BASE=['-c','core.longPaths=true'];
// Git runs in progress, so a folder about to be deleted can end the ones working in it (gitPids): `git -C` makes the
// folder git's working directory, which on Windows keeps it from being renamed away.
const running=new Set();
function run(cwd,args,opts){
 const p=exec('git',['-C',cwd,...BASE,...args],{windowsHide:true,...opts}),r={cwd,child:p.child};
 running.add(r);const done=()=>running.delete(r);p.then(done,done);
 return p;
}
// PIDs of the git runs working in dir or a folder inside it.
export const gitPids=dir=>[...running].filter(r=>within(r.cwd,dir)).map(r=>r.child?.pid).filter(Boolean);
export async function git(cwd,args){return (await run(cwd,args,{timeout:15000,maxBuffer:1024*1024})).stdout.trim();}
// Git runs for the Changes working-tree view and worktree finishing: errors carry git's own stderr.
export async function gitRun(cwd,args,{timeout=30000,maxBuffer=16*1024*1024,env}={}){try{return (await run(cwd,args,{timeout,maxBuffer,...(env?{env:{...process.env,...env}}:{})})).stdout;}catch(e){throw error(String(e.stderr||e.message).trim().split('\n').slice(-6).join('\n')||'git failed.',e.killed?504:400);}}
// `git diff` output in OMP's line-numbered diff format (" N|ctx" old N, "-N|old", "+N|new"; blank lines between hunks),
// so the dashboard renders it with the same diff view as edit-tool records. Paths are as git prints them (b/ side).
const unquoteGitPath=p=>/^".*"$/.test(p)?p.slice(1,-1).replace(/\\(["\\])/g,'$1').replace(/\\t/g,'\t').replace(/\\n/g,'\n'):p;
// A file's lines stop being formatted once its text is past perFile (only the first perFile characters are kept), and a
// file past the budget is read only up to its first hunk (path and op come before it): a regenerated lockfile or bundle
// formatted megabytes of lines it then dropped, on every Working tree reload.
export function gitDiffFiles(out,{budget=2*1024*1024,perFile=200*1024}={}){
 const files=[];
 for(const chunk of String(out||'').split(/^diff --git /m).slice(1)){
  // len: the length of body.join('\n').
  const lines=chunk.split('\n');let from='',to='',op='modify';const body=[];let len=-1,o=0,n=0,inHunk=false,binary=false;const omitted=budget<=0;
  for(let i=1;i<lines.length;i++){const l=lines[i];
   if(!inHunk){
    if(l.startsWith('new file mode'))op='create';else if(l.startsWith('deleted file mode'))op='delete';
    else if(l.startsWith('--- '))from=l.slice(4);else if(l.startsWith('+++ '))to=l.slice(4);
    else if(l.startsWith('Binary files '))binary=true;
   }
   const h=l.charCodeAt(0)===64&&l.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
   if(h){if(omitted)break;if(body.length){body.push('');len++;}o=+h[1];n=+h[2];inHunk=true;continue;}
   if(!inHunk||len>perFile)continue;
   const c=l.charCodeAt(0);let t;
   if(c===32){t=` ${o}|${l.slice(1)}`;o++;n++;}
   else if(c===45){t=`-${o}|${l.slice(1)}`;o++;}
   else if(c===43){t=`+${n}|${l.slice(1)}`;n++;}
   else continue;
   body.push(t);len+=t.length+1;
  }
  // Git ends ---/+++ paths that contain spaces with a tab.
  const side=to&&to!=='/dev/null'?to:from;let p=unquoteGitPath(side.replace(/\t$/,'')).replace(/^[ab]\//,'');
  if(!p){const m=lines[0].match(/^a\/(.*) b\/(.*)$/);p=m?m[2]:lines[0];}
  let diff=binary?'… (binary file)':body.join('\n');
  if(diff.length>perFile)diff=diff.slice(0,perFile)+'\n… (diff truncated)';
  if(budget<=0){files.push({path:p,op,diff:'… (diff omitted: too many changes)'});continue;}
  budget-=diff.length;files.push({path:p,op,diff});
 }
 return files;
}
// An untracked file as an all-added diff; binary or oversized files get a note instead of their bytes.
async function untrackedDiff(file,max=200*1024){
 const fh=await fs.open(file,'r');try{const {size}=await fh.stat();const buf=Buffer.alloc(Math.min(size,max));await fh.read(buf,0,buf.length,0);
  if(buf.includes(0))return '… (binary file)';
  const lines=buf.toString('utf8').replace(/\n$/,'').split('\n');return lines.map((l,i)=>`+${i+1}|${l}`).join('\n')+(size>max?'\n… (file truncated)':'');}
 finally{await fh.close();}
}
// The branch checked out in `dir` as `git branch --show-current` names it ('detached' for a detached HEAD, 'workspace'
// outside a repository), read from the repository's HEAD file. Dashboards ask for every project every 15 s, and starting
// git.exe for 30-odd projects at once stalled the event loop, and every OMP session in this process with it, for 150-250 ms
// each time. A HEAD that is neither a branch nor a commit (a reftable repository's placeholder, say) still asks git.
async function gitHead(dir){
 const is=(p,kind)=>fs.stat(p).then(st=>st[kind](),()=>false);
 for(let d=path.resolve(dir);;d=path.dirname(d)){
  const dotGit=path.join(d,'.git'),st=await fs.stat(dotGit).catch(()=>null);
  if(st?.isDirectory())return fs.readFile(path.join(dotGit,'HEAD'),'utf8');
  // A linked worktree's or a submodule's .git file names its git directory.
  if(st?.isFile()){const m=/^gitdir:(.+)$/m.exec(await fs.readFile(dotGit,'utf8'));return m?fs.readFile(path.join(path.resolve(d,m[1].trim()),'HEAD'),'utf8'):'';}
  if(await is(path.join(d,'HEAD'),'isFile')&&await is(path.join(d,'objects'),'isDirectory'))return fs.readFile(path.join(d,'HEAD'),'utf8');
  if(path.dirname(d)===d)return null;
 }
}
export const currentBranch=async dir=>{
 const head=await gitHead(dir).catch(()=>'');
 if(head===null)return 'workspace';
 const ref=/^ref: refs\/heads\/(.+?)\s*$/.exec(head);
 if(ref&&ref[1]!=='.invalid')return ref[1];
 if(/^[0-9a-f]{40}(?:[0-9a-f]{24})?\s*$/.test(head))return 'detached';
 try{return await git(dir,['branch','--show-current'])||'detached';}catch{return 'workspace';}
};
// Checking out a whole repo can outlast git()'s 15 s on Windows: the same 746-file checkout measured 1-20 s from run to run.
// A timeout kills only the git.exe wrapper, so git finished the worktree anyway while the session reported it as skipped.
const WORKTREE_TIMEOUT=10*60000;
// Errors are user-facing sentences: why this folder can't get a worktree, or git's own error. copyInstead marks the two
// refusals (not a repository, no commits yet) where the session gets a copy of the folder instead (folder-copy.mjs).
export async function addWorktree(root,wt,b){
 try{await gitRun(root,['rev-parse','--is-inside-work-tree'],{timeout:15000});}
 catch(e){throw /not a git repository/i.test(e.message)?Object.assign(error('this folder is not a Git repository.'),{copyInstead:true}):error(`git could not read this folder: ${e.message}`);}
 // Inside a work tree, HEAD fails to resolve only while the current branch is unborn.
 try{await gitRun(root,['rev-parse','--verify','--quiet','HEAD^{commit}'],{timeout:15000});}catch{throw Object.assign(error('the repository has no commits yet, and a worktree needs at least one.'),{copyInstead:true});}
 await fs.mkdir(path.dirname(wt),{recursive:true});
 try{await gitRun(root,['worktree','add','-q','-b',b,wt,'HEAD'],{timeout:WORKTREE_TIMEOUT});}
 catch(e){
  // Drop whatever got created (folder, git's record, branch) so a failed attempt leaves nothing behind.
  await removeWorktree({cwd:wt,branch:b},root).catch(()=>{});
  throw error(e.status===504?`git worktree add did not finish within ${WORKTREE_TIMEOUT/60000} minutes.`:`git worktree add failed: ${e.message.replace(/\.?$/,'.')}`);
 }
}
// Removes an isolated session's worktree folder and then its omp-web/ branch; false when Windows still holds the folder
// (the branch stays until the folder is gone). attempts: see discardFolder.
export async function removeWorktree(s,root,{attempts}={}){
 if(!await removeWorktreeFolder(s.cwd,root,{attempts}))return false;
 await git(root,['branch','-D',s.branch]).catch(()=>{});return true;
}
// Removes a worktree folder of the repository at root (git's record too), leaving every branch; false when Windows still holds it.
export async function removeWorktreeFolder(dir,root,{attempts}={}){
 if(!await discardFolder(dir,{attempts}))return false;
 await git(root,['worktree','prune']).catch(()=>{});return true;
}
// Deleting a worktree in place took minutes: git deletes file by file, 25k files of node_modules took it 29 s on Windows
// and a Rust target/ far longer, past the dashboard's 150 s wait, so the page reported a timeout while the delete went on.
// The folder is instead renamed into .deleting/ beside it, which is instant on one volume and fails, as deleting would,
// while a process still holds a file in it; its files are then deleted by a separate process that outlives the companion
// (purgeDeleted finishes what one left on the next start). False when Windows still holds the folder after `attempts`
// tries (20 by default, about 10 s in all).
const DELETING='.deleting';
export async function discardFolder(dir,{attempts=20}={}){
 const bin=path.join(path.dirname(dir),DELETING);
 await fs.mkdir(bin,{recursive:true}).catch(()=>{});
 const to=path.join(bin,`${path.basename(dir)}-${Date.now().toString(36)}`);
 for(let i=0;;i++){
  try{await fs.rename(dir,to);break;}
  catch(e){if(e.code==='ENOENT'&&!await fs.stat(dir).then(()=>true,()=>false))return true;if(i>=attempts-1)return false;await new Promise(r=>setTimeout(r,50*(i+1)));}
 }
 purge(to);return true;
}
// The companion's own runtime (Bun or Node) deletes the folder; its rmSync handles Windows paths past 260 characters.
function purge(dir){
 const c=spawn(process.execPath,['-e','require("fs").rmSync(process.env.OMP_PURGE_DIR,{recursive:true,force:true,maxRetries:10})'],{env:{...process.env,OMP_PURGE_DIR:dir},stdio:'ignore',windowsHide:true,detached:true});
 c.on('error',e=>console.error(`Could not delete ${dir}:`,e.message));c.unref();
}
// Deletes what discardFolder moved into parent's .deleting/ and the companion stopped before deleting.
export async function purgeDeleted(parent){
 const bin=path.join(parent,DELETING);
 for(const name of await fs.readdir(bin).catch(()=>[]))purge(path.join(bin,name));
}
// Changes › Working tree: the real `git diff` of the session's folder against the commit it started from (or HEAD),
// plus untracked files, in OMP's diff format with absolute paths.
export async function worktreeChanges(s,which){
 const cwd=s.cwd,q=['-c','core.quotepath=off'];
 try{await gitRun(cwd,['rev-parse','--is-inside-work-tree'],{timeout:10000});}catch{throw notGit();}
 let base='HEAD',label='HEAD';
 if(which==='start'&&s.baseSha){try{await gitRun(cwd,['cat-file','-e',s.baseSha+'^{commit}'],{timeout:10000});base=s.baseSha;label='session start';}catch{}}
 // No commit yet: compare with the empty tree, which shows staged files.
 if(base==='HEAD'&&!await gitRun(cwd,['rev-parse','--verify','HEAD'],{timeout:10000}).then(()=>true,()=>false)){base='4b825dc642cb6eb9a060e54bf8d69288fbee4904';label='empty repository';}
 const [diff,untracked]=await Promise.all([gitRun(cwd,[...q,'diff','--no-color','--no-ext-diff','--no-renames','--relative','--src-prefix=a/','--dst-prefix=b/','-U3',base,'--']),gitRun(cwd,[...q,'ls-files','--others','--exclude-standard','-z'])]);
 const files=gitDiffFiles(diff),extra=untracked.split('\0').filter(Boolean);let budget=2*1024*1024;
 for(const rel of extra.slice(0,200)){const d=budget>0?await untrackedDiff(path.join(cwd,rel)).catch(e=>`… (${e.code==='EISDIR'?'folder':'unreadable'})`):'… (diff omitted: too many changes)';budget-=d.length;files.push({path:rel,op:'create',diff:d});}
 return {cwd,base:label==='HEAD'?'HEAD':base.slice(0,12),baseLabel:label,untrackedOmitted:Math.max(0,extra.length-200),files:files.map(f=>({...f,path:path.join(cwd,f.path)}))};
}
const notGit=()=>error('This session’s folder is not a Git repository.',409);
// The repository root, spelled like the session folder (git's --show-toplevel resolves short names and symlinks).
async function gitTop(cwd){let prefix;try{prefix=(await gitRun(cwd,['rev-parse','--show-prefix'],{timeout:10000})).trim();}catch{throw notGit();}return path.resolve(cwd,...prefix.split('/').filter(Boolean).map(()=>'..'));}
// Changes › Commits: branch, upstream, ahead/behind and recent commits of the session's folder (its worktree when isolated).
// `session` marks commits made since the session started (baseSha..HEAD).
export async function gitLog(s,limit=50){
 const cwd=s.cwd,lines=o=>o.split('\n').filter(Boolean),opt={timeout:15000};
 const top=await gitTop(cwd);
 // One `status --porcelain=v2 --branch` instead of five git runs in three rounds: HEAD (branch.oid; '(initial)' while
 // unborn), the branch (branch.head; '(detached)'), the upstream with ahead/behind (branch.ab, printed only while the
 // upstream ref exists, as when @{u} resolves) and one line per changed path, as --porcelain prints. Should it fail (a
 // huge repository's timeout, a broken index), the separate reads still show the branch and commits, with dirty unknown
 // after a timeout and counted by `status --porcelain` otherwise (git before 2.11 has no v2).
 let slow=false;const st=await gitRun(cwd,['status','--porcelain=v2','--branch'],opt).then(o=>{const h={};let n=0;for(const l of lines(o)){if(l.startsWith('# ')){const i=l.indexOf(' ',2);h[l.slice(2,i)]=l.slice(i+1);}else n++;}return {h,n};},e=>{slow=e.status===504;return null;});
 let head,branch,upstream,dirty=null,ahead=0,behind=0,commits=[];
 if(st){const {h}=st,ab=/^\+(\d+) -(\d+)$/.exec(h['branch.ab']||'');
  head=/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(h['branch.oid']||'')?h['branch.oid']:'';branch=h['branch.head']==='(detached)'?'':h['branch.head']||'';
  upstream=head&&ab?h['branch.upstream']||'':'';if(upstream){ahead=+ab[1];behind=+ab[2];}dirty=st.n;}
 else{
  head=await gitRun(cwd,['rev-parse','--verify','HEAD'],{timeout:10000}).then(o=>o.trim(),()=>'');
  [branch,upstream,dirty]=await Promise.all([gitRun(cwd,['branch','--show-current'],opt).then(o=>o.trim(),()=>''),head?gitRun(cwd,['rev-parse','--abbrev-ref','--symbolic-full-name','@{u}'],opt).then(o=>o.trim(),()=>''):'',slow?null:gitRun(cwd,['status','--porcelain'],opt).then(o=>lines(o).length,()=>null)]);
  if(head&&upstream)[behind,ahead]=(await gitRun(cwd,['rev-list','--left-right','--count',`${upstream}...HEAD`],opt)).trim().split(/\s+/).map(Number);
 }
 if(head){
  const [mine,log]=await Promise.all([s.baseSha?gitRun(cwd,['rev-list',`${s.baseSha}..HEAD`],opt).then(o=>new Set(lines(o)),()=>new Set()):new Set(),gitRun(cwd,['log','--no-color',`--format=%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s`,'-n',String(limit),'HEAD'],opt)]);
  commits=lines(log).map(l=>{const [sha,short,author,date,parents,subject]=l.split('\x1f');return {sha,short,author,date,merge:parents.split(' ').length>1,subject,session:mine.has(sha)};});
 }
 return {cwd,top,branch,head:head.slice(0,12),upstream,ahead,behind,dirty,commits,limit};
}
// One commit's diff against its first parent (root commits: everything added), in OMP's diff format with absolute paths.
export async function gitCommit(s,sha){
 if(typeof sha!=='string'||!/^[0-9a-f]{4,64}$/i.test(sha))throw error('Choose a commit.');
 const cwd=s.cwd,top=await gitTop(cwd);
 try{await gitRun(cwd,['cat-file','-e',sha+'^{commit}'],{timeout:10000});}catch{throw error(`Commit ${sha.slice(0,12)} is not in this repository.`,404);}
 const [meta,diff]=await Promise.all([gitRun(cwd,['show','-s','--no-color','--format=%H%x1f%an%x1f%aI%x1f%B',sha],{timeout:15000}),gitRun(top,['-c','core.quotepath=off','show','--format=','--no-color','--no-ext-diff','--no-renames','-m','--first-parent','--src-prefix=a/','--dst-prefix=b/','-U3',sha,'--'],{timeout:30000})]);
 const [full,author,date,message]=meta.split('\x1f');
 return {cwd,top,sha:full.trim(),author,date,message:(message||'').trim(),files:gitDiffFiles(diff).map(f=>({...f,path:path.join(top,f.path)}))};
}

// Workspaces (projects) and the sessions in them: colours, branches, creating and discarding sessions, finishing
// isolated worktrees, overlapping edits, and the folder browser.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { exists, now, error, samePath, resolveDir } from './util.mjs';
import { importMessages } from './transcript.mjs';
import { git, gitRun, currentBranch, addWorktree, removeWorktree } from './git.mjs';
// Project colours: hues spread around the wheel at one lightness/chroma, readable on dark and light surfaces.
export const colors=['oklch(.74 .14 50)','oklch(.72 .13 265)','oklch(.74 .12 165)','oklch(.7 .15 310)','oklch(.78 .13 95)','oklch(.7 .14 20)','oklch(.74 .11 215)','oklch(.72 .15 135)','oklch(.7 .14 345)','oklch(.74 .1 240)'];
export const projectColor=v=>typeof v==='string'&&(/^#[0-9a-f]{6}$/i.test(v)||/^oklch\(\s*[\d.]+%?\s+[\d.]+\s+[\d.]+\s*\)$/.test(v))?v:null;
export function createWorkspaces(ctx){
 const {command,append,store,dataDir,activity,persist,scheduleSave,unreadEdits,runners,enhanceJobs,stopEnhance,dropDraft}=ctx;
 // Defined by modules created after this one: called through ctx once they exist.
 const listNativeSessions=(...args)=>ctx.listNativeSessions(...args);
 async function ensureProject(dir,name){
  let p=store.projects.find(p=>samePath(p.path,dir));if(p)return p;
  const branch=await currentBranch(dir);
  // The least-used colour, first in palette order on ties, so neighbours in the sidebar rarely share one.
  const used=c=>store.projects.filter(x=>x.color===c).length,color=colors.reduce((a,c)=>used(c)<used(a)?c:a,colors[0]);
  p={id:randomUUID(),name:String(name||'').trim().slice(0,80)||path.basename(dir)||dir,path:dir,description:'',branch,color};store.projects.push(p);activity(null,`Added project ${p.name}`);return p;
 }
 // The branch checked out in a project folder, read again from git: `git checkout` outside the panel changes it. Sessions
 // working directly in the folder (not in their own worktree) carry the same branch. True when anything changed.
 async function refreshBranch(p){
  if(!await exists(p.path))return false;
  const branch=await currentBranch(p.path);let changed=false;
  if(p.branch!==branch){p.branch=branch;changed=true;}
  for(const s of store.sessions)if(s.projectId===p.id&&!s.isolated&&s.branch!==branch){
   // A Claude Code session never changes branches (claude-runner.mjs GIT_GUARD_COMMAND): if the folder's branch changed
   // while one runs, say so once in it, in case the guard was got round or the change was made outside the panel.
   if(s.engine==='claude'&&runners.get(s.id)?.alive&&s.branch&&s._branchWarned!==branch){s._branchWarned=branch;append(s,'system',`The project folder’s branch changed from ${s.branch} to ${branch||'a detached HEAD'} while this Claude Code session was running. Panel sessions don’t create or switch branches; if you didn’t do this, switch back in a terminal with: git switch ${s.branch}`);scheduleSave(s);}
   s.branch=branch;changed=true;
  }
  return changed;
 }
 // At most every 15 s, from dashboard polls; never blocks the poll, and saves only when a branch changed.
 // A project whose last lookup has not settled is skipped: on an unreachable share or mount each round added more hung
 // fs calls until they filled the thread pool, which also serves saves, static files and the gzip of every reply.
 // close() awaits every lookup in flight of a project still listed and shown: a git child still sitting in a project folder
 // holds it open on Windows. A hung share's lookup keeps going after its workspace is hidden or removed, and close() stops
 // waiting for it once the next round runs, as when every round asked again.
 let branchesAt=0,branchRun=null;const branchLookups=new Map();
 function refreshBranches(){
  if(ctx.closing||Date.now()-branchesAt<15000)return;branchesAt=Date.now();
  const round=Promise.all(store.projects.filter(p=>!p.hidden&&!branchLookups.has(p.id)).map(p=>{const run=refreshBranch(p).catch(()=>false).finally(()=>branchLookups.delete(p.id));branchLookups.set(p.id,run);return run;}))
   .then(r=>{if(r.some(Boolean)&&!ctx.closing)scheduleSave([],true);});
  branchRun=Promise.all([round,...[...branchLookups].filter(([id])=>store.projects.some(p=>p.id===id&&!p.hidden)).map(([,run])=>run)]);
 }
 // Worktree folders being created: their session joins the store only once git is done, so the Tools page's storage scan
 // must not take them for orphans.
 const creatingWorktrees=new Set();
 async function createSession(p,{title,prompt='',isolate=false,model,provider,native=false,sessionFile,messages=[],selector,thinking,launch,draft=false}){
  const id=randomUUID();let cwd=p.path;let branch=p.branch;let isolated=isolate;const notes=[];
  if(isolate){const wt=path.join(dataDir,'worktrees',id);const b='omp-web/'+id.slice(0,8);creatingWorktrees.add(wt);
   try{await addWorktree(p.path,wt,b);cwd=wt;branch=b;}catch(e){isolated=false;creatingWorktrees.delete(wt);notes.push(`Worktree isolation skipped: ${e.message} Working directly in ${p.path}.`);}}
  // Commit the session started from: the Changes working-tree view can diff against it, so the agent's own commits show too.
  const baseSha=await git(cwd,['rev-parse','--verify','HEAD']).catch(()=>undefined);
  const s={id,projectId:p.id,title,prompt,status:prompt?'queued':'paused',model:String(model||'OMP default'),provider:String(provider||''),branch,cwd,isolated,native,sessionFile,createdAt:now(),updatedAt:now(),tokens:0,cost:0,messages,todos:[],...(baseSha?{baseSha}:{}),...(launch?{launch}:{}),...(draft?{draft:true}:{})};
  if(selector){const i=selector.indexOf('/');s.modelSelector=selector;s.provider=selector.slice(0,i);s.model=selector.slice(i+1);}if(thinking){s.thinkingChoice=thinking;s.thinking=thinking;}
  for(const n of notes)append(s,'system',n);store.sessions.unshift(s);creatingWorktrees.delete(cwd);activity(s,sessionFile?`Resumed ${title}`:`Started ${title}`,'running');
  if(prompt)await command(s,{type:'prompt',message:prompt});else await persist(s);return s;
 }
 const sent=s=>s.messages.some(m=>m.role==='user'||m.id?.startsWith('tool-bash-'))||!!s.queuedMessages?.length;
 // Removes an Enhance-created session nobody sent anything to: enhance job, OMP process (awaited), its empty
 // session file, and its isolated worktree and branch. A worktree Windows still holds stays recorded for next startup.
 async function discardDraft(s){
  if(!s.draft||sent(s))return {discarded:false};
  // OMP's transcript is the truth: after a crash mid first send, workspace.json can still say draft with no messages.
  const recorded=s.sessionFile?(await importMessages(s.sessionFile).catch(()=>[])).some(m=>m.role==='user'):false;
  if(recorded){delete s.draft;await persist(s);return {discarded:false};}
  await Promise.allSettled([...enhanceJobs.values()].filter(j=>j.sessionId===s.id).map(stopEnhance));
  await stopRunner(s);
  // rmdir (not rm -r) only succeeds on an empty folder, so OMP's other sessions for the same cwd are never touched.
  if(s.sessionFile){await fs.rm(s.sessionFile,{force:true}).catch(()=>{});await fs.rmdir(path.dirname(s.sessionFile)).catch(()=>{});}
  let removed=true;
  const root=store.projects.find(p=>p.id===s.projectId)?.path;
  if(s.isolated&&root&&s.branch?.startsWith('omp-web/')){removed=await removeWorktree(s,root);if(!removed)console.error(`Could not remove draft worktree ${s.cwd}; will retry on next start.`);}
  if(removed){const i=store.sessions.indexOf(s);if(i>=0)store.sessions.splice(i,1);store.archived=store.archived.filter(k=>k!=='s:'+s.id);store.pinned=store.pinned.filter(k=>k!=='s:'+s.id);dropDraft('session:'+s.id);}
  else s.hidden=true;
  await persist(s);return {discarded:true};
 }
 // Stops the session's OMP and waits until it has let go, so Windows releases its working directory.
 async function stopRunner(s){await runners.get(s.id)?.kill();}
 const worktreeRoot=s=>{const root=store.projects.find(p=>p.id===s.projectId)?.path;if(!s.isolated||!root||!s.branch?.startsWith('omp-web/'))throw error('Only sessions in their own worktree can be finished this way.',409);return root;};
 // What finishing an isolated session would do: the branch checked out in the project folder is the merge target.
 // When git cannot read the project folder or the worktree (moved repository, pruned record, lost .git), the unreadable
 // counts are null and problem says why in a sentence, so deleting can still be offered instead of git's "fatal: …".
 async function worktreeStatus(s){
  const root=worktreeRoot(s),lines=o=>o.split('\n').filter(Boolean),here=await exists(s.cwd);
  const st={root,cwd:s.cwd,exists:here,branch:s.branch,base:'',ahead:null,behind:null,commits:[],dirty:null,rootDirty:null,remote:'',upstream:''};
  const [base,rootDirty,remotes,dirty,upstream]=await Promise.all([gitRun(root,['branch','--show-current'],{timeout:10000}).then(o=>o.trim()),gitRun(root,['status','--porcelain','--untracked-files=no'],{timeout:15000}).then(o=>lines(o).length),gitRun(root,['remote'],{timeout:10000}).then(lines),
   here?gitRun(s.cwd,['status','--porcelain'],{timeout:15000}).then(o=>lines(o).length,e=>{if(e.status===504)throw e;return null;}):null,here?gitRun(s.cwd,['rev-parse','--abbrev-ref','--symbolic-full-name','@{u}'],{timeout:10000}).then(o=>o.trim(),()=>''):'']).catch(e=>{
   if(e.status===504)throw e;
   st.problem=/not a git repository/i.test(e.message)?`${root} is no longer a Git repository, so the worktree's commits and changes can't be read.`:`Git could not read ${root}, so the worktree's commits and changes can't be read.`;
   return [];
  });
  if(st.problem)return st;
  Object.assign(st,{base,rootDirty,dirty,upstream,remote:remotes.includes('origin')?'origin':remotes[0]||'',ahead:0,behind:0});
  if(here&&dirty===null)st.problem=`The worktree folder ${s.cwd} is no longer linked to the repository in ${root}, so its uncommitted changes can't be read.`;
  if(base){[st.behind,st.ahead]=(await gitRun(root,['rev-list','--left-right','--count',`${base}...${s.branch}`],{timeout:15000})).trim().split(/\s+/).map(Number);st.commits=lines(await gitRun(root,['log','--format=%h %s','-n','20',`${base}..${s.branch}`],{timeout:15000}));}
  return st;
 }
 // Merge (merge commit or fast-forward) / squash into the project's branch, rebase onto it, push it, or delete worktree and branch.
 // With commit, merge/squash first commit the worktree's uncommitted changes on its branch.
 // A failed merge or rebase is undone so neither folder is left mid-conflict.
 async function finishWorktree(s,action,{commit=false}={}){
  if(!['merge','squash','rebase','push','delete'].includes(action))throw error('Choose merge, squash, rebase, push or delete.');
  if(['running','queued'].includes(s.status)||s._task||s._bash)throw error('Wait for OMP to finish first.');
  // Deleting needs only the project folder and the branch name, so an unreadable repository or worktree cannot block it.
  if(action==='delete'){await deleteWorktree(s,worktreeRoot(s));return {action,deleted:true};}
  let st=await worktreeStatus(s);const {root,branch,base}=st;
  if(st.rootDirty===null)throw error(st.problem,409);
  if(['merge','squash','rebase'].includes(action)&&!base)throw error(`${root} is not on a branch (detached HEAD). Check out the branch to merge into first.`,409);
  if(action==='merge'||action==='squash'){
   if(st.rootDirty)throw error(`${root} has uncommitted changes. Commit or stash them before merging.`,409);
   if(commit&&st.exists&&st.dirty===null)throw error(st.problem,409);
   if(commit&&st.exists&&st.dirty){
    const head=(await gitRun(s.cwd,['branch','--show-current'],{timeout:10000})).trim();
    if(head!==branch)throw error(`The worktree has ${head||'a detached HEAD'} checked out, not ${branch}. Commit its changes by hand.`,409);
    try{await gitRun(s.cwd,['add','-A']);await gitRun(s.cwd,['commit','-m',s.title||`Work from ${branch}`]);}
    catch(e){throw error(`Committing the worktree failed: ${e.message}`,409);}
    activity(s,`Committed worktree changes on ${branch}`,'update');
    st=await worktreeStatus(s);
   }
   if(!st.ahead)throw error(`${branch} has no commits that ${base} lacks. Commit the work in the worktree first.`,409);
   try{if(action==='merge')await gitRun(root,['merge','--no-edit',branch]);else{await gitRun(root,['merge','--squash',branch]);await gitRun(root,['commit','-m',`${s.title}\n\nSquashed from ${branch}.`]);}}
   catch(e){await gitRun(root,action==='merge'?['merge','--abort']:['reset','--merge']).catch(()=>{});throw error(`Merge failed and was undone: ${e.message}`,409);}
   activity(s,`Merged ${branch} into ${base}${action==='squash'?' (squashed)':''}`,'done');
  }
  if(action==='rebase'){
   if(!st.exists)throw error('The worktree folder no longer exists.',409);
   if(st.dirty===null)throw error(st.problem,409);
   if(st.dirty)throw error('The worktree has uncommitted changes. Commit them before rebasing.',409);
   try{await gitRun(s.cwd,['rebase',base]);}catch(e){await gitRun(s.cwd,['rebase','--abort']).catch(()=>{});throw error(`Rebase failed and was undone: ${e.message}`,409);}
   activity(s,`Rebased ${branch} onto ${base}`,'update');
  }
  if(action==='push'){
   if(!st.remote)throw error('This repository has no remote to push to.',409);
   await gitRun(st.exists&&st.dirty!==null?s.cwd:root,['push','-u',st.remote,branch],{timeout:120000,env:{GIT_TERMINAL_PROMPT:'0'}});
   activity(s,`Pushed ${branch} to ${st.remote}`,'update');
  }
  await persist(s);return {action,...await worktreeStatus(s)};
 }
 // Stops the session's OMP, removes its worktree folder and omp-web/ branch, and takes the session off the panel; its OMP
 // transcript stays in history. Callers have checked it is idle and isolated (finishWorktree, the Tools page's storage cleanup).
 async function deleteWorktree(s,root){
  await stopRunner(s);
  if(!await removeWorktree(s,root))throw error('Windows still holds the worktree folder. Close programs using it and try again.',409);
  s.hidden=true;s.status='done';s.worktreeRemoved=now();dropDraft('session:'+s.id);
  activity(s,`Deleted worktree and branch ${s.branch}`,'done');await persist(s);
 }
 // Files edited (edit/write tool records) by two active sessions that share a folder rather than separate worktrees.
 // Set as _overlaps on both sessions before each /api/state reply. A transcript nothing has read yet contributes the
 // records store.mjs noted at startup (unreadEdits) instead of being read here. Resolving every record and comparing
 // every pair on each poll cost 2-15 ms with 50-150 sessions in review: resolved keys are kept per tool.files array
 // (redone when the session's cwd or the array's length changes) and only pairs sharing a file are compared. So tool.files
 // arrays and their {path} records are replaced whole, never edited in place (as runner.mjs, transcript.mjs and store.mjs
 // do), or the kept keys go stale.
 const resolvedFiles=new WeakMap();
 function markOverlaps(){
  const key=p=>process.platform==='win32'?p.toLowerCase():p;
  const active=store.sessions.filter(s=>!s.hidden&&!s.isolated&&['running','queued','review'].includes(s.status)).map(s=>{const files=new Map(),kept=unreadEdits(s);
   const add=list=>{if(!Array.isArray(list)){for(const f of list)if(typeof f?.path==='string'&&f.path){const abs=path.resolve(s.cwd,f.path);files.set(key(abs),abs);}return;}
    let c=resolvedFiles.get(list);if(!c||c.cwd!==s.cwd||c.n!==list.length){c={cwd:s.cwd,n:list.length,keys:[]};for(const f of list)if(typeof f?.path==='string'&&f.path){const abs=path.resolve(s.cwd,f.path);c.keys.push(key(abs),abs);}resolvedFiles.set(list,c);}
    for(let i=0;i<c.keys.length;i+=2)files.set(c.keys[i],c.keys[i+1]);};
   if(kept)add(kept);else for(const m of s.messages||[]){const list=m.tool?.files;if(list)add(list);}return {s,files};});
  for(const s of store.sessions)delete s._overlaps;
  // Each file's holders (ascending indexes into active), then each session's later partners: pairs in the order the
  // i<j loop over all of them visited them, so every _overlaps list keeps its order.
  const holders=new Map();active.forEach(({files},i)=>{for(const k of files.keys()){const h=holders.get(k);if(h)h.push(i);else holders.set(k,[i]);}});
  const partners=active.map(()=>new Set());for(const h of holders.values())if(h.length>1)for(let x=0;x<h.length;x++)for(let y=x+1;y<h.length;y++)partners[h[x]].add(h[y]);
  for(let i=0;i<active.length;i++)for(const j of [...partners[i]].sort((x,y)=>x-y)){
   const a=active[i],b=active[j],shared=[...a.files.keys()].filter(k=>b.files.has(k)).map(k=>a.files.get(k));
   (a.s._overlaps??=[]).push({id:b.s.id,title:b.s.title,files:shared.slice(0,20),count:shared.length});(b.s._overlaps??=[]).push({id:a.s.id,title:a.s.title,files:shared.slice(0,20),count:shared.length});
  }
 }
 const SKIP_DIRS=new Set(['.git','node_modules','.build','DerivedData','target','$RECYCLE.BIN','System Volume Information']);
 async function browse(value,{includeFiles=false}={}){
  if(!value){
   const roots=[];const add=async(p,label)=>{if(p&&!roots.some(r=>samePath(r.path,p))&&await exists(p))roots.push({path:p,name:label||path.basename(p)||p});};
   await add(os.homedir(),'Home');for(const d of ['Documents/GitHub','Documents','Desktop','projects','code','src'])await add(path.join(os.homedir(),d));
   if(process.platform==='win32')for(const l of 'CDEFGHIJ')await add(l+':\\',l+':');else await add('/','/');
   // Registered workspaces first (most recently used first), then folders from OMP's history. Worktrees the panel made for
   // isolated sessions are not folders anyone picks; their sessions belong to the project they were made from.
   const wtRoot=path.join(dataDir,'worktrees'),inWorktrees=p=>{const r=path.relative(wtRoot,p);return r===''||(!!r&&!r.startsWith('..')&&!path.isAbsolute(r));};
   // A project's recency is the newest of its panel sessions and any native OMP session in its folder: one continued in a
   // terminal (a fresh native updatedAt) must not be shadowed by an older store time. Native sessions are listed once here.
   const native=await listNativeSessions(120);
   const nativeAt=p=>native.reduce((a,s)=>s.cwd&&samePath(s.cwd,p.path)&&s.updatedAt>a?s.updatedAt:a,'');
   const lastUse=p=>{const b=store.sessions.filter(s=>s.projectId===p.id).reduce((a,s)=>s.updatedAt>a?s.updatedAt:a,'');const n=nativeAt(p);return n>b?n:b;};
   const recent=[];const addRecent=async(p,name,lastUsed,projectId)=>{if(p&&!inWorktrees(p)&&!recent.some(r=>samePath(r.path,p))&&await exists(p))recent.push({path:p,name:name||path.basename(p)||p,lastUsed,...(projectId?{project:projectId}:{})});};
   for(const p of store.projects.filter(p=>!p.hidden).map(p=>({p,at:lastUse(p)})).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,8).map(x=>x.p))await addRecent(p.path,p.name,lastUse(p)||undefined,p.id);
   for(const s of native){if(recent.length>=12)break;await addRecent(s.cwd,'',s.updatedAt);}
   return {path:'',parent:null,roots,recent,dirs:[]};
  }
  const dir=await resolveDir(value);const entries=await fs.readdir(dir,{withFileTypes:true}).catch(e=>{throw error(`Cannot read directory: ${e.message}`);});
  const dirs=entries.filter(e=>e.isDirectory()&&!e.name.startsWith('.')&&!SKIP_DIRS.has(e.name)).map(e=>({name:e.name,path:path.join(dir,e.name)})).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:'base'})).slice(0,1000);
  const parent=path.dirname(dir);const out={path:dir,parent:parent===dir?null:parent,isGit:await exists(path.join(dir,'.git')),project:store.projects.find(p=>samePath(p.path,dir))?.id,dirs};
  if(includeFiles)out.files=entries.filter(e=>e.isFile()&&!e.name.startsWith('.')).map(e=>({name:e.name,path:path.join(dir,e.name)})).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:'base'})).slice(0,1000);
  return out;
 }
 async function searchFiles(value,query='',limit=200){
  const dir=await resolveDir(value),q=String(query||'').trim().toLowerCase(),terms=q.split(/\s+/).filter(Boolean),allowDot=q.startsWith('.');
  const cap=Math.min(500,Math.max(1,Number.isFinite(limit)?Math.round(limit):200));
  const maxVisited=6000,maxDepth=8,files=[];let visited=0,truncated=false;
  const queue=[{abs:dir,rel:'',depth:0}];
  while(queue.length&&visited<maxVisited){
   const cur=queue.shift();
   const entries=await fs.readdir(cur.abs,{withFileTypes:true}).catch(()=>[]);
   for(const e of entries){
    if(++visited>maxVisited){truncated=true;break;}
    if(!allowDot&&e.name.startsWith('.'))continue;
    if(e.isDirectory()){if(!SKIP_DIRS.has(e.name)&&cur.depth<maxDepth)queue.push({abs:path.join(cur.abs,e.name),rel:cur.rel?`${cur.rel}/${e.name}`:e.name,depth:cur.depth+1});continue;}
    if(!e.isFile())continue;
    const rel=cur.rel?`${cur.rel}/${e.name}`:e.name,low=rel.toLowerCase();
    if(!terms.length||terms.every(t=>low.includes(t)))files.push({name:e.name,rel,path:path.join(cur.abs,e.name)});
   }
  }
  files.sort((a,b)=>{
   if(q){const am=a.name.toLowerCase().startsWith(q)?0:a.rel.toLowerCase().includes(q)?1:2;const bm=b.name.toLowerCase().startsWith(q)?0:b.rel.toLowerCase().includes(q)?1:2;if(am!==bm)return am-bm;}
   return a.rel.length-b.rel.length||a.rel.localeCompare(b.rel,undefined,{sensitivity:'base'});
  });
  return {path:dir,files:files.slice(0,cap),truncated:truncated||files.length>cap};
 }
 return {sent,browse,searchFiles,discardDraft,worktreeStatus,finishWorktree,deleteWorktree,creatingWorktrees,ensureProject,refreshBranch,refreshBranches,createSession,markOverlaps,get branchRun(){return branchRun;}};
}

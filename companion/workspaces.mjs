// Workspaces (projects) and the sessions in them: colours, branches, creating and discarding sessions, finishing
// isolated worktrees, overlapping edits, and the folder browser.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { exists, now, error, samePath, resolveDir } from './util.mjs';
import { importMessages } from './transcript.mjs';
import { git, gitRun, currentBranch, addWorktree, removeWorktree, addFolderCopy, removeFolderCopy } from './git.mjs';
import { isCopy, copyStatus, applyToFolder, undoApply, refreshFromFolder, estimateCopy, manifestFile, fmtBytes, shortList, COPY_EXCLUDES } from './folder-copy.mjs';
import { openWithOs } from './system.mjs';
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
   if((s.engine==='claude'||s.engine==='agy'||s.engine==='codex')&&runners.get(s.id)?.alive&&s.branch&&s._branchWarned!==branch){s._branchWarned=branch;const name=s.engine==='claude'?'Claude Code':s.engine==='codex'?'Codex CLI':'Antigravity CLI';append(s,'system',`The project folder’s branch changed from ${s.branch} to ${branch||'a detached HEAD'} while this ${name} session was running. Panel sessions don’t create or switch branches; if you didn’t do this, switch back in a terminal with: git switch ${s.branch}`);scheduleSave(s);}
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
 // An isolated session gets a git worktree (s.isolation 'worktree'; sessions saved before the field have none and are
 // worktrees) or, for a folder git cannot make one of (not a repository, no commits yet), a copy of the folder ('copy',
 // folder-copy.mjs) in the same place, <dataDir>/worktrees/<id>, on a branch of the same name in its own repository.
 // A failed copy never falls back to the folder itself: keeping it untouched is the point of asking for isolation.
 // Isolation is opt-in only: anything but isolate === true (missing, false, a string from an older client) makes none,
 // and the session works in the project folder on its current branch.
 async function createSession(p,{title,prompt='',isolate=false,model,provider,native=false,sessionFile,messages=[],selector,thinking,launch,draft=false}){
  const id=randomUUID();let cwd=p.path;let branch=p.branch;let isolation;const notes=[];
  if(isolate===true){const wt=path.join(dataDir,'worktrees',id);const b='omp-web/'+id.slice(0,8);creatingWorktrees.add(wt);
   try{await addWorktree(p.path,wt,b);isolation='worktree';}
   catch(e){
    if(!e.copyInstead)notes.push(`No git worktree could be made (${e.message.replace(/\.$/,'')}), so this session works in a copy of the folder instead.`);
    isolation='copy';
   }
   cwd=wt;branch=b;}
  // Commit the session started from: the Changes working-tree view can diff against it, so the agent's own commits show too.
  // A copy's snapshot commit is made once the copy is done.
  const baseSha=isolation==='copy'?undefined:await git(cwd,['rev-parse','--verify','HEAD']).catch(()=>undefined);
  const at=now(),s={id,projectId:p.id,title,prompt,status:prompt?'queued':'paused',model:String(model||'OMP default'),provider:String(provider||''),branch,cwd,isolated:!!isolation,...(isolation?{isolation}:{}),native,sessionFile,createdAt:at,updatedAt:at,activeAt:at,tokens:0,cost:0,messages,todos:[],...(baseSha?{baseSha}:{}),...(launch?{launch}:{}),...(draft?{draft:true}:{})};
  if(isolation==='copy'){s.copyOf=p.path;s.copying={files:0,bytes:0};s._task='Copying the folder…';if(prompt)s.status='paused';}
  if(selector){const i=selector.indexOf('/');s.modelSelector=selector;s.provider=selector.slice(0,i);s.model=selector.slice(i+1);}if(thinking){s.thinkingChoice=thinking;s.thinking=thinking;}
  for(const n of notes)append(s,'system',n);store.sessions.unshift(s);
  if(isolation==='copy')return startCopy(s,p,prompt);
  creatingWorktrees.delete(cwd);activity(s,sessionFile?`Resumed ${title}`:`Started ${title}`,'running');
  if(prompt)await command(s,{type:'prompt',message:prompt});else await persist(s);return s;
 }
 // Folder copies being made: session id → {ac (AbortController), done (resolves {ok, r} or {ok: false, e}), after (what
 // to run once it is ready: the prompts sent meanwhile, session-command.mjs)}.
 const copyJobs=new Map();
 // How long creating a session waits for its folder copy: a small folder is ready (or has failed, answered with 409 and no
 // session left) before the reply; a bigger one goes on in the background with its progress as the session's task.
 const COPY_WAIT=20000;
 async function startCopy(s,p,prompt){
  const ac=new AbortController(),job={ac,after:[]};copyJobs.set(s.id,job);
  activity(s,`Copying ${p.name} for ${s.title}`,'running');await persist(s);
  const onProgress=({files,bytes})=>{if(!s.copying)return;s.copying={files,bytes};s._task=`Copying ${files.toLocaleString('en-US')} ${files===1?'file':'files'} · ${fmtBytes(bytes)}`;scheduleSave(s);};
  job.done=addFolderCopy(p.path,s.cwd,s.branch,{manifest:manifestFile(dataDir,s.id),skip:[dataDir],signal:ac.signal,onProgress})
   .then(r=>({ok:true,r}),e=>({ok:false,e})).finally(()=>creatingWorktrees.delete(s.cwd));
  if(prompt)job.after.push(()=>command(s,{type:'prompt',message:prompt}));
  let timer;const first=await Promise.race([job.done,new Promise(r=>{timer=setTimeout(r,COPY_WAIT,null);})]);clearTimeout(timer);
  if(first){await copySettled(s,p,job,first,true);return s;}
  job.done.then(res=>copySettled(s,p,job,res,false)).catch(e=>console.error('Folder copy follow-up failed:',e.message));
  return s;
 }
 // The copy is ready, failed or was cancelled. inline: the request that created the session still waits, and gets the error.
 async function copySettled(s,p,job,res,inline){
  if(copyJobs.get(s.id)===job)copyJobs.delete(s.id);
  delete s.copying;delete s._task;
  if(res.ok){
   const {r}=res;s.baseSha=r.baseSha;
   append(s,'system',`This session works in a copy of ${p.path} (${r.files.toLocaleString('en-US')} ${r.files===1?'file':'files'}, ${fmtBytes(r.bytes)}) at ${s.cwd}, so the folder itself stays as it is. Left out of the copy: ${COPY_EXCLUDES.join(', ')} and whatever .gitignore lists; ${s.engine==='claude'?'Claude Code':s.engine==='agy'?'Antigravity CLI':'the agent'} can reinstall dependencies there. Changes shows every edit. When done, Finish copy (⋯ menu) applies the changes to the folder, listing any file the folder changed meanwhile, and discards the copy. Finish without applying removes the copy without changes.`);
   if(r.skipped.length)append(s,'system',`Skipped ${r.skipped.length} ${r.skipped.length===1?'file':'files'} that could not be read (locked, or no permission): ${shortList(r.skipped)}.`);
   activity(s,`Copied ${p.name} for ${s.title}: ${r.files} files, ${fmtBytes(r.bytes)}`,'update');
   await persist(s);
   for(const run of job.after.splice(0))await (inline?run():ctx.lock(s.id,run)).catch(e=>{append(s,'system',`Could not send the message: ${e.message}`);scheduleSave(s);});
   return;
  }
  const e=res.e;
  if(e.aborted||inline){await dropSession(s);if(e.aborted)activity(s,`Cancelled copying ${p.name}`,'done');if(inline)throw e.aborted?error('Copying the folder was cancelled.',409):e;return;}
  s.status='error';s.copyFailed=e.message;s.error=e.message;
  append(s,'system',`${e.message} The folder itself was not changed. Delete this session and start a new one to try again.`);
  activity(s,`Could not copy ${p.name}`,'error');await persist(s);
 }
 // Takes a session off the panel and out of the store (a cancelled or failed copy, a discarded draft).
 async function dropSession(s){
  const i=store.sessions.indexOf(s);if(i>=0)store.sessions.splice(i,1);
  store.archived=store.archived.filter(k=>k!=='s:'+s.id);store.pinned=store.pinned.filter(k=>k!=='s:'+s.id);dropDraft('session:'+s.id);
  await persist(s);
 }
 // Cancel on a session still being copied: stops the copy, removes what was copied and the session.
 async function cancelCopy(s){
  const job=copyJobs.get(s.id);if(!job||!s.copying)throw error('This session is not being copied.',409);
  job.ac.abort();await job.done;await dropSession(s);return {cancelled:true};
 }
 // A prompt sent to a session whose copy is not ready yet runs once it is (copySettled). False when nothing is copying.
 function afterCopy(s,run){const job=copyJobs.get(s.id);if(!job||!s.copying)return false;job.after.push(run);return true;}
 // At startup: a copy the companion was making when it stopped is incomplete. It is removed and the session says so.
 async function recoverCopies(){
  for(const s of store.sessions.filter(x=>x.copying)){
   delete s.copying;await removeFolderCopy(s,dataDir).catch(()=>false);
   s.status='error';s.copyFailed='The companion stopped while the folder was being copied, so the unfinished copy was removed. The folder itself was not changed. Delete this session and start a new one to try again.';s.error=s.copyFailed;
   append(s,'system',s.copyFailed);await persist(s);
  }
 }
 // What copying a folder would take, for New session's warning before a copy past 1 GB.
 async function copyEstimate(value){return estimateCopy(await resolveDir(value),{skip:[dataDir]});}
 const sent=s=>s.messages.some(m=>m.role==='user'||m.id?.startsWith('tool-bash-'))||!!s.queuedMessages?.length;
 // OMP's transcript is the truth: after a crash mid first send, workspace.json can still say draft with no messages.
 // Such a session was sent, so it stops being a draft (at startup, and before a discard). True when it did.
 async function draftSent(s){
  const recorded=s.sessionFile?(await importMessages(s.sessionFile).catch(()=>[])).some(m=>m.role==='user'):false;
  if(recorded){delete s.draft;await persist(s);}
  return recorded;
 }
 // Removes an Enhance-created session nobody sent anything to, on an explicit Discard draft only (a draft session
 // otherwise stays, across leaving it, closed tabs and restarts): enhance job, OMP process (awaited), its empty
 // session file, and its isolated worktree and branch. A worktree Windows still holds stays recorded for next startup.
 async function discardDraft(s){
  if(!s.draft||sent(s))return {discarded:false};
  if(await draftSent(s))return {discarded:false};
  await Promise.allSettled([...enhanceJobs.values()].filter(j=>j.sessionId===s.id).map(stopEnhance));
  await stopRunner(s);
  // rmdir (not rm -r) only succeeds on an empty folder, so OMP's other sessions for the same cwd are never touched.
  if(s.sessionFile){await fs.rm(s.sessionFile,{force:true}).catch(()=>{});await fs.rmdir(path.dirname(s.sessionFile)).catch(()=>{});}
  let removed=true;
  const root=store.projects.find(p=>p.id===s.projectId)?.path;
  if(isCopy(s)){
   const job=copyJobs.get(s.id);if(job){job.ac.abort();await job.done;}
   removed=await removeFolderCopy(s,dataDir);if(!removed)console.error(`Could not remove draft folder copy ${s.cwd}; will retry on next start.`);
  }
  else if(s.isolated&&root&&s.branch?.startsWith('omp-web/')){removed=await removeWorktree(s,root);if(!removed)console.error(`Could not remove draft worktree ${s.cwd}; will retry on next start.`);}
  if(removed){await dropSession(s);return {discarded:true};}
  // Discarded, with its folder still to remove: hidden, and marked so the next start finishes the removal.
  s.hidden=true;s.discarding=true;dropDraft('session:'+s.id);
  await persist(s);return {discarded:true};
 }
 // Stops the session's OMP and waits until it has let go, so Windows releases its working directory.
 async function stopRunner(s){await runners.get(s.id)?.kill();}
 const worktreeRoot=s=>{const root=store.projects.find(p=>p.id===s.projectId)?.path;if(!s.isolated||!root||!(isCopy(s)||s.branch?.startsWith('omp-web/')))throw error('Only sessions in their own worktree or folder copy can be finished this way.',409);return root;};
 // What finishing an isolated session would do: the branch checked out in the project folder is the merge target.
 // When git cannot read the project folder or the worktree (moved repository, pruned record, lost .git), the unreadable
 // counts are null and problem says why in a sentence, so deleting can still be offered instead of git's "fatal: …".
 // A folder copy's status comes from folder-copy.mjs copyStatus, which runs git only in the copy (light: Disk space's scan).
 async function worktreeStatus(s,{light=false}={}){
  if(isCopy(s))return copyStatus(s,{root:worktreeRoot(s),dataDir,skip:[dataDir],light});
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
 async function finishWorktree(s,action,{commit=false,paths,overwrite}={}){
  if(isCopy(s))return finishCopy(s,action,{paths,overwrite});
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
 // Finish copy: apply (all changes, or those in paths; conflicts only when named in overwrite), apply-delete (then delete
 // the copy, unless a file could not be written), refresh (pull what the folder changed and the session did not), undo-apply
 // (the last apply), reveal (open the copy's folder, to save its files elsewhere) or delete. Git never runs in the folder.
 const pathList=(v,what)=>{if(v===undefined)return undefined;if(!Array.isArray(v)||v.length>200000||v.some(x=>typeof x!=='string'||!x||x.length>4096))throw error(`${what} must be a list of paths.`);return v;};
 async function finishCopy(s,action,{paths,overwrite}){
  if(['merge','squash','rebase','push'].includes(action))throw error('This session works in a folder copy, not a git worktree.',409);
  if(!['apply','apply-delete','refresh','delete','undo-apply','reveal'].includes(action))throw error('Choose apply, refresh or delete.');
  if(action==='reveal'){if(!await exists(s.cwd))throw error('The folder copy no longer exists.',409);await (ctx.options?.openExternal||openWithOs)(s.cwd);return {action,opened:s.cwd};}
  if(s.copying)throw error('Wait for the folder copy to finish.',409);
  if(['running','queued'].includes(s.status)||s._task||s._bash)throw error('Wait for OMP to finish first.');
  const root=worktreeRoot(s);
  if(action==='delete'){await deleteWorktree(s,root);return {action,deleted:true};}
  const st=await copyStatus(s,{root,dataDir,light:true});
  if(st.problem)throw error(st.problem,409);
  let result;
  if(action==='apply'||action==='apply-delete'){
   result=await applyToFolder(s,{root,dataDir,paths:pathList(paths,'paths'),overwrite:pathList(overwrite,'overwrite')||[]});
   if(result.applied)activity(s,`Applied ${result.applied} ${result.applied===1?'change':'changes'} to ${root}`,'update');
   if(action==='apply-delete'&&!result.failed.length){await deleteWorktree(s,root);return {action,result,deleted:true};}
  }
  else if(action==='undo-apply'){result=await undoApply(s,{root,dataDir});activity(s,`Undid the last apply to ${root} (${result.restored} ${result.restored===1?'file':'files'})`,'update');}
  else{result=await refreshFromFolder(s,{root,dataDir,skip:[dataDir]});activity(s,`Refreshed the copy from ${root}: ${result.pulled} ${result.pulled===1?'file':'files'} pulled`,'update');}
  await persist(s);return {action,result,...await worktreeStatus(s)};
 }
 // Stops the session's OMP, removes its worktree folder and omp-web/ branch (a folder copy: the copy, its manifest and apply
 // backups; nothing runs in the project folder), and takes the session off the panel; its OMP transcript stays in history.
 // Callers have checked it is idle and isolated (finishWorktree, the Tools page's storage cleanup).
 async function deleteWorktree(s,root){
  await stopRunner(s);
  if(isCopy(s)){if(!await removeFolderCopy(s,dataDir))throw error('Windows still holds the folder copy. Close programs using it and try again.',409);}
  else if(!await removeWorktree(s,root))throw error('Windows still holds the worktree folder. Close programs using it and try again.',409);
  s.hidden=true;s.status='done';s.worktreeRemoved=now();dropDraft('session:'+s.id);
  activity(s,isCopy(s)?`Deleted the folder copy of ${s.copyOf||root}`:`Deleted worktree and branch ${s.branch}`,'done');await persist(s);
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
  const parent=path.dirname(dir);const out={path:dir,parent:parent===dir?null:parent,isGit:await exists(path.join(dir,'.git')),isolation:await isolationFor(dir),project:store.projects.find(p=>samePath(p.path,dir))?.id,dirs};
  if(includeFiles)out.files=entries.filter(e=>e.isFile()&&!e.name.startsWith('.')).map(e=>({name:e.name,path:path.join(dir,e.name)})).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:'base'})).slice(0,1000);
  return out;
 }
 // How New session's "Work isolated" would isolate a folder: a git worktree when it is in a repository with a commit, else a
 // copy (workspaces createSession). HEAD is read from the repository's files first, so a folder outside git runs no git.
 async function isolationFor(dir){
  if(await currentBranch(dir)==='workspace')return 'copy';
  return gitRun(dir,['rev-parse','--verify','--quiet','HEAD^{commit}'],{timeout:10000}).then(()=>'worktree',()=>'copy');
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
 return {sent,browse,searchFiles,discardDraft,draftSent,worktreeStatus,finishWorktree,deleteWorktree,creatingWorktrees,cancelCopy,afterCopy,recoverCopies,copyEstimate,ensureProject,refreshBranch,refreshBranches,createSession,markOverlaps,get branchRun(){return branchRun;}};
}

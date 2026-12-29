// Workspaces (projects) and the sessions in them: colours, branches, creating and discarding sessions, finishing
// isolated worktrees, overlapping edits, and the folder browser.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { exists, now, error, samePath, resolveDir, within, replaceFile } from '../core/util.mjs';
import { importMessages, readSessionHead } from '../sessions/transcript.mjs';
import { git, gitRun, gitPids, currentBranch, addWorktree, removeWorktree, addFolderCopy, removeFolderCopy } from './git.mjs';
import { releaseProcesses } from '../core/release.mjs';
import { isCopy, copyStatus, applyToFolder, undoApply, refreshFromFolder, estimateCopy, manifestFile, fmtBytes, shortList, COPY_EXCLUDES } from './folder-copy.mjs';
import { openWithOs } from '../core/system.mjs';
// Project colours: hues spread around the wheel at one lightness/chroma, readable on dark and light surfaces.
export const colors=['oklch(.74 .14 50)','oklch(.72 .13 265)','oklch(.74 .12 165)','oklch(.7 .15 310)','oklch(.78 .13 95)','oklch(.7 .14 20)','oklch(.74 .11 215)','oklch(.72 .15 135)','oklch(.7 .14 345)','oklch(.74 .1 240)'];
export const projectColor=v=>typeof v==='string'&&(/^#[0-9a-f]{6}$/i.test(v)||/^oklch\(\s*[\d.]+%?\s+[\d.]+\s+[\d.]+\s*\)$/.test(v))?v:null;
export function createWorkspaces(ctx){
 const {command,append,store,dataDir,activity,persist,scheduleSave,unreadEdits,runners,enhanceJobs,stopEnhance,dropDraft}=ctx;
 // Defined by modules created after this one: called through ctx once they exist.
 const listNativeSessions=(...args)=>ctx.listNativeSessions(...args);
 async function ensureProject(dir,name){
  // A deleted session's folder Windows still held, waiting to be removed (deleteWorktree): nothing may work in it.
  if(store.sessions.some(s=>s.removePending&&within(dir,s.cwd)))throw error('This folder belonged to a deleted session and is being removed.',410);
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
  if(isolation==='worktree')ctx.prepareSetup?.(s,p);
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
  if(s.setup)ctx.dropSetup(s);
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
  // A worktree or folder copy is let go of by everything the companion runs there; a draft in the project folder only
  // stops its agent (processes elsewhere that name the project folder are not the draft's).
  if(s.isolated)await releaseFolder(s).catch(e=>console.error(`Could not end what runs in ${s.cwd}:`,e.message));
  else await stopRunner(s);
  // rmdir (not rm -r) only succeeds on an empty folder, so OMP's other sessions for the same cwd are never touched.
  if(s.sessionFile){await fs.rm(s.sessionFile,{force:true}).catch(()=>{});await fs.rmdir(path.dirname(s.sessionFile)).catch(()=>{});}
  let removed=true;
  const root=store.projects.find(p=>p.id===s.projectId)?.path,why=s.isolated?unsafe(s):'';
  if(why)console.error(`Not removing the draft's folder ${s.cwd}: ${why}.`);
  else if(isCopy(s)){
   const job=copyJobs.get(s.id);if(job){job.ac.abort();await job.done;}
   removed=await removeFolderCopy(s,dataDir);if(!removed)console.error(`Could not remove draft folder copy ${s.cwd}; will retry on next start.`);
  }
  else if(s.isolated&&root&&s.branch?.startsWith('omp-web/')){removed=await removeWorktree(s,root);if(!removed)console.error(`Could not remove draft worktree ${s.cwd}; will retry on next start.`);}
  if(removed){await dropSession(s);return {discarded:true};}
  // Discarded, with its folder still to remove: hidden, and marked so the next start finishes the removal.
  s.hidden=true;s.discarding=true;dropDraft('session:'+s.id);
  await persist(s);return {discarded:true};
 }
 // Stops the session's agent and waits until it has let go.
 async function stopRunner(s){await runners.get(s.id)?.kill();}
 // Stops the session's agent and ends everything the companion runs for its folder (s.cwd), waiting until all of it has
 // exited, so Windows lets go of the folder: the agent with its processes (Claude Code, Codex or Antigravity CLI and the
 // commands they ran; OMP's shells, background jobs and pty runs, which outlive the OMP session), the language servers OMP
 // runs there, Tools page commands running there, and git reads of it. Only for a session's own worktree or folder copy:
 // any process of the companion whose command line names the folder is ended too, which in a project folder would hit
 // other work. folder: false (a session in a project folder) ends only the agent and the processes it started (its
 // process tree, OMP's shells for its session). Resolves true once all of it has exited, false when some is still running.
 async function releaseFolder(s,{folder=true}={}){
  if(s.setup)await ctx.stopSetup(s);
  const dir=folder?s.cwd:'',omp=ctx.omp;
  // A start under way registers its runner only once it has read the session file: waited for, so it is stopped too.
  await ctx.launches?.get(s.id)?.catch(()=>{});
  const runner=runners.get(s.id),ids=new Set();
  if(omp?.loaded){
   if(runner?.ompSessionId)ids.add(runner.ompSessionId);
   const head=s.sessionFile?await readSessionHead(s.sessionFile).catch(()=>null):null;if(head?.id)ids.add(head.id);
  }
  const cli=()=>dir?(ctx.cliJobs||[]).filter(j=>j.status==='running'&&within(j.cwd,dir)):[];
  const roots=async()=>[runner?.pid,...(omp?.loaded?await omp.heldPids([...ids]):[]),...cli().map(j=>ctx.cliProcs?.get(j.id)?.pid),...(dir?gitPids(dir):[])].filter(pid=>Number.isInteger(pid)&&pid>0);
  return releaseProcesses(dir,{roots,hosts:ctx.hostPids,watch:!!runner||!!omp?.loaded,stop:async()=>{
   await runner?.kill();
   for(const j of cli()){j.stopped=true;ctx.bumpCliRev?.(j);ctx.cliProcs?.get(j.id)?.kill();}
   if(dir&&omp?.loaded)await omp.stopLsp(dir);
  }});
 }
 // Why removing s.cwd could harm something else, '' when it cannot: it must be a session's own worktree or folder copy,
 // and no project folder and no other session's folder may be it or inside it.
 function unsafe(s){
  if(!s.isolated||!(isCopy(s)||s.branch?.startsWith('omp-web/')))return 'it is not a session worktree or folder copy';
  if(!s.cwd||!path.isAbsolute(s.cwd))return 'it is not an absolute path';
  const p=store.projects.find(p=>within(p.path,s.cwd));if(p)return `the project ${p.name} is in it`;
  const o=store.sessions.find(x=>x!==s&&!x.worktreeRemoved&&within(x.cwd,s.cwd));if(o)return `the session ${o.title} works in it`;
  return '';
 }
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
 async function commitWorktree(s,branch){
  const head=(await gitRun(s.cwd,['branch','--show-current'],{timeout:10000})).trim();
  if(head!==branch)throw error(`The worktree has ${head||'a detached HEAD'} checked out, not ${branch}. Commit its changes by hand.`,409);
  try{
   const exclude=s.setup?await ctx.protectFiles(s):[];
   await gitRun(s.cwd,['add','-A',...exclude]);
   if(s.setup)await ctx.protectFiles(s);
   if(!(await gitRun(s.cwd,['diff','--cached','--name-only','-z'])))return;
   await gitRun(s.cwd,['commit','-m',s.title||`Work from ${branch}`]);
  }catch(e){throw error(`Committing the worktree failed: ${e.message}`,409);}
  activity(s,`Committed worktree changes on ${branch}`,'update');
 }
 // Merge (merge commit or fast-forward) / squash into the project's branch, rebase onto it, push it, or delete worktree and branch.
 // With commit, merge/squash first commit the worktree's uncommitted changes on its branch.
 // A failed merge or rebase is undone so neither folder is left mid-conflict.
 async function finishWorktree(s,action,{commit=false,paths,overwrite}={}){
  if(isCopy(s))return finishCopy(s,action,{paths,overwrite});
  if(!['commit','merge','squash','rebase','push','delete'].includes(action))throw error('Choose commit, merge, squash, rebase, push or delete.');
  if(['running','queued'].includes(s.status)||s._task||s._bash)throw error('Wait for OMP to finish first.');
  // Deleting needs only the project folder and the branch name, so an unreadable repository or worktree cannot block it.
  if(action==='delete')return {action,...await deleteWorktree(s,worktreeRoot(s))};
  let st=await worktreeStatus(s);const {root,branch,base}=st;
  if(st.rootDirty===null)throw error(st.problem,409);
  if(s.setup)await ctx.protectFiles(s);
  if(action==='commit'){
   if(!st.exists||st.dirty===null)throw error(st.problem||'The worktree is missing.',409);
   if(st.dirty)await commitWorktree(s,branch);
  }
  if(['merge','squash','rebase'].includes(action)&&!base)throw error(`${root} is not on a branch (detached HEAD). Check out the branch to merge into first.`,409);
  if(action==='merge'||action==='squash'){
   if(st.rootDirty)throw error(`${root} has uncommitted changes. Commit or stash them before merging.`,409);
   if(commit&&st.exists&&st.dirty===null)throw error(st.problem,409);
   if(commit&&st.exists&&st.dirty){
    await commitWorktree(s,branch);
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
  if(action==='delete')return {action,...await deleteWorktree(s,root)};
  const st=await copyStatus(s,{root,dataDir,light:true});
  if(st.problem)throw error(st.problem,409);
  let result;
  if(action==='apply'||action==='apply-delete'){
   result=await applyToFolder(s,{root,dataDir,paths:pathList(paths,'paths'),overwrite:pathList(overwrite,'overwrite')||[]});
   if(result.applied)activity(s,`Applied ${result.applied} ${result.applied===1?'change':'changes'} to ${root}`,'update');
   if(action==='apply-delete'&&!result.failed.length)return {action,result,...await deleteWorktree(s,root)};
  }
  else if(action==='undo-apply'){result=await undoApply(s,{root,dataDir});activity(s,`Undid the last apply to ${root} (${result.restored} ${result.restored===1?'file':'files'})`,'update');}
  else{result=await refreshFromFolder(s,{root,dataDir,skip:[dataDir]});activity(s,`Refreshed the copy from ${root}: ${result.pulled} ${result.pulled===1?'file':'files'} pulled`,'update');}
  await persist(s);return {action,result,...await worktreeStatus(s)};
 }
 // Deletes an isolated session's worktree folder and then its omp-web/ branch (a folder copy: the copy, its manifest and
 // apply backups; nothing runs in the project folder); its OMP transcript stays in history. The session leaves the panel
 // at once and is never shown or used again (hidden, worktreeRemoved: no command, start or reopen reaches it), then
 // everything the companion runs in the folder is ended (releaseFolder). A folder Windows still holds after that is
 // recorded (removePending) and removed in the background, the branch only once the folder is gone, as long as the
 // companion runs and again from its next start (retryRemovals). Resolves {deleted: true}, with pending: true while
 // the folder is still there. Callers have checked it is idle and isolated (finishWorktree, finishCopy, the Tools page's
 // storage cleanup).
 async function deleteWorktree(s,root){
  const why=unsafe(s);if(why)throw error(`${s.cwd} is not deleted: ${why}.`,409);
  const what=isCopy(s)?`the folder copy of ${s.copyOf||root}`:`worktree and branch ${s.branch}`;
  s.hidden=true;s.status='done';s.worktreeRemoved=now();s.removePending={root};dropDraft('session:'+s.id);
  removing.add(s.id);let removed=false;
  try{
   await persist(s);
   await releaseFolder(s).catch(e=>console.error(`Could not end what runs in ${s.cwd}:`,e.message));
   if(s.setup)ctx.dropSetup(s);
   removed=await finishRemoval(s);
   if(removed)activity(s,`Deleted ${what}`,'done');
   else{activity(s,`Deleted ${what}; Windows still holds the folder, so it is removed once Windows lets go of it`,'done');console.error(`Windows still holds ${s.cwd}; removing it in the background.`);}
   await persist(s);
  }finally{removing.delete(s.id);}
  if(!removed)retryRemovals(true);
  return removed?{deleted:true}:{deleted:true,pending:true};
 }
 // One try at a pending removal (deleteWorktree); true once the folder is gone, and for a worktree its branch deleted.
 // A folder that has become unsafe to remove (unsafe) is left alone for good.
 async function finishRemoval(s,{attempts}={}){
  const why=unsafe(s);
  if(why){console.error(`Not removing ${s.cwd} of a deleted session: ${why}.`);delete s.removePending;await persist(s);return false;}
  const removed=isCopy(s)?await removeFolderCopy(s,dataDir,{attempts}):await removeWorktree(s,s.removePending.root,{attempts});
  if(removed){await ctx.forgetTurns?.(s);delete s.removePending;await persist(s);}
  return removed;
 }
 // ---------- Delete conversation ----------
 // One delete for any panel session, on any engine (POST /api/sessions/delete, from the dashboard and the iOS app). It
 // stops everything the companion runs for the session first and refuses, deleting nothing, when that fails. Then it
 // erases the engine's own transcript on disk (engineFiles), removes the session's worktree or folder copy as Delete
 // worktree does, and takes the session out of the panel with its transcript, draft, archive and pin entries. A tombstone
 // (store.deletedSessions: {id, at, file, claude, codex, agy}) keeps the history lists and every resume or import from
 // bringing it back, also after a restart. A session whose worktree is still being removed keeps a hidden record with
 // no transcript and no engine IDs (retryRemovals needs it); any other leaves the store.
 const DELETED='This conversation was deleted.';
 const engineName=s=>s.engine==='claude'?'Claude Code':s.engine==='codex'?'Codex CLI':s.engine==='agy'?'Antigravity CLI':'OMP';
 const pathKey=p=>{const r=path.resolve(p);return process.platform==='win32'?r.toLowerCase():r;};
 // Whether a history row or a resume names a deleted conversation. A Codex thread ID is matched in any case.
 function deletedMarks(){
  const files=new Set(),ids=new Set();
  for(const d of store.deletedSessions||[]){if(d.file)files.add(pathKey(d.file));for(const id of [d.claude,d.codex&&String(d.codex).toLowerCase(),d.agy])if(id)ids.add(id);}
  return {files,ids};
 }
 function wasDeleted({file,claude,codex,agy}={}){
  if(!store.deletedSessions?.length)return false;
  const {files,ids}=deletedMarks();
  return !!(file&&files.has(pathKey(file))||claude&&ids.has(claude)||codex&&ids.has(String(codex).toLowerCase())||agy&&ids.has(agy));
 }
 // A filter for history rows (/api/omp-sessions): OMP, Claude Code, Codex CLI and Antigravity CLI rows alike.
 function keepHistoryRow(){
  if(!store.deletedSessions?.length)return ()=>true;
  const {files,ids}=deletedMarks();
  return r=>!(r.file&&files.has(pathKey(r.file))||r.engine==='claude'&&ids.has(r.id)||r.codexThreadId&&ids.has(String(r.codexThreadId).toLowerCase())||r.agySessionId&&ids.has(r.agySessionId));
 }
 const refuseDeleted=marks=>{if(wasDeleted(marks))throw error(DELETED,410);};
 // The engine's own transcript of a session, which Delete conversation erases: OMP's session file with the folder beside
 // it (its subagents' transcripts and logs; the companion's own session folder for a session not in OMP's history),
 // Claude Code's transcript with its folder, Codex CLI's rollout file, Antigravity CLI's conversation database. Only paths
 // in the engine's own history folders (or the companion's) that exist are named, and none inside another one named.
 async function engineFiles(s){
  const out=[],add=async p=>{if(p&&!out.some(x=>samePath(x,p))&&await fs.lstat(p).then(()=>true,()=>false))out.push(path.resolve(p));};
  const own=!s.native&&path.join(dataDir,'sessions',s.id);
  if(own)await add(own);
  if(s.sessionFile){let ok=!!own&&within(s.sessionFile,own);if(!ok)try{ctx.sessionFileParam?.(s.sessionFile);ok=!!ctx.sessionFileParam;}catch{}
   if(ok){await add(s.sessionFile);await add(String(s.sessionFile).replace(/\.jsonl$/,''));}}
  if(s.claudeSessionId){const f=await ctx.claudeFileFor?.(s.claudeSessionId).catch(()=>undefined);if(f){await add(f);await add(f.replace(/\.jsonl$/,''));}}
  if(s.codexThreadId){const f=s.codexRollout&&ctx.isCodexFile?.(s.codexRollout)?s.codexRollout:await ctx.codexFileFor?.(s.codexThreadId).catch(()=>'');if(f&&ctx.isCodexFile?.(f))await add(f);}
  if(s.agySessionId){const f=ctx.agyFileFor?.(s.agySessionId);if(f)for(const x of [f,f+'-wal',f+'-shm'])await add(x);}
  return out.filter(p=>!out.some(q=>q!==p&&within(p,q)));
 }
 // Moves each path aside (a name no history list reads) so a delete either takes them all or none: one Windows still
 // holds open fails the rename, and the ones already moved go back. Resolves the moves, for purge or restore.
 async function setAside(paths,id){
  const moved=[];
  try{for(const p of paths){const to=`${p}.deleted-${id.slice(0,8)}`;await replaceFile(p,to);moved.push([p,to]);}}
  catch(e){await restore(moved);throw error(`Could not delete ${e.path||'a transcript file'}: ${e.code==='EBUSY'||e.code==='EPERM'||e.code==='EACCES'?'another program has it open':e.message}. Close it there and try again. Nothing was deleted.`,409);}
  return moved;
 }
 async function restore(moved){for(const [p,to] of [...moved].reverse())await replaceFile(to,p).catch(e=>console.error(`Could not put back ${p}:`,e.message));}
 const purge=moved=>Promise.all(moved.map(([p,to])=>fs.rm(to,{recursive:true,force:true}).catch(e=>console.error(`Could not remove ${p} of a deleted conversation:`,e.message))));
 // What a terminal has open of the session: deleting it then would take the transcript from under the terminal.
 function terminalHolder(s){
  if(s.sessionFile&&ctx.ompLive?.terminalHolds(s.sessionFile))return 'This session is open in OMP in a terminal. Close it there first.';
  if(s.claudeSessionId&&ctx.claudeLive?.terminalHolds(s.claudeSessionId))return 'This session is open in Claude Code in a terminal. Close it there first.';
  if(s.codexThreadId&&ctx.codexLive?.terminalHolds(s.codexThreadId))return 'This session is open in Codex CLI in a terminal. Close it there first.';
  if(s.agySessionId&&ctx.agyLive?.terminalHolds(s.agySessionId))return 'This session is open in Antigravity CLI in a terminal. Close it there first.';
  return '';
 }
 const sameTranscript=(a,b)=>!!(a.sessionFile&&b.sessionFile&&samePath(a.sessionFile,b.sessionFile)||a.claudeSessionId&&a.claudeSessionId===b.claudeSessionId||a.codexThreadId&&a.codexThreadId===b.codexThreadId||a.agySessionId&&a.agySessionId===b.agySessionId);
 const ownFolder=s=>s.isolated&&(isCopy(s)||s.branch?.startsWith('omp-web/'))&&!s.worktreeRemoved;
 const working=s=>['running','queued'].includes(s.status)||!!runners.get(s.id)?.alive||!!s._task||!!s._bash||!!s.queuedMessages?.length;
 // Checks that refuse before anything is stopped; returns the hidden panel sessions on the same transcript, which go too.
 function deletable(s){
  if(s.deleted||s.worktreeRemoved)throw error('Session not found.',404);
  if(s._deleting)throw error('This session is already being deleted.',409);
  if(ownFolder(s)&&!s.copying){const why=unsafe(s);if(why)throw error(`${s.cwd} can't be deleted: ${why}. Nothing was deleted.`,409);
   if(!store.projects.some(p=>p.id===s.projectId))throw error(`This session's project is no longer in the panel, so its ${isCopy(s)?'folder copy':'worktree and branch'} can't be removed. Nothing was deleted.`,409);}
  const held=terminalHolder(s);if(held)throw error(`${held} Nothing was deleted.`,409);
  const others=store.sessions.filter(x=>x!==s&&!x.worktreeRemoved&&!x.deleted&&sameTranscript(x,s));
  const blocker=others.find(x=>!x.hidden||ownFolder(x));
  if(blocker)throw error(`The session “${blocker.title}” uses the same ${engineName(s)} transcript. Delete it first. Nothing was deleted.`,409);
  return others;
 }
 // What deleting would remove and keep, for the confirmation both clients show: {title, removes, warnings, keeps}.
 async function deletePlan(s){
  deletable(s);
  const removes=[`The conversation “${s.title}” and its transcript in the companion`],warnings=[],keeps=[],files=s.copying?[]:await engineFiles(s);
  if(store.drafts['session:'+s.id])removes.push('Its unsent draft and attachments');
  for(const f of files)removes.push(within(f,dataDir)?`The companion’s session folder: ${f}`:`${engineName(s)}’s ${/\.(jsonl|db)$/.test(f)?'transcript':'files for it'}: ${f}`);
  if(!files.length&&!s.copying)warnings.push(`No ${engineName(s)} transcript of it was found on disk, so only the companion's copy goes.`);
  if(working(s))warnings.push('It is working now: the companion stops it and everything it runs first.');
  const root=store.projects.find(p=>p.id===s.projectId)?.path;
  if(ownFolder(s)&&s.copying)removes.push(`The folder copy being made at ${s.cwd} (copying stops)`);
  else if(ownFolder(s)){
   const st=await worktreeStatus(s,{light:true}).catch(e=>({problem:e.message}));
   if(isCopy(s)){removes.push(`The folder copy ${s.cwd}`);const n=st.changed?.length||0;if(n)warnings.push(`${n} ${n===1?'change':'changes'} in the copy ${n===1?'is':'are'} not applied to ${s.copyOf||root||'the project folder'} and will be lost.`);}
   else{removes.push(`The worktree folder ${s.cwd} and its branch ${s.branch}`);
    if(st.ahead)warnings.push(`${st.ahead} ${st.ahead===1?'commit is':'commits are'} not in ${st.base||'the project branch'} and will be lost unless pushed.`);
    if(st.dirty)warnings.push(`${st.dirty} uncommitted ${st.dirty===1?'change':'changes'} will be lost.`);}
   if(st.problem)warnings.push(`${st.problem} Whatever it holds will be lost.`);
   keeps.push(root?`The project folder ${root} is not touched.`:'The project folder is not touched.');
  }
  else keeps.push(`The project folder ${s.cwd} and its files are not touched.`);
  return {id:s.id,title:s.title,engine:s.engine||'omp',removes,warnings,keeps};
 }
 async function deleteConversation(s){
  const others=deletable(s),title=s.title,all=[s,...others];
  for(const x of all)x._deleting=true;
  let moved=[],folder=ownFolder(s);
  try{
   await Promise.allSettled([...enhanceJobs.values()].filter(j=>all.some(x=>x.id===j.sessionId)).map(stopEnhance));
   for(const x of all)ctx.cancelResume?.(x,'session deleted');
   // A folder copy still being made stops; one that finished meanwhile is removed below like any other.
   if(s.copying){const job=copyJobs.get(s.id);if(job){job.ac.abort();const res=await job.done;folder=!!res.ok;if(res.ok){const why=unsafe(s);if(why)throw error(`${s.cwd} can't be deleted: ${why}. Nothing was deleted.`,409);}}}
   for(const x of all){
    const ok=await releaseFolder(x,{folder:folder&&x===s}).catch(e=>{console.error(`Could not stop what runs for ${x.title}:`,e.message);return false;});
    if(!ok||runners.get(x.id)?.alive)throw error(`Some of what the companion runs for “${x.title}” did not stop, so nothing was deleted. Try again in a moment.`,409);
   }
   // Work a command started before the delete settles first; later commands find the session deleting or gone.
   return await ctx.lock(s.id,async()=>{
    const files=[...new Set((await Promise.all(all.map(engineFiles))).flat())];
    moved=await setAside(files,s.id);
    let pending=false;
    if(folder)try{pending=!!(await deleteWorktree(s,worktreeRoot(s))).pending;}catch(e){await restore(moved);moved=[];throw e;}
    const keys=new Set(all.map(x=>'s:'+x.id));for(const x of all)if(x.sessionFile)keys.add('f:'+x.sessionFile);for(const [p] of moved)keys.add('f:'+p);
    store.archived=store.archived.filter(k=>!keys.has(k));store.pinned=store.pinned.filter(k=>!keys.has(k));
    for(const k of keys)dropDraft(k.startsWith('s:')?'session:'+k.slice(2):'native:'+k.slice(2));
    const at=now();
    for(const x of all){
     const mark={id:x.id,at,...(x.sessionFile?{file:path.resolve(x.sessionFile)}:{}),...(x.claudeSessionId?{claude:x.claudeSessionId}:{}),...(x.codexThreadId?{codex:x.codexThreadId}:{}),...(x.agySessionId?{agy:x.agySessionId}:{})};
     store.deletedSessions=[...(store.deletedSessions||[]),mark].slice(-2000);
     x.deleted=at;delete x._deleting;await ctx.forgetTurns?.(x);ctx.automations?.forget(x.id);
     if(x===s&&folder&&store.sessions.includes(x)){x.hidden=true;x.messages=[];for(const k of ['sessionFile','fileSeen','claudeSessionId','codexThreadId','codexRollout','agySessionId','queuedMessages','draft'])delete x[k];}
     else{const i=store.sessions.indexOf(x);if(i>=0)store.sessions.splice(i,1);}
    }
    activity(null,`Deleted the conversation ${title}`,'done');
    await persist(s);
    void purge(moved);
    return {deleted:true,id:s.id,...(pending?{pending:true}:{})};
   });
  }finally{for(const x of all)if(!x.deleted)delete x._deleting;}
 }
 // Pending removals (removePending), tried again in the background: after 2 s, then twice as long each round up to once a
 // minute. Startup calls it for the ones the last run left; reset restarts the short waits after a new one.
 const removing=new Set(),RETRY_FIRST=2000,RETRY_MAX=60000;let retryTimer=null,retryRound=null,retryDelay=RETRY_FIRST;
 function retryRemovals(reset=false){
  if(reset){retryDelay=RETRY_FIRST;clearTimeout(retryTimer);retryTimer=null;}
  if(ctx.closing||retryTimer||retryRound||!store.sessions.some(s=>s.removePending))return;
  retryTimer=setTimeout(()=>{
   retryTimer=null;if(ctx.closing)return;
   retryRound=(async()=>{
    for(const s of store.sessions.filter(x=>x.removePending&&!removing.has(x.id))){
     if(ctx.closing)return;
     removing.add(s.id);
     try{if(await finishRemoval(s,{attempts:3}))console.log(`Removed ${s.cwd}, which Windows held when its session was deleted.`);}
     catch(e){console.error(`Could not remove ${s.cwd}:`,e.message);}
     finally{removing.delete(s.id);}
    }
   })().finally(()=>{retryRound=null;retryDelay=Math.min(retryDelay*2,RETRY_MAX);retryRemovals();});
  },retryDelay);
  retryTimer.unref?.();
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
 return {commitWorktree,sent,browse,searchFiles,discardDraft,draftSent,worktreeStatus,finishWorktree,deleteWorktree,deletePlan,deleteConversation,wasDeleted,refuseDeleted,keepHistoryRow,retryRemovals,creatingWorktrees,cancelCopy,afterCopy,recoverCopies,copyEstimate,ensureProject,refreshBranch,refreshBranches,createSession,markOverlaps,get branchRun(){return branchRun;}};
}

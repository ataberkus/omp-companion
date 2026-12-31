// Disk use of isolated sessions' worktrees and folder copies (Tools › Disk space; a folder copy, folder-copy.mjs, is
// listed like a worktree with mode 'copy', its changes not yet applied as pending): each worktree's size with what git tracks split from
// ignored and untracked output (node_modules, target/), its git state, and folders under <dataDir>/worktrees that no
// session uses any more. Also the size of every other place the companion and OMP keep data (transcripts, OMP's session
// store and blobs, stats.db…), shown only: OMP's own storage is cleaned with Tools › gc. Cleanup runs only when asked:
// removing a worktree (folder and omp-web/ branch, as Finish worktree › Delete does), removing an orphan folder, or
// deleting a worktree's ignored files while keeping it.
// Walking 100+ GB of worktrees takes minutes, so scans and cleanups run one at a time in the background and the page
// polls GET /api/storage, which only returns what the last run found; dashboard polls of /api/state never measure.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { exists, now, error, samePath } from '../core/util.mjs';
import { git, gitRun, discardFolder, purgeDeleted } from '../workspaces/git.mjs';
import { UPLOAD_FILE } from '../media/videos.mjs';
import { isCopy } from '../workspaces/folder-copy.mjs';
const CLEAN_TIMEOUT=10*60000;
export function createStorage(ctx){
 const {store,dataDir}=ctx;
 const worktreeStatus=(...args)=>ctx.worktreeStatus(...args);
 const deleteWorktree=(...args)=>ctx.deleteWorktree(...args);
 const worktreesDir=path.join(dataDir,'worktrees');
 void purgeDeleted(worktreesDir);
 // results: what the last removal or cleanup did per item; resultsOf: which of the two ('remove' | 'clean').
 const state={scannedAt:null,worktrees:[],orphans:[],locations:[],results:[],resultsOf:'',error:''};
 let job=null,run=null;
 const busy=s=>['running','queued'].includes(s.status)||!!s._task||!!s._bash;
 const listed=s=>s.isolated&&(isCopy(s)||s.branch?.startsWith('omp-web/'))&&!s.worktreeRemoved;
 // Archived, hidden or done, nothing uncommitted and every commit already in the project's branch (a folder copy: every
 // change already applied to the folder): removing loses nothing.
 const safe=r=>!r.error&&!r.problem&&!r.busy&&(r.archived||r.hidden||r.status==='done')&&!r.dirty&&(r.mode==='copy'||(r.ahead===0&&!!r.base));
 // Bytes of every file under dir, symlinks and junctions not followed (a linked node_modules would count twice).
 // tracked: bytes of the files `git ls-files` lists (null outside git); linked: bytes of hardlinked files (a package
 // manager's store can share them), which deleting this folder alone does not free.
 async function measure(dir){
  let files=null;try{files=new Set((await gitRun(dir,['ls-files','-z'],{timeout:60000,maxBuffer:256*1024*1024})).split('\0').filter(Boolean));}catch{}
  let bytes=0,tracked=0,linked=0;const stack=[['',dir]];
  while(stack.length&&!ctx.closing){
   const [rel,abs]=stack.pop();
   const names=await fs.readdir(abs).catch(()=>[]);
   // A few lstats at a time: the libuv pool they share also serves saves and static files.
   for(let i=0;i<names.length;i+=16)await Promise.all(names.slice(i,i+16).map(async name=>{
    const r=rel?rel+'/'+name:name,p=path.join(abs,name);const st=await fs.lstat(p).catch(()=>null);
    if(!st||st.isSymbolicLink())return;
    if(st.isDirectory()){stack.push([r,p]);return;}
    if(!st.isFile())return;
    bytes+=st.size;if(files?.has(r))tracked+=st.size;if(st.nlink>1)linked+=st.size;
   }));
  }
  return {bytes,tracked:files?tracked:null,linked};
 }
 // A file's or folder's size; a missing one is {missing:true} with 0 bytes instead of failing the scan.
 async function measurePath(p){
  const st=await fs.lstat(p).catch(()=>null);
  if(!st)return {bytes:0,tracked:null,linked:0,missing:true};
  if(st.isDirectory())return {...await measure(p),missing:false};
  return {bytes:st.isFile()?st.size:0,tracked:null,linked:st.isFile()&&st.nlink>1?st.size:0,missing:false};
 }
 // Every place the companion and OMP keep data. A location with parts is the sum of those paths ("Other": whatever in the
 // folder no other row covers), so nothing is counted twice. worktrees/ repeats the rows below as one total.
 const NAMED=[['turns','Turn undo and redo files'],['host','Session workers'],['session-runtimes','Desktop session runtimes'],['worktrees','Session worktrees and folder copies'],['snapshots','Folder copy snapshots'],['apply-backups','Apply backups'],['transcripts','Original 1.x transcripts'],['workspace.sqlite','Workspace and messages (SQLite)'],['workspace.sqlite-wal','Pending SQLite changes'],['workspace.sqlite-shm','SQLite shared memory'],['sessions','Panel session files'],['tool-images','Tool images'],['omp-sdk','SDK copies'],['drafts','Draft images'],['queued-images','Queued images'],['attachments','PDF, video and file attachments'],['enhance','Enhance images'],['exports','HTML exports'],['workspace.json','Original 1.x workspace']];
 async function locationList(){
  const agent=ctx.agentDir(),sessions=ctx.ompSessionsDir,blobs=path.join(agent,'blobs'),stats=path.join(os.homedir(),'.omp','stats.db');
  const rest=async(dir,skip)=>(await fs.readdir(dir).catch(()=>[])).map(n=>path.join(dir,n)).filter(p=>!skip.some(s=>samePath(s,p)));
  const named=NAMED.map(([n,label])=>({key:'data:'+n,label,path:path.join(dataDir,n),group:'companion',...(n==='tool-images'?{cap:ctx.toolImageCap}:{}),...(n==='attachments'?{clearable:true}:{})}));
  return [...named,
   {key:'data:other',label:'Other companion files',path:dataDir,group:'companion',parts:await rest(dataDir,named.map(l=>l.path))},
   {key:'omp:sessions',label:'OMP session store',path:sessions,group:'omp'},
   {key:'omp:blobs',label:'OMP blobs',path:blobs,group:'omp'},
   {key:'omp:stats',label:'OMP stats database',path:stats,group:'omp',parts:[stats,stats+'-wal',stats+'-shm']},
   {key:'omp:agent',label:'Other OMP agent files',path:agent,group:'omp',parts:await rest(agent,[sessions,blobs])}];
 }
 async function locationRow({parts,...l}){
  if(!parts)return {...l,...await measurePath(l.path)};
  const row={...l,bytes:0,tracked:null,linked:0,missing:!await exists(l.path)};
  for(const p of parts){if(ctx.closing)break;const m=await measurePath(p);row.bytes+=m.bytes;row.linked+=m.linked;}
  return row;
 }
 async function sessionRow(s){
  const p=store.projects.find(x=>x.id===s.projectId);
  const row={id:s.id,title:s.title,project:p?.name||'',cwd:s.cwd,branch:s.branch,status:s.status,archived:store.archived.includes('s:'+s.id),hidden:!!s.hidden,busy:busy(s)||!!s.copying,...(isCopy(s)?{mode:'copy',copyOf:s.copyOf||p?.path||''}:{})};
  try{const st=await worktreeStatus(s,{light:true});Object.assign(row,{exists:st.exists,base:st.base,ahead:st.ahead,behind:st.behind,dirty:st.dirty,lost:lostWork(st)},st.problem?{problem:st.problem}:{},st.mode==='copy'?{conflicts:st.counts?.conflict||0}:{});}
  catch(e){Object.assign(row,{error:e.message,exists:await exists(s.cwd)});}
  Object.assign(row,row.exists?await measure(s.cwd):{bytes:0,tracked:0,linked:0});
  row.safe=safe(row);return row;
 }
 // The repository a worktree folder belongs to, from its .git file (gitdir: <repo>/.git/worktrees/<name>), and the branch
 // it has checked out. root is null when that repository is gone (or bare); registered is false once git pruned its record.
 async function folderRepo(dir){
  const m=/^gitdir:\s*(.+?)\s*$/m.exec(await fs.readFile(path.join(dir,'.git'),'utf8').catch(()=>''));
  // A folder copy has a .git folder of its own (its private repository), not a worktree's .git file.
  if(!m){const own=await fs.stat(path.join(dir,'.git')).then(st=>st.isDirectory(),()=>false);return {root:null,branch:own?/^ref: refs\/heads\/(.+)$/m.exec(await fs.readFile(path.join(dir,'.git','HEAD'),'utf8').catch(()=>''))?.[1]||'':'',registered:own,copy:own};}
  const gitdir=path.resolve(dir,m[1]);
  const common=path.resolve(gitdir,(await fs.readFile(path.join(gitdir,'commondir'),'utf8').catch(()=>'../..')).trim());
  const root=path.basename(common)==='.git'&&await exists(common)?path.dirname(common):null;
  const branch=/^ref: refs\/heads\/(.+)$/m.exec(await fs.readFile(path.join(gitdir,'HEAD'),'utf8').catch(()=>''))?.[1]||'';
  return {root,branch,registered:await exists(gitdir)};
 }
 // A worktree folder no listed session works in: one under <dataDir>/worktrees no session points to (kind 'unknown'), or
 // one whose session had its worktree removed while Windows held the folder (kind 'removed'). null when it is gone, in
 // use, being created, being removed in the background (workspaces.mjs deleteWorktree), or not one of those.
 const removedOwner=dir=>store.sessions.find(s=>s.worktreeRemoved&&!s.removePending&&s.isolated&&(isCopy(s)||s.branch?.startsWith('omp-web/'))&&samePath(s.cwd,dir));
 async function orphanInfo(dir){
  dir=path.resolve(dir);
  if(!samePath(path.dirname(dir),worktreesDir)&&!removedOwner(dir))return null;
  if(!await fs.stat(dir).then(st=>st.isDirectory(),()=>false))return null;
  if([...ctx.creatingWorktrees].some(w=>samePath(w,dir)))return null;
  const owners=store.sessions.filter(s=>samePath(s.cwd,dir));
  if(owners.some(s=>!s.worktreeRemoved||s.removePending))return null;
  const s=owners[0],repo=await folderRepo(dir);
  const root=(s&&store.projects.find(p=>p.id===s.projectId)?.path)||repo.root;
  const dirty=repo.registered?await gitRun(dir,['status','--porcelain'],{timeout:15000}).then(o=>o.split('\n').filter(Boolean).length,()=>null):null;
  return {dir,name:path.basename(dir),kind:s?'removed':'unknown',...(s?{sessionId:s.id,title:s.title}:{}),...(repo.copy||isCopy(s)?{copy:true}:{}),root:root&&await exists(root)?root:null,branch:repo.branch,dirty};
 }
 const orphanDirs=async()=>{
  const under=(await fs.readdir(worktreesDir,{withFileTypes:true}).catch(()=>[])).filter(e=>e.isDirectory()&&e.name!=='.deleting').map(e=>path.join(worktreesDir,e.name));
  return [...under,...store.sessions.filter(s=>s.worktreeRemoved&&!s.removePending&&!under.some(d=>samePath(d,s.cwd))).map(s=>s.cwd)];
 };
 function start(kind,total,work){
  if(job)throw error(`Wait for the current ${job.kind==='scan'?'scan':'cleanup'} to finish.`,409);
  job={kind,done:0,total,startedAt:now()};state.results=[];state.resultsOf=kind;state.error='';
  run=(async()=>{try{await work(job);}catch(e){state.error=e.message;}finally{job=null;}})();
  return view();
 }
 // unscanned: archived sessions with a worktree the last scan has no row for (archived or isolated since); Remove all
 // archived still checks and removes them, so the pane counts them before it is clicked.
 const archivedListed=()=>store.sessions.filter(s=>listed(s)&&store.archived.includes('s:'+s.id));
 const view=()=>({job,...state,unscanned:state.scannedAt?archivedListed().filter(s=>!state.worktrees.some(r=>r.id===s.id)).map(s=>({id:s.id,title:s.title,branch:s.branch,...(isCopy(s)?{copy:true}:{})})):[]});
 function scan(){
  return start('scan',0,async j=>{
   const sessions=store.sessions.filter(listed),folders=await orphanDirs(),places=await locationList();
   j.total=sessions.length+folders.length+places.length;
   const worktrees=[],orphans=[],locations=[];state.worktrees=worktrees;state.orphans=orphans;state.locations=locations;
   for(const s of sessions){if(ctx.closing)return;worktrees.push(await sessionRow(s));j.done++;}
   for(const dir of folders){if(ctx.closing)return;const o=await orphanInfo(dir);if(o)orphans.push({...o,...await measure(o.dir)});j.done++;}
   for(const l of places){if(ctx.closing)return;locations.push(await locationRow(l));j.done++;}
   state.scannedAt=now();
  });
 }
 // What removing a worktree would lose, one phrase each; empty when nothing (scan rows carry it as lost).
 const lostWork=st=>st.mode==='copy'?(st.problem?['changes that cannot be read']:st.dirty?[`${st.dirty} ${st.dirty===1?'change':'changes'} not applied to ${st.root}`]:[]):st.rootDirty===null?['commits and changes git cannot read']:[st.dirty===null&&st.exists?'uncommitted changes git cannot read':st.dirty?`${st.dirty} uncommitted ${st.dirty===1?'change':'changes'}`:'',st.ahead?`${st.ahead} ${st.ahead===1?'commit':'commits'} not in ${st.base}`:'',st.base?'':`commits ${st.root} cannot be compared with (it is not on a branch)`].filter(Boolean);
 // A removal refused only because it would lose work, without confirm: the job reports it as kept (skipped), not failed.
 const kept=lost=>Object.assign(error(`Removing it would lose ${lost.join(' and ')}.`,409),{lost});
 async function removeSession(id,confirm){
  const s=store.sessions.find(x=>x.id===id);
  if(!s)throw error('Session not found.',404);
  if(s.worktreeRemoved)return;
  if(busy(s))throw error('Wait for OMP to finish first.',409);
  const st=await worktreeStatus(s);
  const lost=lostWork(st);
  if(lost.length&&!confirm)throw kept(lost);
  await deleteWorktree(s,st.root);
 }
 async function removeOrphan(dir,confirm){
  const o=await orphanInfo(dir);
  if(!o){if(!await exists(dir))return;throw error('A session uses this folder now.',409);}
  if(o.dirty&&!confirm)throw kept([`${o.dirty} uncommitted ${o.dirty===1?'change':'changes'}`]);
  // Branches stay: with no session to say which work they hold, deleting one could lose commits.
  if(!await discardFolder(o.dir))throw error(`Windows still holds the ${o.copy?'folder copy':'worktree folder'}. Close programs using it and try again.`,409);
  if(o.root)await git(o.root,['worktree','prune']).catch(()=>{});
 }
 const list=(v,what)=>{if(v===undefined)return [];if(!Array.isArray(v)||v.length>1000||v.some(x=>typeof x!=='string'||!x||x.length>4096))throw error(`${what} must be a list of strings.`);return [...new Set(v)];};
 // sessions: session IDs whose worktree and omp-web/ branch go; orphans: folder paths from the scan's orphans;
 // archived: true adds every archived session that still has a worktree, chosen here so ones the last scan missed count.
 // confirm: true, or a list of the session IDs and orphan folders it covers.
 // Without confirm, any with uncommitted changes or commits the project's branch lacks is kept: its result is
 // {ok:false,skipped:true,lost:[…]} (its scan row gets the fresh lost), while a real failure is {ok:false,error}.
 // Every result names what it was (title, and branch/copy or orphan) so ones without a scan row still read right;
 // freed is null when the last scan never measured it.
 function remove({sessions,orphans,archived,confirm}={}){
  const ids=list(sessions,'sessions'),dirs=list(orphans,'orphans').map(d=>path.isAbsolute(d)?path.resolve(d):'');
  const sure=new Set(Array.isArray(confirm)?list(confirm,'confirm'):[]),confirmed=key=>confirm===true||sure.has(key);
  if(dirs.some(d=>!d||(!samePath(path.dirname(d),worktreesDir)&&!removedOwner(d))))throw error('orphans must be worktree folders the scan listed.');
  if(archived===true){
   const found=archivedListed().map(s=>s.id);
   if(!found.length&&!ids.length&&!dirs.length)throw error('No archived session has a worktree to remove.');
   for(const id of found)if(!ids.includes(id))ids.push(id);
  }
  if(!ids.length&&!dirs.length)throw error('Choose worktrees to remove.');
  return start('remove',ids.length+dirs.length,async j=>{
   const done=(key,about,rows,match,e)=>{
    const row=rows.find(match);
    if(!e){state.results.push({key,...about,ok:true,freed:row?row.bytes:null});if(row)rows.splice(rows.indexOf(row),1);}
    else if(e.lost){state.results.push({key,...about,ok:false,skipped:true,lost:e.lost,bytes:row?row.bytes:null});if(row)Object.assign(row,{lost:e.lost,safe:false});}
    else state.results.push({key,...about,ok:false,error:e.message});
    j.done++;
   };
   for(const id of ids){
    if(ctx.closing)return;
    const s=store.sessions.find(x=>x.id===id),about=s?{title:s.title,branch:s.branch,...(isCopy(s)?{copy:true}:{})}:{};
    try{await removeSession(id,confirmed(id));done(id,about,state.worktrees,r=>r.id===id);}catch(e){done(id,about,state.worktrees,r=>r.id===id,e);}
   }
   for(const d of dirs){
    if(ctx.closing)return;
    const about={orphan:true,title:path.basename(d)};
    try{await removeOrphan(d,confirmed(d));done(d,about,state.orphans,r=>samePath(r.dir,d));}catch(e){done(d,about,state.orphans,r=>samePath(r.dir,d),e);}
   }
  });
 }
 // `git clean -fdX`: deletes only what .gitignore matches (dependencies, build output, also ignored local files such as
 // .env) in each worktree; tracked and untracked work, the folder and the branch stay. Re-measures each one.
 function clean({sessions}={}){
  const ids=list(sessions,'sessions');
  if(!ids.length)throw error('Choose worktrees to clean.');
  return start('clean',ids.length,async j=>{
   for(const id of ids){
    if(ctx.closing)return;
    const s=store.sessions.find(x=>x.id===id),title=s?.title;
    try{
     if(!s||!listed(s))throw error('Only sessions in their own worktree or folder copy can be cleaned this way.',409);
     if(busy(s)||s.copying)throw error('Wait for OMP to finish first.',409);
     if(!await exists(s.cwd))throw error(isCopy(s)?'The folder copy no longer exists.':'The worktree folder no longer exists.',409);
     const before=state.worktrees.find(r=>r.id===id)?.bytes;
     await gitRun(s.cwd,['clean','-fdX'],{timeout:CLEAN_TIMEOUT});
     const row=await sessionRow(s),i=state.worktrees.findIndex(r=>r.id===id);
     if(i>=0)state.worktrees[i]=row;
     state.results.push({key:id,title,ok:true,freed:before===undefined?null:Math.max(0,before-row.bytes)});
    }catch(e){state.results.push({key:id,title,ok:false,error:e.message});}
    j.done++;
   }
  });
 }
 // Deletes every PDF, video and other uploaded file sent from the dashboard (attachments/, see pdfs.mjs and videos.mjs)
 // that no queued message still waits to send. Sent messages keep their chips and lines, which then point at a file that is gone.
 // Drafts keep their own copies of PDFs (drafts/); a draft naming a video or file loses it too.
 async function clearAttachments(){
  if(job)throw error(`Wait for the current ${job.kind==='scan'?'scan':'cleanup'} to finish.`,409);
  const dir=path.join(dataDir,'attachments');let freed=0,count=0;
  const queuedMessages=store.sessions.flatMap(s=>s.queuedMessages||[]);
  const queued=new Set(queuedMessages.flatMap(q=>(q.pdfs||[]).map(p=>p.id+'.pdf')));
  const queuedText=queuedMessages.map(q=>q.text||'').join('\n');
  for(const name of await fs.readdir(dir).catch(()=>[])){
   if(!UPLOAD_FILE.test(name)||queued.has(name)||queuedText.includes(name))continue;
   const file=path.join(dir,name),size=await fs.stat(file).then(st=>st.size,()=>0);
   try{await fs.rm(file);freed+=size;count++;}catch(e){if(e.code!=='ENOENT')throw error(`Could not delete ${name}: ${e.message}`,500);}
  }
  const row=state.locations.find(l=>l.key==='data:attachments');if(row)Object.assign(row,await measurePath(dir));
  return {...view(),cleared:{count,freed}};
 }
 return {storageView:view,scanStorage:scan,removeWorktrees:remove,cleanWorktrees:clean,clearAttachments,get storageRun(){return run;}};
}

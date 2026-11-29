// Claude Code sessions open outside the panel: a claude in a terminal (or Claude's desktop app). Claude Code keeps
// <config dir>/sessions/<pid>.json for each claude it runs: its session id, folder, name and status (busy while a turn
// works, idle while it waits for the user), with the process's start time (procStart). This watches that folder so the
// dashboard shows such a session as working or idle, follows its transcript live, refuses to write to it while the
// terminal has it (two writers fork the transcript), and takes it over: the terminal claude is closed and the session
// continues in the panel (claude --resume), now or once its turn ends.
//
// The files are Claude Code's: they are only read, never changed or removed. One whose process is gone (a stale file
// stays behind after a crash) or whose PID now belongs to another process (Windows: procStart is the FILETIME the
// process started at, checked once per PID) does not count. The panel's own claude processes write there too and are
// left out by PID. A half-written or malformed file is skipped until it reads whole.
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { claudeConfigDir, claudePendingTool, claudeTitle } from './claude-history.mjs';
import { error, now } from './util.mjs';
import { openClaudeInPanel } from './routes/claude.mjs';

const POLL_MS=2000,DEBOUNCE_MS=150,KILL_WAIT_MS=5000,FORCE_WAIT_MS=3000,PENDING_MS=5000,DONE_MIN_MS=10000,DONE_KEEP_MS=120000;
// EPERM: the process exists but belongs to another user.
export function processAlive(pid){if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}}
const validRecord=r=>!!r&&typeof r==='object'&&Number.isInteger(r.pid)&&r.pid>0&&typeof r.sessionId==='string'&&/^[\w-]{8,80}$/.test(r.sessionId);
const iso=ms=>Number.isFinite(ms)&&ms>0?new Date(ms).toISOString():undefined;
// Windows: each PID's start time as a FILETIME (100 ns since 1601), the unit Claude Code writes as procStart. Null when
// PowerShell could not answer: the PIDs are then taken as they are rather than dropped.
function windowsStarts(pids){
 return new Promise(resolve=>{
  const filter=pids.map(p=>'ProcessId='+p).join(' OR ');
  execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { "$($_.ProcessId) $($_.CreationDate.ToFileTimeUtc())" }`],{windowsHide:true,timeout:15000},(e,out)=>{
   const m=new Map();for(const l of String(out||'').split(/\r?\n/)){const [p,t]=l.trim().split(/\s+/);if(/^\d+$/.test(p||'')&&/^\d+$/.test(t||''))m.set(Number(p),t);}
   resolve(e&&!m.size?null:m);});
 });
}
// CIM reports microseconds, procStart 100 ns ticks: within a millisecond is the same process.
const sameStart=(a,b)=>{try{const d=BigInt(a)-BigInt(b);return (d<0n?-d:d)<10000n;}catch{return true;}};
const waitGone=async(pid,ms)=>{for(const end=Date.now()+ms;Date.now()<end;){if(!processAlive(pid))return true;await new Promise(r=>setTimeout(r,100));}return !processAlive(pid);};

export function createClaudeLive(ctx){
 const {options={}}=ctx;
 // As claude-history.mjs: a companion given its own OMP sessions folder (the tests, a sandbox) watches no Claude Code
 // sessions unless it is given a folder for them too.
 const root=options.claudeSessionsDir?path.resolve(options.claudeSessionsDir):options.ompSessionsDir?'':path.join(claudeConfigDir(),'sessions');
 const files=new Map();      // <pid>.json -> {mtime,size,rec}
 const starts=new Map();     // "<pid>:<procStart>" -> the PID still runs that process
 const transcripts=new Map();// session id -> {file,seen,lastWrite,pending,missAt}
 const takeovers=new Map();  // session id -> {file,requestedAt,state:'idle'|'running'|'error',error}
 const taken=new Map();      // session id -> {id,at}: takeovers done in the last 2 minutes, so a dashboard can say so
 const listeners=new Set();
 let live=new Map(),tag='',rev=0,watcher=null,timer=null,debounce=null,running=null,again=false,stopped=true;
 const ownPids=()=>{const set=new Set();for(const r of ctx.runners?.values?.()||[]){const p=r?.pid;if(Number.isInteger(p))set.add(p);}return set;};
 const panelOf=id=>ctx.store?.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===id&&!s.hidden)||ctx.store?.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===id);
 function view(id){
  const v=live.get(id),t=takeovers.get(id);if(!v)return undefined;
  return {status:v.status,since:v.since,pid:v.pid,...(v.name?{name:v.name}:{}),...(v.startedAt?{startedAt:v.startedAt}:{}),...(v.lastWrite?{lastWrite:v.lastWrite}:{}),...(v.pendingTool?{pendingTool:v.pendingTool}:{}),...(t?{takeover:t.state,...(t.error?{takeoverError:t.error}:{})}:{})};
 }
 async function readRecords(){
  let names=[];try{names=(await fs.readdir(root)).filter(n=>/^\d+\.json$/.test(n));}catch{}
  const keep=new Set(names);for(const n of [...files.keys()])if(!keep.has(n))files.delete(n);
  await Promise.all(names.map(async n=>{
   const f=path.join(root,n);let st;try{st=await fs.stat(f);}catch{return;}
   const c=files.get(n);if(c&&c.mtime===st.mtimeMs&&c.size===st.size)return;
   if(st.size>64*1024){files.delete(n);return;}
   try{const r=JSON.parse(await fs.readFile(f,'utf8'));if(validRecord(r))files.set(n,{mtime:st.mtimeMs,size:st.size,rec:r});else files.delete(n);}catch{/* mid-write: the last whole read stands */}
  }));
 }
 async function aliveRecords(){
  const own=ownPids(),list=[...files.values()].map(c=>c.rec).filter(r=>!own.has(r.pid)&&processAlive(r.pid));
  if(process.platform==='win32'){
   const key=r=>r.pid+':'+r.procStart,unknown=list.filter(r=>/^\d+$/.test(String(r.procStart||''))&&!starts.has(key(r)));
   if(unknown.length){const m=await windowsStarts([...new Set(unknown.map(r=>r.pid))]);for(const r of unknown){const t=m?.get(r.pid);starts.set(key(r),!m||(!!t&&sameStart(t,r.procStart)));}
    while(starts.size>500)starts.delete(starts.keys().next().value);}
   return list.filter(r=>starts.get(key(r))!==false);
  }
  return list;
 }
 async function transcriptOf(id){
  let t=transcripts.get(id);
  if(!t){t={file:'',seen:'',lastWrite:undefined,pending:null,missAt:0};transcripts.set(id,t);}
  if(!t.file&&Date.now()-t.missAt>10000){t.file=await ctx.claudeFileFor?.(id).catch(()=>undefined)||'';if(!t.file)t.missAt=Date.now();}
  return t;
 }
 async function scan(){
  if(!root)return;
  await readRecords();
  const prev=live,next=new Map(),changedFiles=[];
  for(const r of await aliveRecords()){
   const had=next.get(r.sessionId);if(had&&!(r.status==='busy'&&had.status!=='busy'))continue;
   next.set(r.sessionId,{status:r.status==='busy'?'busy':'idle',since:iso(r.statusUpdatedAt)||iso(r.updatedAt)||iso(r.startedAt)||now(),pid:r.pid,name:typeof r.name==='string'?r.name.slice(0,120):'',startedAt:iso(r.startedAt),cwd:typeof r.cwd==='string'?r.cwd:''});
  }
  for(const [id,v] of next){
   const t=await transcriptOf(id);
   if(t.file){const st=await fs.stat(t.file).catch(()=>null);
    if(st){const seen=st.size+':'+st.mtimeMs;v.lastWrite=st.mtime.toISOString();
     const changed=seen!==t.seen;if(changed){t.seen=seen;changedFiles.push(id);}
     // The call the turn waits on is read again only when the file grows or the turn starts.
     if(v.status!=='busy')t.pending=null;
     else if(changed||prev.get(id)?.status!=='busy')t.pending=await claudePendingTool(t.file).catch(()=>null);}}
   if(t.pending&&Date.now()-Date.parse(t.pending.at)>PENDING_MS)v.pendingTool=t.pending.summary;
  }
  for(const id of [...transcripts.keys()])if(!next.has(id)&&!prev.has(id))transcripts.delete(id);
  live=next;
  for(const [id,x] of taken)if(Date.now()-Date.parse(x.at)>DONE_KEEP_MS)taken.delete(id);
  // What ended: a turn that worked at least 10 s says so (push); a takeover waiting for the turn runs; a terminal claude
  // that quit gets its last turns read into the panel.
  for(const [id,p] of prev){
   const v=next.get(id);
   if(p.status==='busy'&&v?.status!=='busy'&&Date.now()-Date.parse(p.since)>=DONE_MIN_MS)void notifyDone(id).catch(()=>{});
   if(!v&&!changedFiles.includes(id))changedFiles.push(id);
  }
  for(const [id,t] of takeovers)if(t.state==='idle'&&next.get(id)?.status!=='busy')void takeNow(id,t.file,true).catch(()=>{});
  for(const id of changedFiles)syncPanel(id);
  markPanel();
  const nextTag=JSON.stringify([[...live.keys()].sort().map(id=>[id,view(id)]),[...taken.entries()]]);
  if(nextTag!==tag){tag=nextTag;rev++;for(const cb of listeners){try{cb();}catch(e){console.error('Claude live listener failed:',e);}}}
 }
 // A panel session on this Claude Code session that the panel is not running: the terminal's new turns are read in.
 function syncPanel(id){
  const s=panelOf(id);if(!s||ctx.runners?.get(s.id)?.alive||!ctx.syncClaudeSession)return;
  void ctx.lock(s.id,async()=>{if(ctx.runners?.get(s.id)?.alive)return;if(await ctx.syncClaudeSession(s))ctx.scheduleSave?.(s);}).catch(()=>{});
 }
 // _cliLive: never saved (store.mjs leaves out _ fields); a new object only when it changed, so polls send only changes.
 // conflict: the panel runs this session too, so two claudes write the same transcript.
 function markPanel(){
  for(const s of ctx.store?.sessions||[]){if(s.engine!=='claude')continue;
   const v=s.claudeSessionId&&view(s.claudeSessionId),next=v?{...v,...(ctx.runners?.get(s.id)?.alive?{conflict:true}:{})}:undefined;
   if(JSON.stringify(next)!==JSON.stringify(s._cliLive)){if(next)s._cliLive=next;else delete s._cliLive;}}
 }
 async function notifyDone(id){
  const t=transcripts.get(id),s=panelOf(id);
  const title=s?.title||(t?.file?await claudeTitle(t.file).catch(()=>''):'')||'Claude Code session';
  ctx.push?.notify?.({sessionId:s?.id||id,title,kind:'done',detail:'Claude Code finished its turn in a terminal.',extra:{claudeSessionId:id,...(t?.file?{file:t.file}:{})}});
 }
 async function tick(){
  if(running){again=true;return running;}
  running=(async()=>{try{do{again=false;await scan();}while(again&&!stopped);}catch(e){console.error('Claude live scan failed:',e.message);}finally{running=null;}})();
  return running;
 }
 function watchDir(){
  if(watcher||!root)return;
  try{watcher=watch(root,{persistent:false},()=>{clearTimeout(debounce);debounce=setTimeout(()=>void tick(),DEBOUNCE_MS);debounce.unref?.();});watcher.on('error',()=>{try{watcher?.close();}catch{}watcher=null;});}
  catch{watcher=null;}
 }
 function start(){
  if(!root||!stopped)return;stopped=false;
  watchDir();
  // fs.watch misses changes on some Windows setups and cannot watch a folder that does not exist yet: a slow poll covers both.
  timer=setInterval(()=>{if(stopped)return;if(!watcher)watchDir();void tick();},POLL_MS);timer.unref?.();
  void tick();
 }
 function stop(){stopped=true;clearInterval(timer);clearTimeout(debounce);try{watcher?.close();}catch{}watcher=null;listeners.clear();}
 // Closes the terminal claude (5 s, then once more by force) and opens the session in the panel. auto: a takeover that
 // waited for the turn to end; its failure stays on the row (takeoverError) until it is cancelled or tried again.
 function takeNow(id,file,auto=false){
  return ctx.lock('claude-takeover:'+id,async()=>{
   const pending=takeovers.get(id);if(auto&&pending?.state!=='idle')return panelOf(id);
   takeovers.set(id,{file,requestedAt:pending?.requestedAt||now(),state:'running'});void bump();
   try{
    const v=live.get(id);let pid,cut=false;
    if(v&&processAlive(v.pid)){
     pid=v.pid;cut=v.status==='busy';
     const fail=()=>error(`Could not close Claude Code in the terminal (PID ${pid}). Quit it there and try again.`,409);
     try{process.kill(pid);}catch(e){if(e.code!=='ESRCH')throw fail();}
     if(!await waitGone(pid,KILL_WAIT_MS)){try{process.kill(pid,'SIGKILL');}catch{}if(!await waitGone(pid,FORCE_WAIT_MS))throw fail();}
    }
    const {s}=await openClaudeInPanel(ctx,file,{takeover:{pid,cut}});
    takeovers.delete(id);taken.set(id,{id:s.id,at:now()});
    await tick();return s;
   }catch(e){if(auto)takeovers.set(id,{file,requestedAt:pending?.requestedAt||now(),state:'error',error:e.message});else takeovers.delete(id);void bump();throw e;}
  });
 }
 async function bump(){markPanel();const t=JSON.stringify([[...live.keys()].sort().map(id=>[id,view(id)]),[...taken.entries()]]);if(t!==tag){tag=t;rev++;for(const cb of listeners){try{cb();}catch{}}}}
 // Take over now, or (when 'idle') once the terminal's turn ends; a session no terminal has open just opens in the panel.
 async function takeover(file,when='now'){
  if(!['now','idle'].includes(when))throw error('when must be now or idle.');
  const id=path.basename(file,'.jsonl');
  await tick();
  const v=live.get(id);
  if(v&&when==='idle'&&v.status==='busy'){takeovers.set(id,{file,requestedAt:now(),state:'idle'});await bump();return {pending:true,live:view(id)};}
  return {session:await takeNow(id,file)};
 }
 async function cancelTakeover(file){
  const id=path.basename(file,'.jsonl'),t=takeovers.get(id);
  if(t?.state==='running')throw error('The takeover is already under way.',409);
  takeovers.delete(id);await bump();return {live:view(id)};
 }
 return {claudeLive:{
  start,stop,tick,takeover,cancelTakeover,
  liveOf:view,
  // Whether a claude outside the panel has this Claude Code session open now (the panel must not write to it).
  terminalHolds:id=>{const v=id&&live.get(id);return !!v&&processAlive(v.pid);},
  all:()=>({rev,sessions:Object.fromEntries([...live.keys()].map(id=>[id,view(id)])),taken:Object.fromEntries(taken)}),
  onChange:cb=>{listeners.add(cb);return ()=>listeners.delete(cb);},
  dir:()=>root,
 }};
}

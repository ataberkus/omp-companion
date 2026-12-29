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
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { claudeConfigDir, claudePendingTool, claudeTitle } from './claude-history.mjs';
import { error, now } from '../core/util.mjs';
import { openClaudeInPanel } from '../routes/claude.mjs';
import { PENDING_MS, DONE_MIN_MS, processAlive, iso, windowsStarts, sameStart, closeProcess, liveLoop, changeFeed, takeoverBook } from '../cli/cli-live-common.mjs';
export { processAlive };

const validRecord=r=>!!r&&typeof r==='object'&&Number.isInteger(r.pid)&&r.pid>0&&typeof r.sessionId==='string'&&/^[\w-]{8,80}$/.test(r.sessionId);

export function createClaudeLive(ctx){
 const {options={}}=ctx;
 // As claude-history.mjs: a companion given its own OMP sessions folder (the tests, a sandbox) watches no Claude Code
 // sessions unless it is given a folder for them too.
 const root=options.claudeSessionsDir?path.resolve(options.claudeSessionsDir):options.ompSessionsDir?'':path.join(claudeConfigDir(),'sessions');
 const files=new Map();      // <pid>.json -> {mtime,size,rec}
 const starts=new Map();     // "<pid>:<procStart>" -> the PID still runs that process
 const transcripts=new Map();// session id -> {file,seen,lastWrite,pending,missAt}
 const book=takeoverBook(),takeovers=book.pending,taken=book.taken; // session id -> takeover / takeover done
 const feed=changeFeed('Claude live');
 let live=new Map();
 const ownPids=()=>{const set=new Set();for(const r of ctx.runners?.values?.()||[]){const p=r?.pid;if(Number.isInteger(p))set.add(p);}return set;};
 const panelOf=id=>ctx.store?.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===id&&!s.hidden)||ctx.store?.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===id);
 function view(id){
  const v=live.get(id),t=takeovers.get(id);if(!v)return undefined;
  return {status:v.status,since:v.since,pid:v.pid,...(v.name?{name:v.name}:{}),...(v.startedAt?{startedAt:v.startedAt}:{}),...(v.lastWrite?{lastWrite:v.lastWrite}:{}),...(v.pendingTool?{pendingTool:v.pendingTool}:{}),...(t?book.fields(id):{})};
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
  book.prune();
  // What ended: a turn that worked at least 10 s says so (push); a takeover waiting for the turn runs; a terminal claude
  // that quit gets its last turns read into the panel.
  for(const [id,p] of prev){
   const v=next.get(id);
   if(p.status==='busy'&&v?.status!=='busy'&&Date.now()-Date.parse(p.since)>=DONE_MIN_MS)void notifyDone(id).catch(()=>{});
   if(!v&&!changedFiles.includes(id))changedFiles.push(id);
  }
  for(const [id,t] of takeovers)if(t.state==='idle'&&next.get(id)?.status!=='busy')void takeNow(id,t.file,true).catch(()=>{});
  for(const id of changedFiles)syncPanel(id);
  bump();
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
 // fs.watch misses changes on some Windows setups and cannot watch a folder that does not exist yet: the loop's slow poll covers both.
 const loop=liveLoop({name:'Claude live',dir:()=>root,scan});
 const tick=()=>loop.tick();
 const start=()=>loop.start();
 function stop(){loop.stop();feed.clear();}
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
     if(!await closeProcess(pid))throw fail();
    }
    const {s}=await openClaudeInPanel(ctx,file,{takeover:{pid,cut}});
    book.done(id,s.id,now());
    await tick();return s;
   }catch(e){if(auto)takeovers.set(id,{file,requestedAt:pending?.requestedAt||now(),state:'error',error:e.message});else takeovers.delete(id);void bump();throw e;}
  });
 }
 function bump(){markPanel();feed.update([[...live.keys()].sort().map(id=>[id,view(id)]),[...taken.entries()]]);}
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
  all:()=>({rev:feed.rev(),sessions:Object.fromEntries([...live.keys()].map(id=>[id,view(id)])),taken:Object.fromEntries(taken)}),
  onChange:feed.onChange,
  dir:()=>root,
 }};
}

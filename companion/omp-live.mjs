// OMP sessions open outside the panel: an omp in a terminal. Unlike Claude Code, OMP keeps no record of its running
// processes, so this puts one together from three things it can read:
//  - the operating system's process list (one PowerShell CIM call on Windows, ps elsewhere): the omp processes, their
//    start times and command lines. One started with --resume / --session / --restore <file or id> names its file; a
//    PID reused by a later process is told apart by its start time.
//  - the session files a plain omp writes: on macOS and Linux the process's folder (/proc/<pid>/cwd, lsof) matches the
//    cwd in a session file's header; on Windows, which does not tell a process's folder, OMP's own session lease (the
//    lock a writing omp holds until it exits, which omp gc probes too) says that some process writes a file, probed only
//    right after the file grew (its writer holds the lease by then, so a probe never takes it from an omp starting up).
//    Several omp processes that could own a file are matched by start order and marked uncertain: an uncertain process is
//    never closed without the user confirming its PID.
//  - the transcript's tail, read on from where the last read stopped: a turn is working (busy) while its last prompt has no
//    answer yet, a tool call has no result, or the file was written in the last 5 s; a tool call that waits is shown.
// It shows such a session as working or idle on the dashboards, keeps the panel from writing to it while the terminal
// has it (two writers fork the transcript), reads the terminal's turns into a panel session on the same file, and takes
// it over: the terminal omp is closed and the file opens in the panel (now, or once its turn ends).
//
// When the process list cannot be read, a file written in the last minute shows as live with no process (noProcess):
// take over then only opens it in the panel. A companion given its own sessions folder or OMP runtime (the tests, a
// sandbox) lists no processes unless it is also given options.ompProcessList.
import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { error, now, samePath } from './util.mjs';
import { readSessionHead, toolRecord, toolSummary } from './transcript.mjs';
import { ompSources, preheat } from './omp-sdk.mjs';
import { openOmpInPanel } from './routes/sessions.mjs';
import { PENDING_MS, DONE_MIN_MS, processAlive, iso, windowsProcesses, windowsStarts, unixProcesses, linuxArgv, sameStart, startMs, closeProcess, liveLoop, changeFeed, takeoverBook } from './cli-live-common.mjs';

const WIN=process.platform==='win32';
const TAIL_BYTES=256*1024,WRITE_BUSY_MS=5000,STALE_BUSY_MS=15*60000,TRACK_MS=60000,NO_PROCESS_MS=60000,WAIT_PUSH_MS=30000;
const DISCOVER_MS=WIN?4000:2000,DISCOVER_QUIET_MS=10000,SWEEP_MS=60000,SWEEP_UNWATCHED_MS=10000,LEASE_REPROBE_MS=10000;
// OMP's subcommands (cli-commands.ts) and its worker: none of them writes an interactive session.
const SUBCOMMANDS=new Set('launch acp auth auth-broker auth-gateway agents anonymize bench browser-relay cleanse collab commit completions __complete compress config dry-balance find gc grep gallery git grievances images if-bench install join login models plugin predict ps say clip play share session setup shell read render skill ssh stats stream update usage tiny-models token toks ttsr worktree search __omp_worker_daemon help version'.split(' '));
const FILE_FLAGS=['--resume','-r','--session','--restore'];
const NO_SESSION=new Set(['--no-session','--help','-h','--version','-v']);
const key=f=>{const r=path.resolve(f);return WIN?r.toLowerCase():r;};
// A command line split as a shell would (Windows: CommandLineToArgvW's quoting, enough for paths in double quotes).
function tokens(cmd){
 const out=[];let cur='',q='',has=false;
 for(const ch of String(cmd||'')){
  if(q){if(ch===q)q='';else cur+=ch;continue;}
  if(ch==='"'||(!WIN&&ch==="'")){q=ch;has=true;continue;}
  if(/\s/.test(ch)){if(cur||has)out.push(cur);cur='';has=false;continue;}
  cur+=ch;
 }
 if(cur||has)out.push(cur);
 return out;
}
const base=p=>String(p||'').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|js|mjs|ts)$/,'');
// An omp process's arguments after the program (bun or node running OMP's cli gives its script first), or null when the
// process is not OMP.
function ompArgs(argv){
 if(!argv.length)return null;
 const exe=base(argv[0]);
 if(exe==='omp')return argv.slice(1);
 if(exe==='bun'||exe==='node'){
  let i=1;while(i<argv.length&&argv[i].startsWith('-'))i++;
  const script=argv[i]||'';
  if(base(script)==='omp'||/coding-agent[\\/](src|dist)[\\/]cli\b/i.test(script))return argv.slice(i+1);
 }
 return null;
}
// What an omp's arguments say: {skip} for one that writes no interactive session, {value} for the file or id it opens.
function readArgs(args,raw){
 if(!args.length)return {};
 if(!args[0].startsWith('-')&&SUBCOMMANDS.has(args[0]))return {skip:true};
 let value;
 for(let i=0;i<args.length;i++){
  const a=args[i];
  if(NO_SESSION.has(a))return {skip:true};
  if(FILE_FLAGS.includes(a)&&args[i+1]&&!args[i+1].startsWith('-')){value=args[i+1];i++;continue;}
  const eq=FILE_FLAGS.find(f=>f.startsWith('--')&&a.startsWith(f+'='));if(eq)value=a.slice(eq.length+1);
 }
 // ps (macOS) joins arguments with spaces: a path with spaces comes back from the raw line, up to its .jsonl.
 if(value&&!/\.jsonl$/i.test(value)&&raw){const m=/(?:^|\s)(?:--resume|--session|--restore|-r)(?:=|\s+)(.+?\.jsonl)(?=\s|$)/i.exec(raw);if(m)value=m[1];}
 return {value};
}
const runCmd=(cmd,args)=>new Promise(resolve=>execFile(cmd,args,{timeout:5000,windowsHide:true},(e,out)=>resolve(e?'':String(out||''))));
// A process's folder: /proc on Linux, lsof's cwd entry on macOS; Windows does not tell.
async function processCwd(pid){
 if(process.platform==='linux'){try{return await fs.readlink('/proc/'+pid+'/cwd');}catch{return '';}}
 if(process.platform==='darwin'){const out=await runCmd('lsof',['-a','-p',String(pid),'-d','cwd','-Fn']);const l=out.split('\n').find(l=>l.startsWith('n'));return l?l.slice(1):'';}
 return '';
}
// A PID still runs the process that started at start (ps lstart or a FILETIME); taken as yes when that cannot be read.
async function stillSame(pid,start){
 if(!start)return true;
 if(WIN){const m=await windowsStarts([pid]);const t=m?.get(pid);return !m||(!!t&&sameStart(t,start));}
 const out=(await runCmd('ps',['-o','lstart=','-p',String(pid)])).trim().replace(/\s+/g,' ');
 return !out||out===start;
}

export function createOmpLive(ctx){
 const {options={}}=ctx;
 const root=()=>ctx.ompSessionsDir;
 // The tests and sandboxes (their own sessions folder, or a fake OMP runtime) list no processes unless given a list.
 const injected=typeof options.ompProcessList==='function';
 const enabled=injected||!(options.ompSessionsDir||options.omp);
 const files=new Map();     // key -> {file,size,mtime,changedAt,growAt,offset,state,head,lease,leaseAt}
 const procs=new Map();     // pid -> {pid,ppid,start,startMs,cwd,file?,plain}
 const owners=new Map();    // key -> {pid,start,startMs,uncertain,cwd}: plain processes, kept while they run
 const statusOf=new Map();  // key -> {status,since}
 const waitedOn=new Set();  // tool call ids a "waiting for you" push was sent for
 const book=takeoverBook(),feed=changeFeed('OMP live');
 let live=new Map(),procsOk=true,lastDiscover=0,lastSweep=0,leaseFn,changedNames=new Set(),discovering=null;
 const onFile=k=>(ctx.store?.sessions||[]).filter(s=>s.engine!=='claude'&&s.sessionFile&&key(s.sessionFile)===k);
 const panelOn=k=>{const all=onFile(k);return all.find(s=>!s.hidden)||all[0];};
 const panelRuns=k=>onFile(k).some(s=>ctx.runners?.get(s.id));
 // OMP's own lease probe (session-storage.ts), loaded once from the SDK the companion runs; null where it cannot load
 // (Node, an older OMP): files are then matched without it, as uncertain. Its files are read ahead first (preheat), as for
 // sessions: the import holds the event loop while it runs.
 async function lease(){
  if(leaseFn!==undefined)return leaseFn;
  leaseFn=null;
  if(!process.versions.bun||!enabled||injected)return leaseFn;
  try{const src=ompSources(ctx.ompEntry,ctx.dataDir)[0],f=path.join(src,'session','session-storage.ts');
   if(existsSync(f)){await preheat(src);const m=await import(pathToFileURL(f).href);if(typeof m.tryAcquireSessionLease==='function')leaseFn=m.tryAcquireSessionLease;}}
  catch(e){console.error('OMP live: the session lease cannot be probed:',e.message);}
  return leaseFn;
 }
 // true: another process holds the file's lease; false: none does; undefined: unknown. Never for a file the panel runs
 // (on Windows a probe from the process that holds it reads free).
 async function probe(f){
  const fn=await lease();if(!fn||panelRuns(key(f.file)))return undefined;
  const head=await headOf(f);if(!head?.id)return undefined;
  try{const h=fn(head.id);if(h){try{h.release();}catch{}return false;}return true;}catch{return undefined;}
 }
 async function headOf(f){if(f.head===undefined){f.head=null;try{f.head=await readSessionHead(f.file);}catch{}}return f.head;}
 // A file's size and time; changedAt when it changed since the last look, growAt when it grew (Windows can hold back a
 // file's write time while the writer keeps it open, its size not), byPanel when the panel ran OMP on it then.
 async function look(file,first=false){
  let st;try{st=await fs.stat(file);}catch{files.delete(key(file));return null;}
  if(!st.isFile())return null;
  const k=key(file);let f=files.get(k);
  if(!f){f={file,size:st.size,mtime:st.mtimeMs,changedAt:0,growAt:0,offset:-1,state:null,head:undefined};files.set(k,f);
   if(!first&&Date.now()-st.mtimeMs<TRACK_MS){f.changedAt=Date.now();f.growAt=Date.now();f.byPanel=panelRuns(k);}
   return f;}
  if(st.size!==f.size||st.mtimeMs!==f.mtime){if(st.size!==f.size){f.growAt=Date.now();f.byPanel=panelRuns(k);}f.changedAt=Date.now();if(st.size<f.size)f.offset=-1;f.size=st.size;f.mtime=st.mtimeMs;}
  return f;
 }
 // Every session file's size (the slow sweep; the folder watch names the ones that change in between).
 async function sweep(first=false){
  const dir=root();let dirs=[];try{dirs=await fs.readdir(dir,{withFileTypes:true});}catch{return;}
  const seen=new Set();
  await Promise.all(dirs.filter(d=>d.isDirectory()).map(async d=>{
   let names=[];try{names=await fs.readdir(path.join(dir,d.name));}catch{return;}
   for(const n of names)if(n.endsWith('.jsonl')){const p=path.join(dir,d.name,n);seen.add(key(p));await look(p,first);}
  }));
  for(const k of [...files.keys()])if(!seen.has(k))files.delete(k);
 }
 // The transcript read on from the last read (the last TAIL_BYTES the first time): who spoke last, how the last answer
 // stopped, the tool calls with no result yet, whether OMP recorded its exit.
 async function readTail(f){
  if(!f.state||f.offset<0){f.state={lastRole:'',stop:'',open:new Map(),exited:false,lastAt:0};f.offset=Math.max(0,f.size-TAIL_BYTES);f.cut=f.offset>0;}
  if(f.offset>=f.size)return;
  let fh;
  try{fh=await fs.open(f.file,'r');const len=Math.min(f.size-f.offset,8*1024*1024),buf=Buffer.alloc(len);const {bytesRead}=await fh.read(buf,0,len,f.offset);
   const chunk=buf.subarray(0,bytesRead);
   // Only whole lines: a line still being written is read with the next change.
   const last=chunk.lastIndexOf(10);if(last<0)return;
   let start=0;if(f.cut){start=chunk.indexOf(10)+1;f.cut=false;}
   const text=start<=last?chunk.subarray(start,last).toString('utf8'):'';f.offset+=last+1;
   for(const line of text.split('\n')){if(!line.trim())continue;let e;try{e=JSON.parse(line);}catch{continue;}apply(f.state,e);}
  }catch{}finally{await fh?.close().catch(()=>{});}
 }
 function apply(st,e){
  const at=Date.parse(e?.timestamp)||Date.now();
  if(e?.type==='message'&&e.message){const m=e.message;st.lastAt=Math.max(st.lastAt,at);
   if(m.role==='user'){st.lastRole='user';st.stop='';st.open.clear();st.exited=false;}
   else if(m.role==='assistant'){st.lastRole='assistant';st.stop=m.stopReason||'';for(const b of Array.isArray(m.content)?m.content:[])if(b?.type==='toolCall'&&b.id&&!st.open.has(b.id))st.open.set(b.id,{name:b.name,args:b.arguments,at});}
   else if(m.role==='toolResult'){st.lastRole='toolResult';st.open.delete(m.toolCallId);}
   return;}
  if(e?.type==='custom'&&e.customType==='tool_execution_start'&&e.data?.toolCallId){const d=e.data,had=st.open.get(d.toolCallId);st.open.set(d.toolCallId,{name:d.toolName||had?.name,args:d.args||had?.args,intent:d.intent,at:Date.parse(d.startedAt)||had?.at||at});return;}
  if(e?.type==='custom'&&e.customType==='session_exit'){st.exited=true;st.open.clear();st.lastAt=Math.max(st.lastAt,at);}
 }
 function statusFrom(f){
  const st=f.state,wrote=Math.max(f.changedAt,st?.lastAt||0);
  const turn=!!st&&!st.exited&&(st.lastRole==='user'||st.lastRole==='toolResult'||st.open.size>0||st.stop==='toolUse')&&Date.now()-wrote<STALE_BUSY_MS;
  return turn||Date.now()-f.changedAt<WRITE_BUSY_MS?'busy':'idle';
 }
 // The oldest tool call still running: shown once it waited PENDING_MS (an ask at once).
 function pendingOf(f){
  if(!f.state?.open.size)return null;
  let first=null;for(const [id,t] of f.state.open)if(!first||t.at<first.at)first={id,...t};
  if(!first||(first.name!=='ask'&&Date.now()-first.at<PENDING_MS))return null;
  let summary;try{summary=toolSummary(toolRecord(first.name,first.args||{},first.intent)).trim();}catch{summary=String(first.name||'tool');}
  return {id:first.id,name:first.name,at:first.at,summary:summary.replace(/\s+/g,' ').slice(0,300)};
 }
 async function listProcesses(){
  if(injected){try{return await options.ompProcessList();}catch{return null;}}
  if(WIN)return windowsProcesses("Name='omp.exe' OR ((Name='bun.exe' OR Name='node.exe') AND CommandLine LIKE '%coding-agent%')");
  const all=await unixProcesses();if(!all)return null;
  return all.filter(p=>/(^|\/)(omp|bun|node)$/.test(p.cmd.split(/\s+/)[0])||/coding-agent/.test(p.cmd));
 }
 // The omp processes now: which file each opens, or (plain) that it writes whatever session it started or switched to.
 async function discover(){
  const list=await listProcesses();lastDiscover=Date.now();
  if(!list){procsOk=false;return;}
  procsOk=true;
  const next=new Map();
  for(const p of list){
   if(!Number.isInteger(p.pid)||p.pid===process.pid||p.ppid===process.pid)continue;
   const old=procs.get(p.pid);
   if(old&&sameStart(old.start,String(p.start))){next.set(p.pid,old);continue;}
   const argv=(process.platform==='linux'&&!injected?await linuxArgv(p.pid):null)||p.argv||tokens(p.cmd);
   const args=ompArgs(argv);if(!args)continue;
   const said=readArgs(args,p.cmd);if(said.skip)continue;
   const cwd=p.cwd??(injected?'':await processCwd(p.pid));
   const x={pid:p.pid,ppid:p.ppid,start:String(p.start),startMs:startMs(p.start),cwd,plain:true};
   if(said.value){const file=await resolveValue(said.value,cwd);if(file){x.file=file;x.plain=false;}}
   next.set(p.pid,x);
  }
  procs.clear();for(const [k,v] of next)procs.set(k,v);
 }
 // --resume's value: a session file (inside the sessions folder) or an id (prefix), as OMP resolves it.
 async function resolveValue(v,cwd){
  if(/[\\/]|\.jsonl$/i.test(v)){
   const file=path.isAbsolute(v)?path.resolve(v):cwd?path.resolve(cwd,v):'';
   if(!file)return '';const rel=path.relative(root(),file);if(!rel||rel.startsWith('..')||path.isAbsolute(rel))return '';
   const f=files.get(key(file))||await look(file);return f?.file||'';
  }
  if(!/^[\w-]{4,}$/.test(v))return '';
  let best=null;for(const f of files.values()){const id=path.basename(f.file,'.jsonl').split('_').pop()||'';if(id.toLowerCase().startsWith(v.toLowerCase())&&(!best||f.mtime>best.mtime))best=f;}
  return best?.file||'';
 }
 // Plain processes to the files they write: a file that grew after the process started (on macOS and Linux one whose
 // header cwd is the process's folder; on Windows one whose lease another process holds). The process started last
 // before the file grew wins; more than one candidate (or no lease to ask) marks the match uncertain.
 async function matchPlain(){
  const plain=[...procs.values()].filter(p=>p.plain);
  for(const [k,o] of owners){const p=procs.get(o.pid);if(!p||!p.plain||!sameStart(p.start,o.start)||!files.has(k))owners.delete(k);}
  if(!plain.length)return;
  const explicit=new Set([...procs.values()].filter(p=>p.file).map(p=>key(p.file)));
  const fresh=[...files.entries()].filter(([k,f])=>!explicit.has(k)&&f.growAt&&!f.byPanel&&!panelRuns(k)&&Date.now()-f.growAt<TRACK_MS).sort((a,b)=>a[1].growAt-b[1].growAt);
  for(const [k,f] of fresh){
   // Matched already and not grown since: kept.
   if(owners.has(k)&&Date.now()-f.growAt>3000)continue;
   const cands=[];
   for(const p of plain){
    if(Number.isFinite(p.startMs)&&f.growAt<p.startMs-2000)continue;
    if(!WIN){const h=await headOf(f);if(!h?.cwd||!p.cwd||!samePath(path.resolve(h.cwd),path.resolve(p.cwd)))continue;}
    cands.push(p);
   }
   if(!cands.length)continue;
   let certain=cands.length===1;
   if(WIN){
    // Only right after the file grew: its writer holds the lease by then.
    if(Date.now()-f.growAt<3000&&(f.leaseAt===undefined||f.leaseAt<f.growAt)){f.lease=await probe(f);f.leaseAt=Date.now();}
    if(f.lease===false)continue;
    if(f.lease!==true)certain=false;
   }
   const latest=list=>list.sort((a,b)=>(b.startMs||0)-(a.startMs||0))[0];
   const busy=new Set([...owners.entries()].filter(([ok])=>ok!==k).map(([,o])=>o.pid));
   const pick=latest(cands.filter(p=>!busy.has(p.pid)))||latest(cands);
   // A process writes one session at a time: a newer file it grew moves it there.
   for(const [ok,o] of owners)if(ok!==k&&o.pid===pick.pid)owners.delete(ok);
   owners.set(k,{pid:pick.pid,start:pick.start,startMs:pick.startMs,cwd:pick.cwd,uncertain:!certain});
  }
 }
 function view(k){
  const v=live.get(k);if(!v)return undefined;
  return {engine:'omp',status:v.status,since:v.since,...(v.pid?{pid:v.pid}:{}),...(v.startedAt?{startedAt:v.startedAt}:{}),...(v.lastWrite?{lastWrite:v.lastWrite}:{}),...(v.pendingTool?{pendingTool:v.pendingTool}:{}),...(v.cwd?{cwd:v.cwd}:{}),...(v.uncertain?{uncertain:true}:{}),...(v.noProcess?{noProcess:true}:{}),...book.fields(k)};
 }
 async function scan(){
  if(!enabled||!root())return;
  const names=changedNames;changedNames=new Set();
  if(!lastSweep||Date.now()-lastSweep>(loop.watching()?SWEEP_MS:SWEEP_UNWATCHED_MS)){await sweep(!lastSweep);lastSweep=Date.now();}
  else{
   // Session files only: <project folder>/<file>.jsonl (a subagent's transcript sits a level deeper).
   for(const n of names){const p=path.resolve(root(),n),rel=path.relative(root(),p);if(p.endsWith('.jsonl')&&!rel.startsWith('..')&&rel.split(/[\\/]/).length===2)await look(p);}
   // The files that count now are looked at every tick, whatever the watch says.
   const watchList=new Set([...live.keys(),...owners.keys(),...[...procs.values()].filter(p=>p.file).map(p=>key(p.file))]);
   for(const [k,f] of files)if(f.changedAt&&Date.now()-f.changedAt<TRACK_MS)watchList.add(k);
   for(const k of watchList){const f=files.get(k);if(f)await look(f.file);}
  }
  const grew=[...files.entries()].some(([k,f])=>f.growAt>lastDiscover&&!f.byPanel&&!panelRuns(k));
  const quiet=!live.size&&!grew;
  if(!lastDiscover||grew||Date.now()-lastDiscover>=(quiet?DISCOVER_QUIET_MS:DISCOVER_MS)){
   if(!discovering)discovering=discover().finally(()=>{discovering=null;});
   await discovering;
  }
  // A process gone between listings drops out at once.
  for(const pid of [...procs.keys()])if(!processAlive(pid))procs.delete(pid);
  if(procsOk)await matchPlain();else owners.clear();
  const prev=live,next=new Map();
  const add=(k,x)=>{const f=files.get(k);if(f)next.set(k,{file:f.file,...x});};
  for(const p of procs.values())if(p.file){const k=key(p.file),had=next.get(k);if(had&&(had.startMs||0)>=(p.startMs||0))continue;add(k,{pid:p.pid,start:p.start,startMs:p.startMs,startedAt:iso(p.startMs),cwd:p.cwd||undefined});}
  for(const [k,o] of owners)if(!next.has(k))add(k,{pid:o.pid,start:o.start,startMs:o.startMs,startedAt:iso(o.startMs),cwd:o.cwd||undefined,uncertain:o.uncertain});
  if(!procsOk)for(const [k,f] of files)if(f.changedAt&&Date.now()-f.changedAt<NO_PROCESS_MS&&!f.byPanel&&!panelRuns(k)){
   if(Date.now()-f.growAt<3000&&(f.leaseAt===undefined||Date.now()-f.leaseAt>LEASE_REPROBE_MS)){f.lease=await probe(f);f.leaseAt=Date.now();}
   add(k,{noProcess:true,held:f.lease===true});
  }
  const changed=[];
  for(const [k,v] of next){
   const f=files.get(k);await readTail(f);
   v.status=statusFrom(f);
   const lastAt=Math.max(f.changedAt,f.state?.lastAt||0,f.mtime||0);v.lastWrite=iso(lastAt);
   const s=statusOf.get(k);if(!s||s.status!==v.status)statusOf.set(k,{status:v.status,since:s?now():iso(v.status==='busy'?(f.state?.lastAt||lastAt):lastAt)||now()});
   v.since=statusOf.get(k).since;
   const pend=v.status==='busy'?pendingOf(f):null;
   if(pend){v.pendingTool=pend.summary;
    // "OMP is waiting for you": once per tool call, for an ask or a call that waited WAIT_PUSH_MS.
    if(!waitedOn.has(pend.id)&&(pend.name==='ask'||Date.now()-pend.at>=WAIT_PUSH_MS)){waitedOn.add(pend.id);while(waitedOn.size>500)waitedOn.delete(waitedOn.values().next().value);void notify(k,'omp-waiting',pend.summary).catch(()=>{});}}
   if(prev.get(k)?.lastWrite!==v.lastWrite)changed.push(k);
  }
  for(const k of [...statusOf.keys()])if(!next.has(k))statusOf.delete(k);
  live=next;
  book.prune();
  for(const [k,p] of prev){
   const v=next.get(k);
   // A turn that worked at least 10 s says so; a session whose terminal quit gets its last turns read into the panel.
   if(p.status==='busy'&&v&&v.status!=='busy'&&Date.now()-Date.parse(p.since)>=DONE_MIN_MS)void notify(k,'omp-done').catch(()=>{});
   if(!v)changed.push(k);
  }
  for(const [k,t] of book.pending)if(t.state==='idle'&&next.get(k)?.status!=='busy')void takeNow(k,t.file,true).catch(()=>{});
  for(const k of changed)syncPanel(k);
  bump();
 }
 // A panel session on the file that the panel is not running: the terminal's new turns are read in.
 function syncPanel(k){
  const s=panelOn(k);if(!s||ctx.runners?.get(s.id)?.alive||!ctx.syncFromFile)return;
  void ctx.lock(s.id,async()=>{if(ctx.runners?.get(s.id)?.alive)return;await ctx.syncFromFile(s);}).catch(()=>{});
 }
 // _cliLive: never saved (store.mjs leaves out _ fields); a new object only when it changed, so polls send only changes.
 // conflict: the panel runs this file too, so two OMPs write the same transcript.
 function markPanel(){
  for(const s of ctx.store?.sessions||[]){if(s.engine==='claude'||!s.sessionFile)continue;
   const v=view(key(s.sessionFile)),next=v?{...v,...(ctx.runners?.get(s.id)?.alive?{conflict:true}:{})}:undefined;
   if(JSON.stringify(next)!==JSON.stringify(s._cliLive)){if(next)s._cliLive=next;else delete s._cliLive;}}
 }
 function bump(){markPanel();feed.update([[...live.keys()].sort().map(k=>[live.get(k).file,view(k)]),[...book.taken.entries()]]);}
 async function notify(k,kind,detail){
  const f=files.get(k),s=panelOn(k);if(!f)return;
  const head=await headOf(f);
  const title=(s?.title||head?.title||head?.preview||'OMP session').slice(0,80);
  // sessionId: the panel session, or the OMP session's id (short: the push's collapse id is at most 64 bytes).
  ctx.push?.notify?.({sessionId:s?.id||String(head?.id||path.basename(f.file,'.jsonl')).slice(0,36),title,kind,detail:kind==='omp-done'?'OMP finished its turn in a terminal.':'OMP waits on '+(detail||'a tool call')+' in a terminal.',extra:{file:f.file,engine:'omp'}});
 }
 // Closes the terminal omp (asked, then after 5 s by force; on Windows at once) and opens the file in the panel. auto: a
 // takeover that waited for the turn to end; its failure stays on the row (takeoverError) until cancelled or tried again.
 function takeNow(k,file,auto=false){
  return ctx.lock('omp-takeover:'+k,async()=>{
   const pending=book.get(k);if(auto&&pending?.state!=='idle')return panelOn(k);
   book.set(k,{file,requestedAt:pending?.requestedAt||now(),state:'running'});bump();
   try{
    const v=live.get(k);let pid,cut=false;
    if(v?.pid&&processAlive(v.pid)){
     if(!injected&&!await stillSame(v.pid,v.start))throw error('PID '+v.pid+' now belongs to another process: OMP in the terminal already quit. Try again.',409);
     pid=v.pid;cut=v.status==='busy';
     if(!await closeProcess(pid))throw error('Could not close OMP in the terminal (PID '+pid+'). Quit it there and try again.',500);
    }
    const {s}=await openOmpInPanel(ctx,file,{takeover:{pid,cut}});
    book.done(k,s.id,now());
    await loop.tick();return s;
   }catch(e){if(auto)book.set(k,{file,requestedAt:pending?.requestedAt||now(),state:'error',error:e.message});else book.delete(k);bump();throw e;}
  });
 }
 // Take over now, or (when 'idle') once the terminal's turn ends. pid: the process the user confirmed, needed when the
 // match is uncertain. A file no terminal has open (or none could be found) just opens in the panel.
 async function takeover(file,when='now',{pid}={}){
  if(!['now','idle'].includes(when))throw error('when must be now or idle.');
  if(!enabled)throw error('Live OMP watching is off in this companion.',503);
  if(!await fs.stat(file).catch(()=>null))throw error('Session file not found.',404);
  const k=key(file);
  await loop.tick();
  const v=live.get(k);
  if(v?.uncertain){
   if(when==='idle')throw error('Which terminal process has this session is not certain: take it over now and confirm its PID.',409);
   if(Number(pid)!==v.pid)throw error('Which terminal process has this session is not certain: confirm PID '+v.pid+' to close it.',409);
  }
  if(v?.pid&&when==='idle'&&v.status==='busy'){book.set(k,{file:v.file,requestedAt:now(),state:'idle'});bump();return {pending:true,live:view(k)};}
  return {session:await takeNow(k,v?.file||file),...(v?.noProcess?{noProcess:true}:{})};
 }
 async function cancelTakeover(file){
  const k=key(file),t=book.get(k);
  if(t?.state==='running')throw error('The takeover is already under way.',409);
  book.delete(k);bump();return {live:view(k)};
 }
 const loop=liveLoop({name:'OMP live',dir:()=>enabled?root():'',recursive:true,scan,onEvent:(type,name)=>{if(name)changedNames.add(String(name));}});
 const fileOf=k=>live.get(k)?.file||book.get(k)?.file||files.get(k)?.file||k;
 return {ompLive:{
  start:()=>loop.start(),
  stop(){loop.stop();feed.clear();procs.clear();owners.clear();files.clear();live=new Map();statusOf.clear();for(const [k,t] of [...book.pending])if(t.state!=='running')book.delete(k);},
  tick:()=>loop.tick(),
  takeover,cancelTakeover,
  enabled:()=>enabled,
  liveOf:file=>file?view(key(file)):undefined,
  // Whether an omp outside the panel has this file open now (the panel must not write to it).
  terminalHolds:file=>{const v=file&&live.get(key(file));if(!v)return false;if(v.noProcess)return !!v.held;return processAlive(v.pid);},
  all:()=>({rev:feed.rev(),sessions:Object.fromEntries([...live.keys()].map(k=>[live.get(k).file,view(k)])),taken:Object.fromEntries([...book.taken.entries()].map(([k,x])=>[fileOf(k),x]))}),
  onChange:feed.onChange,
 }};
}

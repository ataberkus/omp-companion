// What the watchers of sessions open outside the panel share (claude-live.mjs: Claude Code; omp-live.mjs: OMP): telling a
// running process from a dead one or from a later process on the same PID, the operating system's process list, closing
// a terminal process for a takeover, the watch-and-poll loop, the change feed the dashboards poll by revision, and the
// takeover book ('idle' waits for the turn to end, 'running', 'error' stays until cancelled or tried again).
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { watch } from 'node:fs';

export const POLL_MS=2000,DEBOUNCE_MS=150,KILL_WAIT_MS=5000,FORCE_WAIT_MS=3000,PENDING_MS=5000,DONE_MIN_MS=10000,DONE_KEEP_MS=120000;
// EPERM: the process exists but belongs to another user.
export function processAlive(pid){if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}}
export const iso=ms=>Number.isFinite(ms)&&ms>0?new Date(ms).toISOString():undefined;
const powershell=(command,timeout=15000)=>new Promise(resolve=>{
 execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout,maxBuffer:8*1024*1024},(e,out)=>resolve({error:e,out:String(out||'')}));
});
// Windows: each PID's start time as a FILETIME (100 ns since 1601), the unit Claude Code writes as procStart. Null when
// PowerShell could not answer: the PIDs are then taken as they are rather than dropped.
export async function windowsStarts(pids){
 const filter=pids.map(p=>'ProcessId='+p).join(' OR ');
 const {error:e,out}=await powershell(`Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { "$($_.ProcessId) $($_.CreationDate.ToFileTimeUtc())" }`);
 const m=new Map();for(const l of out.split(/\r?\n/)){const [p,t]=l.trim().split(/\s+/);if(/^\d+$/.test(p||'')&&/^\d+$/.test(t||''))m.set(Number(p),t);}
 return e&&!m.size?null:m;
}
// Windows: the processes a WQL filter selects, one PowerShell call for all of them: {pid, ppid, name, start (FILETIME),
// cmd, its line breaks as spaces}. Null when PowerShell could not answer (the caller falls back to what the transcripts say).
export async function windowsProcesses(wql){
 const {error:e,out}=await powershell(`Get-CimInstance Win32_Process -Filter "${wql}" | ForEach-Object { "$($_.ProcessId)\t$($_.ParentProcessId)\t$($_.Name)\t$($_.CreationDate.ToFileTimeUtc())\t$($_.CommandLine -replace '[\\r\\n]+',' ')" }`);
 if(e&&!out.trim())return null;
 const list=[];for(const l of out.split(/\r?\n/)){const [p,pp,name,t,...rest]=l.split('\t');if(!/^\d+$/.test(p||'')||!/^\d+$/.test(t||''))continue;list.push({pid:Number(p),ppid:Number(pp)||0,name:name||'',start:t,cmd:rest.join('\t').trim()});}
 return list;
}
// macOS and Linux: every process with its parent, start time (ps lstart, to the second) and command line; on Linux the
// arguments come from /proc/<pid>/cmdline as they were given (ps joins them with spaces). Null when ps failed.
export function unixProcesses(){
 return new Promise(resolve=>{
  execFile('ps',['-axo','pid=,ppid=,lstart=,command='],{timeout:10000,maxBuffer:16*1024*1024,env:{...process.env,LC_ALL:'C'}},(e,out)=>{
   if(e&&!out)return resolve(null);
   const list=[];
   for(const l of String(out).split('\n')){const m=/^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(l);if(m)list.push({pid:Number(m[1]),ppid:Number(m[2]),start:m[3].replace(/\s+/g,' '),cmd:m[4],name:m[4].split(/\s+/)[0].split('/').pop()});}
   resolve(list);
  });
 });
}
export async function linuxArgv(pid){try{const raw=await readFile(`/proc/${pid}/cmdline`,'utf8');return raw.split('\0').filter(Boolean);}catch{return null;}}
// CIM reports microseconds, procStart 100 ns ticks: within a millisecond is the same process. Elsewhere start times are
// compared as the strings ps prints.
export const sameStart=(a,b)=>{if(/^\d+$/.test(String(a))&&/^\d+$/.test(String(b))){try{const d=BigInt(a)-BigInt(b);return (d<0n?-d:d)<10000n;}catch{return true;}}return String(a)===String(b);};
// A process start (a Windows FILETIME or ps's lstart) as epoch milliseconds.
export const startMs=s=>/^\d+$/.test(String(s||''))?Number(BigInt(s)/10000n)-11644473600000:Date.parse(s||'');
export const waitGone=async(pid,ms)=>{for(const end=Date.now()+ms;Date.now()<end;){if(!processAlive(pid))return true;await new Promise(r=>setTimeout(r,100));}return !processAlive(pid);};
// Closes a terminal process for a takeover: asked to quit, then after KILL_WAIT_MS once more by force. On Windows the first
// request already ends it (process.kill is TerminateProcess). Resolves whether it is gone.
export async function closeProcess(pid){
 try{process.kill(pid);}catch(e){if(e.code==='ESRCH')return true;return false;}
 if(await waitGone(pid,KILL_WAIT_MS))return true;
 try{process.kill(pid,'SIGKILL');}catch{}
 return waitGone(pid,FORCE_WAIT_MS);
}
// One scan at a time (a change during a scan runs one more), started by a folder watch (debounced) and a slow poll that
// covers watches some setups miss and folders that do not exist yet.
export function liveLoop({name,dir,recursive=false,scan,onEvent,pollMs=POLL_MS}){
 let watcher=null,timer=null,debounce=null,running=null,again=false,stopped=true;
 async function tick(){
  if(running){again=true;return running;}
  running=(async()=>{try{do{again=false;await scan();}while(again&&!stopped);}catch(e){console.error(name+' scan failed:',e.message);}finally{running=null;}})();
  return running;
 }
 function watchDir(){
  const d=dir();if(watcher||!d)return;
  try{watcher=watch(d,{persistent:false,recursive},(type,file)=>{onEvent?.(type,file);clearTimeout(debounce);debounce=setTimeout(()=>void tick(),DEBOUNCE_MS);debounce.unref?.();});watcher.on('error',()=>{try{watcher?.close();}catch{}watcher=null;});}
  catch{watcher=null;}
 }
 return {
  tick,
  start(){if(!dir()||!stopped)return;stopped=false;watchDir();timer=setInterval(()=>{if(stopped)return;if(!watcher)watchDir();void tick();},pollMs);timer.unref?.();void tick();},
  stop(){stopped=true;clearInterval(timer);clearTimeout(debounce);try{watcher?.close();}catch{}watcher=null;},
  watching:()=>!!watcher,
  stopped:()=>stopped,
 };
}
// The revision the dashboards poll: a new one only when what they see changed.
export function changeFeed(label){
 const listeners=new Set();let tag='',rev=0;
 return {
  rev:()=>rev,
  update(state){const t=JSON.stringify(state);if(t===tag)return false;tag=t;rev++;for(const cb of listeners){try{cb();}catch(e){console.error(label+' listener failed:',e);}}return true;},
  onChange(cb){listeners.add(cb);return ()=>listeners.delete(cb);},
  clear(){listeners.clear();},
 };
}
// Takeovers by key: {file, requestedAt, state: 'idle' | 'running' | 'error', error, ...}; taken: those done in the last
// two minutes ({id: the panel session, at}), so a dashboard can say so.
export function takeoverBook(){
 const pending=new Map(),taken=new Map();
 return {
  pending,taken,
  get:k=>pending.get(k),
  set:(k,v)=>pending.set(k,v),
  delete:k=>pending.delete(k),
  done(k,id,at){pending.delete(k);taken.set(k,{id,at});},
  prune(){for(const [k,x] of taken)if(Date.now()-Date.parse(x.at)>DONE_KEEP_MS)taken.delete(k);},
  // The fields a live view adds for a key's takeover.
  fields(k){const t=pending.get(k);return t?{takeover:t.state,...(t.error?{takeoverError:t.error}:{})}:{};},
 };
}

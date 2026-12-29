// Letting go of a folder before it is deleted (workspaces.mjs releaseFolder). On Windows a folder cannot be renamed away
// while a process has its working directory or an open file in it, and ending a process does not end its children (git.exe's
// wrapper and the git it starts, a shell and the commands it ran, npx or uvx and the server they started): what the
// companion started for the folder is ended as whole trees, and waited for until it has exited.
import { windowsProcesses, unixProcesses, processAlive, sameStart, startMs } from '../cli/cli-live-common.mjs';

const win=process.platform==='win32';
// Every process as {pid, ppid, start, cmd}; null when the operating system's list could not be read.
const processList=()=>win?windowsProcesses('ProcessId > 0'):unixProcesses();
// The processes of list in the trees under roots (PIDs), roots included. A child counts only when it started no earlier
// than its parent: Windows reuses PIDs, and a process keeps naming a parent that has exited, whose PID may be another's now.
function trees(list,roots){
 const kids=new Map(),byPid=new Map();
 for(const p of list){byPid.set(p.pid,p);const k=kids.get(p.ppid);if(k)k.push(p);else kids.set(p.ppid,[p]);}
 const out=new Map(),todo=roots.map(pid=>byPid.get(pid)).filter(Boolean);
 while(todo.length){
  const p=todo.pop();if(out.has(p.pid))continue;out.set(p.pid,p);
  for(const c of kids.get(p.pid)||[])if(c.pid!==p.pid&&!(startMs(c.start)<startMs(p.start)))todo.push(c);
 }
 return [...out.values()];
}
// Whether a command line names dir or a path inside it: dir followed by a separator, a quote, white space or the end.
function names(cmd,dir){
 const norm=v=>{v=String(v||'').replace(/\\/g,'/');return win?v.toLowerCase():v;};
 const c=norm(cmd),d=norm(dir).replace(/\/+$/,'');
 if(!d)return false;
 for(let i=c.indexOf(d);i>=0;i=c.indexOf(d,i+1)){const next=c[i+d.length];if(next===undefined||next==='/'||next==='"'||next==='\''||/\s/.test(next))return true;}
 return false;
}
/**
 * Runs stop, which asks what the companion runs for dir to quit, then ends by force whatever of it is left and resolves
 * once all of that has exited (true), or after ms (false). What counts: the trees under roots() (PIDs the companion started
 * for dir), read before stop, as stopping a process orphans its children, and again after it (shells kept for their
 * background jobs show up only then); and the companion's other descendants whose command line names dir, with their trees.
 * watch: read the process list even when roots() has none, as something running inside the companion may have started
 * processes for dir. hosts(): the session hosts' PIDs, whose processes are the companion's too. Never the companion itself, and nothing outside its own process tree.
 */
export async function releaseProcesses(dir,{roots,stop,watch=false,ms=5000,hosts=()=>[]}){
 const own=p=>p.pid!==process.pid&&!hosts().includes(p.pid);
 // The companion's descendants in a list: roots are taken only among them, so a PID reused by another process never is.
 const mine=list=>trees(list,[process.pid,...hosts()]).filter(own),ours=(list,pids)=>{const m=new Set(mine(list).map(p=>p.pid));return pids.filter(pid=>m.has(pid));};
 const first=await roots();
 const before=first.length||watch?await processList():null;
 const doomed=new Map(),add=list=>{for(const p of list)if(own(p))doomed.set(p.pid,p);};
 if(before){
  add(trees(before,ours(before,first)));
  add(trees(before,mine(before).filter(p=>names(p.cmd,dir)).map(p=>p.pid)));
 }
 await stop();
 const later=await roots();
 if(!doomed.size&&!later.length)return true;
 const after=await processList();
 if(!after)return false;
 // Still running: the same process (PID and start time) as before, with what it or a late root has started since.
 const left=trees(after,[...[...doomed.values()].filter(p=>after.some(q=>q.pid===p.pid&&sameStart(q.start,p.start))).map(p=>p.pid),...ours(after,later)]).filter(own);
 for(const p of left)try{process.kill(p.pid,'SIGKILL');}catch{}
 for(const end=Date.now()+ms;left.some(p=>processAlive(p.pid))&&Date.now()<end;)await new Promise(r=>setTimeout(r,100));
 return !left.some(p=>processAlive(p.pid));
}

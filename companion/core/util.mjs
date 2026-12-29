// Shared leaf helpers for every companion module: timestamps, HTTP-facing errors (error() carries the status the
// router answers with), input validation, paths and atomic file writes. Imports nothing from the companion.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
export const exec=promisify(execFile);
// Ends a child and everything it started, and resolves once they were told to stop. Killing only the child would leave
// its own children running (and holding locks).
export async function killTree(child){
 if(process.platform==='win32'){
  // An exited child's PID may already belong to another process.
  if(child.exitCode===null&&child.signalCode===null)await exec('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true}).catch(()=>child.kill());
  return;
 }
 // Every process is paused before its children are listed, so none can start another one unseen.
 const tree=new Set(),signal=(pid,name)=>{try{process.kill(pid,name);}catch{}};
 for(let found=child.exitCode===null&&child.signalCode===null?[child.pid]:[];found.length;){
  for(const pid of found){tree.add(pid);signal(pid,'SIGSTOP');}
  const {stdout}=await exec('ps',['-A','-o','pid=,ppid=']).catch(()=>({stdout:''}));
  found=stdout.trim().split('\n').map(l=>l.trim().split(/\s+/).map(Number)).filter(([pid,parent])=>tree.has(parent)&&!tree.has(pid)).map(([pid])=>pid);
 }
 for(const pid of tree)signal(pid,'SIGKILL');
}
/** exec whose timeout ends the whole process tree before it rejects, with timedOut set on the error. */
export function execTree(cmd,args,{timeout,...options}){
 return new Promise((resolve,reject)=>{
  let timer,killing;
  const child=execFile(cmd,args,options,async(e,stdout,stderr)=>{
   clearTimeout(timer);
   await killing;
   if(e)reject(Object.assign(e,{stdout,stderr,timedOut:!!killing}));else resolve({stdout,stderr});
  });
  // Without a PID it never started; the callback reports why. Closing the pipes settles it even if something kept them open.
  if(child.pid)timer=setTimeout(()=>{killing=killTree(child).finally(()=>{child.stdout?.destroy();child.stderr?.destroy();});},timeout);
 });
}
export const now=()=>new Date().toISOString();
export const error=(message,status=400)=>Object.assign(new Error(message),{status});
// Whether p is dir or a path inside it (case-insensitively on Windows, as path.relative compares there).
export const within=(p,dir)=>{if(!p||!dir)return false;const r=path.relative(path.resolve(dir),path.resolve(p));return r===''||(!r.startsWith('..')&&!path.isAbsolute(r));};
export function text(value,name,max=10000){if(typeof value!=='string'||!value.trim()||value.length>max)throw error(`${name} is required (maximum ${max} characters).`);return value.trim();}
export function contentText(content){if(typeof content==='string')return content;return Array.isArray(content)?content.filter(c=>c?.type==='text').map(c=>c.text).join('\n'):'';}
// OMP's antigravity-cli provider relays the Antigravity CLI's own request failures ("⚠ API error (attempt N): RESOURCE_EXHAUSTED
// (code 429): …") as reply text, so a quota or provider failure reads as an answer. A reply whose text is only those lines is
// that failure, its last line the CLI's final attempt. Thinking beside it changes nothing; a tool call or image means the model
// acted, and a line quoted among other text is an answer.
// Antigravity answers 429 for a request carrying OMP's own system prompt, by its text rather than its size: the same prompt
// through a plain ACP client fails, a short one passes, and any other provider answers. Retrying does not clear it.
const AGY_ERROR=/^⚠ API error \(attempt \d+\): /;
const AGY_QUOTA_HINT=' Antigravity rejects this client\u2019s system prompt at the account tier: sign in to Google models with an API key, or choose another provider for this session.';
// Headless `agy -p` ends a run whose tool needed a permission it cannot prompt for with "<agent>: no output produced — a tool
// required the "command" permission … Add an allow-rule under permissions.allow in settings.json … or re-run with
// --dangerously-skip-permissions". That is a failed run, never an answer, and its remedies are outside this app (and unsafe),
// so it reads as the one thing the user can do here.
export const AGY_DENIED='Antigravity CLI blocked a tool it asked for and gave no answer. Retry, or switch the model or engine.';
export function antigravityDenial(text){
 const t=String(text||'');
 return /\bno output produced\b/i.test(t)&&/permission/i.test(t)||/--dangerously-skip-permissions|permissions\.allow\b/.test(t)?AGY_DENIED:'';
}
export function antigravityFailure(m){
 if(m?.provider!=='antigravity-cli'||!Array.isArray(m.content)||m.content.some(b=>!['text','thinking','redactedThinking'].includes(b?.type)))return;
 const text=contentText(m.content),lines=text.split('\n').map(l=>l.trim()).filter(Boolean);
 if(!lines.length)return;
 if(lines.length<=3&&/^[\w.-]+: no output produced\b/i.test(lines[0])&&antigravityDenial(text))return AGY_DENIED;
 if(!lines.every(l=>AGY_ERROR.test(l)))return;
 const why=lines.at(-1).slice(2);
 return `Antigravity CLI: ${why}${/RESOURCE_EXHAUSTED/.test(why)?AGY_QUOTA_HINT:''}`;
}
export const samePath=(a,b)=>{const n=v=>path.resolve(v||'');return process.platform==='win32'?n(a).toLowerCase()===n(b).toLowerCase():n(a)===n(b);};
export async function resolveDir(value){let dir=text(value,'Directory path',4000);if(dir==='~'||dir.startsWith('~/')||dir.startsWith('~\\'))dir=path.join(os.homedir(),dir.slice(2));if(!path.isAbsolute(dir))throw error('Use an absolute directory path.');let stat;try{dir=await fs.realpath(dir);stat=await fs.stat(dir);}catch{throw error('Directory does not exist on this machine.');}if(!stat.isDirectory())throw error('Path must be a directory.');return dir;}
export const exists=p=>fs.access(p).then(()=>true,()=>false);
export const clip=(v,n)=>{const s=typeof v==='string'?v:JSON.stringify(v??{},null,1);return s.length>n?s.slice(0,n)+`\n… (${s.length-n} more characters)`:s;};
// Leaves an already-current file untouched (opening it for write can fail with EPERM on Windows, e.g. under a
// restricted token); otherwise replaces it atomically so it is never missing or half-written. Errors propagate:
// a stale Enhance lockdown overlay must not be served.
export async function syncFile(file,content){
 if(await fs.readFile(file,'utf8').then(c=>c===content,()=>false))return;
 const tmp=`${file}.${process.pid}.tmp`;
 try{await fs.writeFile(tmp,content,{mode:0o600});await fs.rename(tmp,file);}
 catch(e){await fs.rm(tmp,{force:true}).catch(()=>{});throw e;}
}
// Windows: antivirus/indexers briefly lock workspace.json, making rename fail with EPERM/EACCES/EBUSY; retry like graceful-fs.
export const replaceFile=async(from,to)=>{for(let i=0;;i++){try{return await fs.rename(from,to);}catch(e){if(i>=20||!['EPERM','EACCES','EBUSY'].includes(e.code))throw e;await new Promise(r=>setTimeout(r,50*(i+1)));}}};

/** A string as it is, anything else as the empty string. */
export const str = v => typeof v === 'string' ? v : '';
// Results are copies, so the companion never holds (or mutates) OMP's live objects.
/** A copy with only what JSON keeps. */
export const plain = v => v === undefined || v === null ? v ?? null : JSON.parse(JSON.stringify(v));
/** The text of an error. */
export const message = e => e instanceof Error ? e.message : String(e);

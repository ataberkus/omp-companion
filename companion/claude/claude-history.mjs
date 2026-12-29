// Claude Code's own session history (~/.claude/projects/<folder>/<session id>.jsonl): listing it beside OMP's history,
// previewing and resuming a transcript as a Claude Code session in the panel, and importing one into OMP's session store
// with OMP's own Claude importer (--from-claude, without its terminal picker).
//
// Reads are lazy: a file's head gives its folder, start and first prompt, its tail (readTail) its last activity, title and
// model; message counts stream through the file once per change. Malformed and huge lines are skipped, and rows are cached
// by size and mtime (and on disk) so a listing reads only what changed.
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { fileURLToPath } from 'node:url';
import { error, text, clip, replaceFile } from '../core/util.mjs';
import { readTail, toolRecord, toolSummary, editFiles, cleanTitle } from '../sessions/transcript.mjs';
import { CLAUDE_EDITS, claudeToolName, claudeToolArgs, toolIntent, claudeEditDetails, claudeResultContent } from './claude-tools.mjs';
import { cardImages, promptImages } from '../media/images.mjs';
import { ompSources } from '../omp/omp-sdk.mjs';
import { jsonRecords } from '../core/json-lines.mjs';

// MAX_LINE: a tool result carrying an image read holds it as base64 twice (the result and toolUseResult), up to ~5 MB each.
const HEAD_BYTES=128*1024,CWD_SCAN_BYTES=64*1024*1024,TAIL_BYTES=512*1024,PREVIEW_BYTES=8*1024*1024,MAX_LINE=16*1024*1024,COUNT_MAX=256*1024*1024;
// ~/.claude, the folder of the login claude runs with: claudeEnv (claude-cli.mjs) does not pass CLAUDE_CONFIG_DIR on.
export const claudeConfigDir=()=>path.resolve(path.join(os.homedir(),'.claude'));
export const claudeProjectsDir=()=>path.join(claudeConfigDir(),'projects');
const str=v=>typeof v==='string'?v:'';
// JSON lines of a chunk; the first is dropped when the chunk starts mid-line, the last when it ends mid-line.
function records(chunk,{cutStart=false,cutEnd=false}={}){
 const lines=chunk.split('\n');if(cutStart)lines.shift();if(cutEnd)lines.pop();
 const out=[];for(const l of lines){if(!l||l.length>MAX_LINE)continue;try{const v=JSON.parse(l);if(v&&typeof v==='object')out.push(v);}catch{}}
 return out;
}
// A user record's own words: none for tool results, meta records and the CLI's command wrappers. A subagent's records
// (isSidechain) count only when its own transcript is read (sidechain). System reminders the panel adds to a prompt (a
// todo list edited in the panel, claude-runner.mjs setTodos) are not part of what the user wrote.
function promptText(r,sidechain=false){
 if(r?.type!=='user'||r.isMeta||(r.isSidechain&&!sidechain))return '';
 const c=r.message?.content;
 const t=(typeof c==='string'?c:Array.isArray(c)&&!c.some(b=>b?.type==='tool_result')?c.filter(b=>b?.type==='text').map(b=>str(b.text)).join('\n'):'').replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g,'');
 const cmd=/<command-name>([^<]*)<\/command-name>/.exec(t);
 if(cmd){const args=/<command-args>([^<]*)<\/command-args>/.exec(t)?.[1]||'';return (cmd[1].trim()+' '+args.trim()).trim();}
 if(/^\s*<(local-command-|command-message|system-reminder)/.test(t)||/^Caveat: /.test(t))return '';
 return t.trim();
}
const titleOf=r=>r?.type==='custom-title'?str(r.customTitle):r?.type==='ai-title'?str(r.aiTitle):r?.type==='summary'?str(r.summary):'';
// The first "cwd" any record in the file names, streamed: a transcript whose head is one huge record (a pasted file, a
// resumed summary) has none there, and its row would land in an unnamed sidebar group.
async function scanCwd(file){
 let rest='',read=0;
 for await(const chunk of createReadStream(file,{encoding:'utf8',highWaterMark:1<<20})){
  const text=rest+chunk,m=/"cwd":("(?:[^"\\]|\\.){1,4000}")/.exec(text);
  if(m){try{return JSON.parse(m[1]);}catch{return '';}}
  rest=text.slice(-8200);read+=chunk.length;if(read>CWD_SCAN_BYTES)break;
 }
 return '';
}
async function readHead(file,bytes){const h=await fs.open(file,'r');try{const buf=Buffer.alloc(bytes);const {bytesRead}=await h.read(buf,0,bytes,0);return buf.subarray(0,bytesRead).toString('utf8');}finally{await h.close();}}
// User prompts and assistant messages in a file, streamed (never held whole). Assistant blocks of one message share its id.
async function countMessages(file){
 let n=0,rest='',last='';
 const kind=l=>{const h=l.slice(0,600);if(h.includes('"isSidechain":true'))return;
  if(h.includes('"type":"user"')){if(!l.includes('"tool_result"')&&!l.includes('"isMeta":true')&&!l.includes('<local-command-'))n++;return;}
  if(h.includes('"type":"assistant"')||l.slice(0,4000).includes('"type":"assistant"')){const id=/"id":"(msg_[^"]+)"/.exec(l.slice(0,8000))?.[1]||l.slice(0,80);if(id!==last){n++;last=id;}}};
 for await(const chunk of createReadStream(file,{encoding:'utf8',highWaterMark:1<<20})){
  const parts=(rest+chunk).split('\n');rest=parts.pop();if(rest.length>MAX_LINE)rest='';
  for(const l of parts)if(l.length<=MAX_LINE)kind(l);
 }
 if(rest)kind(rest);
 return n;
}
// A folder in one of Claude Code's own worktrees (<repo>/.claude/worktrees/<name>, or a folder inside it) as the
// repository it was made from. Panel sessions never run in Claude's worktrees (claude-runner.mjs CLAUDE_BLOCKED_TOOLS):
// a transcript started in one is listed under, resumed in and imported into its repository, on that folder's branch.
export function claudeMainDir(cwd){
 const v=String(cwd||''),m=/^(.+?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+(?:[\\/].*)?$/.exec(v);
 return m?m[1]:v;
}
// One row of the history list for a transcript file. cwd: the transcript's folder (claudeMainDir); claudeWorktree: the
// Claude worktree it was recorded in, when it was.
export async function claudeRow(file,st){
 st??=await fs.stat(file);
 const id=path.basename(file,'.jsonl');
 const head=records(await readHead(file,Math.min(HEAD_BYTES,st.size)),{cutEnd:st.size>HEAD_BYTES});
 const tail=st.size>HEAD_BYTES?records(await readTail(file,TAIL_BYTES),{cutStart:true}):head;
 let cwd='',createdAt='',preview='',model='',branch='',version='';
 for(const r of head){if(!cwd&&str(r.cwd))cwd=r.cwd;if(!createdAt&&str(r.timestamp))createdAt=r.timestamp;if(!preview)preview=promptText(r);if(!branch&&str(r.gitBranch))branch=r.gitBranch;if(!version&&str(r.version))version=r.version;}
 if(!cwd)for(const r of tail)if(str(r.cwd)){cwd=r.cwd;break;}
 if(!cwd)cwd=await scanCwd(file).catch(()=>'');
 const claudeWorktree=claudeMainDir(cwd)!==cwd?cwd:'';cwd=claudeMainDir(cwd);
 let updatedAt='',title='',named=false,lastPrompt='';
 for(const r of [...head,...tail]){const t=titleOf(r);if(t){title=t;named=r.type==='custom-title';}}
 for(let i=tail.length-1;i>=0;i--){const r=tail[i];if(!updatedAt&&str(r.timestamp))updatedAt=r.timestamp;if(!model&&r.type==='assistant'&&str(r.message?.model)&&r.message.model!=='<synthetic>')model=r.message.model;if(!lastPrompt&&r.type==='last-prompt')lastPrompt=str(r.lastPrompt);if(updatedAt&&model&&lastPrompt)break;}
 const messages=st.size<=COUNT_MAX?await countMessages(file).catch(()=>undefined):undefined;
 return {engine:'claude',file,id,title:cleanTitle(title||preview||lastPrompt).slice(0,120)||'Claude Code session',named,cwd,preview:clip(preview||lastPrompt,300),
  createdAt:createdAt||new Date(st.birthtimeMs||st.mtimeMs).toISOString(),updatedAt:updatedAt||st.mtime.toISOString(),size:st.size,model,branch,version,messages,...(claudeWorktree?{claudeWorktree}:{})};
}
// A transcript's records as panel messages: prompts, replies, thinking and tool cards (with their results, edits and
// images). live: the session is open in a terminal claude (claude-live.mjs), so a tool call of the current turn with no
// result yet is still running there (or waiting for its approval) rather than done. sidechain: the records are one
// subagent's own (claudeSubagentMessages), which the main conversation leaves out. stash: stashImages, which stores a
// result's images by ID (without it cards carry none).
export function claudeMessages(list,limit=150,{live=false,sidechain=false,stash}={}){
 const out=[],tools=new Map(),answered=new Set(),inputs=new Map(),shots=new Map(),asks=new Map();
 const at=r=>str(r.timestamp)||new Date().toISOString();
 for(const r of list){
  if(r.isSidechain&&!sidechain)continue;
  if(r.type==='user'){
   const c=r.message?.content;
   if(Array.isArray(c))for(const b of c){if(b?.type!=='tool_result')continue;const m=tools.get(b.tool_use_id);if(!m)continue;
    answered.add(b.tool_use_id);
    const res=typeof b.content==='string'?b.content:Array.isArray(b.content)?b.content.filter(x=>x?.type==='text').map(x=>str(x.text)).join('\n'):'';
    m.tool.status=b.is_error?'error':'done';m.tool.result=clip(res,8000);
    const files=!b.is_error&&editFiles(claudeEditDetails(inputs.get(b.tool_use_id)?.name,inputs.get(b.tool_use_id)?.input,r.toolUseResult));if(files)m.tool.files=files;
    if(stash)shots.set(m,[b.content,r.toolUseResult,str(r.cwd)]);
    m.text=toolSummary(m.tool);}
   const t=promptText(r,sidechain);
   const hasImage=Array.isArray(c)&&c.some(b=>b?.type==='image');
   if(t||hasImage){out.push({id:str(r.uuid)||'cu-'+out.length,role:'user',text:t||'Image attached',...(hasImage?{hasImage:true}:{}),at:at(r)});if(hasImage&&stash)asks.set(out.at(-1),c);}
   else if(typeof c==='string'){const o=/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(c)?.[1]?.trim();if(o)out.push({id:str(r.uuid)||'cs-'+out.length,role:'system',text:clip(o,4000),at:at(r)});}
   continue;
  }
  if(r.type==='assistant'){
   const m=r.message||{},model=str(m.model)&&m.model!=='<synthetic>'?'anthropic/'+m.model:undefined;
   (Array.isArray(m.content)?m.content:[]).forEach((b,i)=>{
    const id=(str(r.uuid)||'ca-'+out.length)+'-'+i;
    if(b?.type==='text'&&str(b.text).trim())out.push({id,role:'assistant',text:b.text.slice(-100000),...(model?{model}:{}),at:at(r)});
    else if(b?.type==='thinking'&&str(b.thinking).trim())out.push({id,role:'thinking',text:b.thinking.slice(-40000),at:at(r)});
    else if(b?.type==='tool_use'){const name=str(b.name),tool=toolRecord(claudeToolName(name,b.input),claudeToolArgs(name,b.input),toolIntent(name,b.input));tool.status='done';
     const msg={id:'tool-'+b.id,role:'tool',text:toolSummary(tool),tool,at:at(r)};tools.set(b.id,msg);out.push(msg);
     inputs.set(b.id,{name,input:CLAUDE_EDITS.has(name)?b.input:undefined});}
   });
  }
 }
 if(live){let i=out.length;while(i>0&&out[i-1].role!=='user')i--;
  for(const [id,m] of tools)if(!answered.has(id)&&out.indexOf(m)>=i){m.tool.status='running';m.text=toolSummary(m.tool);}}
 const kept=out.slice(-limit);
 // Only messages that are kept get their images decoded and stored.
 for(const m of kept){const shot=shots.get(m);if(shot)cardImages(m.tool,claudeResultContent(shot[0],shot[1]),stash,shot[2]);}
 // A prompt's images, stored as tool images are, so the transcript shows them (and the lightbox at full size).
 for(const m of kept){const c=asks.get(m);if(!c)continue;const refs=promptImages(claudeResultContent(c).filter(b=>b.type==='image'),stash);if(refs.length)m.images=refs;}
 return kept;
}
// The tool call a live session's current turn still waits on (no result yet), from the transcript's tail: {summary, at}.
export async function claudePendingTool(file){
 const st=await fs.stat(file),bytes=256*1024;
 const chunk=st.size>bytes?await readTail(file,bytes):await fs.readFile(file,'utf8');
 const m=claudeMessages(records(chunk,{cutStart:st.size>bytes}),400,{live:true}).findLast(m=>m.role==='tool'&&m.tool?.status==='running');
 return m?{summary:m.text,at:m.at}:null;
}
// A transcript's title (or first prompt) from its head and tail only, for a notification.
export async function claudeTitle(file){
 const st=await fs.stat(file);
 const head=records(await readHead(file,Math.min(HEAD_BYTES,st.size)),{cutEnd:st.size>HEAD_BYTES});
 const tail=st.size>HEAD_BYTES?records(await readTail(file,TAIL_BYTES),{cutStart:true}):[];
 let title='';for(const r of [...head,...tail]){const t=titleOf(r);if(t)title=t;}
 if(!title)for(const r of head){title=promptText(r);if(title)break;}
 return cleanTitle(title).slice(0,120)||'Claude Code session';
}
// The last messages of a transcript, from its tail only (PREVIEW_BYTES).
export async function claudeTranscript(file,limit=150,bytes=PREVIEW_BYTES,opts={}){
 if(bytes===Infinity){
  // A whole file is parsed as it is read: one parse of 95 MB held every session and request for half a second.
  const list=[];
  for await(const {start,end,value} of jsonRecords(file))if(value&&typeof value==='object'&&end-start<=MAX_LINE)list.push(value);
  return claudeMessages(list,limit,opts);
 }
 const st=await fs.stat(file);
 const chunk=st.size>bytes?await readTail(file,bytes):await fs.readFile(file,'utf8');
 return claudeMessages(records(chunk,{cutStart:st.size>bytes}),limit,opts);
}

// ---- subagents (the Agent/Task tool) ----
// Claude Code (2.1+) writes each subagent's transcript beside the session's: <project>/<session id>/subagents/agent-<agent
// id>.jsonl, with agent-<agent id>.meta.json naming the tool call that started it (toolUseId), its type, description and
// model. Older versions kept the records in the session file itself, marked isSidechain (with agentId when they had it).
export const claudeSubagentFile=(mainFile,agentId)=>path.join(mainFile.replace(/\.jsonl$/,''),'subagents','agent-'+agentId+'.jsonl');
const agentIdOf=file=>/^agent-([\w-]{1,80})\.jsonl$/.exec(path.basename(String(file||'')))?.[1]||'';
// The session file a subagent transcript path belongs to (<project>/<session id>.jsonl).
const mainFileOf=file=>{const dir=path.dirname(path.dirname(file));return path.join(path.dirname(dir),path.basename(dir)+'.jsonl');};
async function readMeta(file){try{const m=JSON.parse(await fs.readFile(file.replace(/\.jsonl$/,'.meta.json'),'utf8'));return m&&typeof m==='object'?m:{};}catch{return {};}}
// The records of one subagent in an older session file: its own agentId, else the sidechain chain whose first prompt is
// the one its tool call (toolUseId) sent.
async function legacySidechain(mainFile,agentId,toolUseId){
 const st=await fs.stat(mainFile);if(st.size>COUNT_MAX)return [];
 const all=records(await fs.readFile(mainFile,'utf8'));
 const side=all.filter(r=>r.isSidechain);
 if(!side.length)return [];
 const own=side.filter(r=>str(r.agentId)===agentId);
 if(own.length)return own;
 let prompt='';
 if(toolUseId)for(const r of all){if(r.isSidechain||r.type!=='assistant')continue;const b=(Array.isArray(r.message?.content)?r.message.content:[]).find(b=>b?.type==='tool_use'&&b.id===toolUseId);if(b){prompt=str(b.input?.prompt).trim();break;}}
 if(!prompt)return [];
 const root=side.find(r=>r.type==='user'&&!r.parentUuid&&promptText(r,true)===prompt);
 if(!root)return [];
 const keep=new Set([root.uuid]),out=[root];
 for(const r of side)if(r!==root&&keep.has(r.parentUuid)){keep.add(r.uuid);out.push(r);}
 return out;
}
// One subagent's transcript as panel messages, with what its records say about it: {messages, title, agent, model,
// updatedAt}. file: its subagents/agent-<id>.jsonl path (also for an older session that kept it inside the session file).
export async function claudeSubagentMessages(file,toolUseId,limit=600,stash){
 const agentId=agentIdOf(file);if(!agentId)throw error('Not a Claude Code subagent transcript.',404);
 let list,st;
 try{st=await fs.stat(file);const chunk=st.size>PREVIEW_BYTES?await readTail(file,PREVIEW_BYTES):await fs.readFile(file,'utf8');list=records(chunk,{cutStart:st.size>PREVIEW_BYTES});}
 catch{const main=mainFileOf(file);try{st=await fs.stat(main);}catch{throw error('Transcript not found.',404);}list=await legacySidechain(main,agentId,toolUseId);if(!list.length)throw error('Transcript not found.',404);}
 const meta=await readMeta(file);
 let model=str(meta.model),updatedAt='';
 for(let i=list.length-1;i>=0;i--){const r=list[i];if(!updatedAt&&str(r.timestamp))updatedAt=r.timestamp;if(!model&&r.type==='assistant'&&str(r.message?.model)&&r.message.model!=='<synthetic>')model=r.message.model;if(updatedAt&&model)break;}
 return {messages:claudeMessages(list,limit,{sidechain:true,stash}),title:str(meta.description),agent:str(meta.agentType),model,toolUseId:str(meta.toolUseId)||toolUseId||'',stopped:meta.stoppedByUser===true,updatedAt:updatedAt||st.mtime.toISOString()};
}
// The subagents a session's folder has transcripts for, oldest first: {id (the tool call that started it), agentId,
// agent, description, model, stopped, file, startedAt, updatedAt}. Workflow agents (subagents/workflows/) are left out.
export async function claudeSubagentsOnDisk(mainFile,max=50){
 const dir=path.join(mainFile.replace(/\.jsonl$/,''),'subagents');
 const names=(await fs.readdir(dir).catch(()=>[])).filter(n=>agentIdOf(n));
 const out=[];
 // Older Claude Code kept subagents inside the session file (isSidechain records with their agentId).
 if(!names.length){let st;try{st=await fs.stat(mainFile);}catch{return out;}if(st.size>COUNT_MAX)return out;
  const by=new Map();for(const r of records(await fs.readFile(mainFile,'utf8').catch(()=>''))){if(!r.isSidechain||!str(r.agentId))continue;const a=by.get(r.agentId)||{first:r,last:r,model:''};a.last=r;if(!a.model&&r.type==='assistant'&&str(r.message?.model)&&r.message.model!=='<synthetic>')a.model=r.message.model;by.set(r.agentId,a);}
  for(const [id,a] of by)out.push({id:'agent-'+id,agentId:id,agent:'task',description:promptText(a.first,true).split('\n')[0].slice(0,120),model:a.model,stopped:false,file:claudeSubagentFile(mainFile,id),startedAt:str(a.first.timestamp)||st.mtime.toISOString(),updatedAt:str(a.last.timestamp)||st.mtime.toISOString()});
  return out.sort((a,b)=>a.updatedAt.localeCompare(b.updatedAt)).slice(-max);}
 await Promise.all(names.map(async n=>{const f=path.join(dir,n);let st;try{st=await fs.stat(f);}catch{return;}const m=await readMeta(f);
  out.push({id:str(m.toolUseId)||'agent-'+agentIdOf(n),agentId:agentIdOf(n),agent:str(m.agentType)||'task',description:str(m.description),model:str(m.model),stopped:m.stoppedByUser===true,file:f,startedAt:new Date(st.birthtimeMs||st.mtimeMs).toISOString(),updatedAt:st.mtime.toISOString()});}));
 return out.sort((a,b)=>a.updatedAt.localeCompare(b.updatedAt)||a.file.localeCompare(b.file)).slice(-max);
}
// The last todo list the main conversation wrote (TodoWrite), streamed: {todos, at}, or null.
export async function claudeLastTodos(file){
 const st=await fs.stat(file);if(st.size>COUNT_MAX)return null;
 let last=null,rest='';
 const take=l=>{if(l.length>MAX_LINE||!l.includes('"TodoWrite"')||l.slice(0,600).includes('"isSidechain":true'))return;let r;try{r=JSON.parse(l);}catch{return;}
  if(r?.type!=='assistant'||r.isSidechain)return;
  for(const b of Array.isArray(r.message?.content)?r.message.content:[])if(b?.type==='tool_use'&&b.name==='TodoWrite'&&Array.isArray(b.input?.todos))last={todos:b.input.todos,at:str(r.timestamp)};};
 for await(const chunk of createReadStream(file,{encoding:'utf8',highWaterMark:1<<20})){const parts=(rest+chunk).split('\n');rest=parts.pop();if(rest.length>MAX_LINE)rest='';for(const l of parts)take(l);}
 if(rest)take(rest);
 return last;
}

export function createClaudeHistory(ctx){
 const {store,dataDir,options={}}=ctx;
 // A companion given its own OMP sessions folder (the tests, a sandbox) reads no Claude Code history unless it is given one too.
 const root=options.claudeProjectsDir?path.resolve(options.claudeProjectsDir):options.ompSessionsDir?'':claudeProjectsDir();
 const cache=new Map();
 const cacheFile=dataDir&&path.join(dataDir,'claude-session-heads.json'),CACHE_V=3; // 2: cwd found past the head; 3: a Claude worktree's cwd as its repository
 let loaded=false,dirty=false,timer;
 async function load(){if(loaded||!cacheFile)return;loaded=true;try{const d=JSON.parse(await fs.readFile(cacheFile,'utf8'));if(d?.v===CACHE_V&&d.dir===root&&d.rows)for(const [f,c] of Object.entries(d.rows))if(typeof c?.mtime==='number'&&typeof c.size==='number'&&c.row)cache.set(f,c);}catch{}}
 async function flush(){clearTimeout(timer);timer=undefined;if(!dirty||!cacheFile)return;dirty=false;const tmp=`${cacheFile}.${process.pid}.tmp`;
  try{await fs.writeFile(tmp,JSON.stringify({v:CACHE_V,dir:root,rows:Object.fromEntries(cache)}),{mode:0o600});await replaceFile(tmp,cacheFile);}catch{await fs.rm(tmp,{force:true}).catch(()=>{});}}
 const save=()=>{dirty=true;if(timer||!cacheFile)return;timer=setTimeout(()=>void flush(),5000);timer.unref?.();};
 const managedId=id=>store.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===id&&!s.hidden)?.id;
 // Every Claude Code transcript, newest first. A folder Claude cannot be read in gives none rather than failing the list.
 async function listClaudeSessions(){
  await load();
  if(!root)return [];const files=[];
  for(const d of await fs.readdir(root,{withFileTypes:true}).catch(()=>[])){
   // claude-mem's observer runs (~/.claude-mem/observer-sessions/-NN) are its own background work, not conversations.
   if(!d.isDirectory()||/^[A-Za-z]-*-Users-.+-claude-mem-observer-sessions(?:-|$)/.test(d.name))continue;
   for(const e of await fs.readdir(path.join(root,d.name),{withFileTypes:true}).catch(()=>[]))if(e.isFile()&&e.name.endsWith('.jsonl'))files.push(path.join(root,d.name,e.name));
  }
  const rows=[],seen=new Set();let i=0;
  const work=async()=>{while(i<files.length){const f=files[i++];let st;try{st=await fs.stat(f);}catch{continue;}if(!st.size)continue;seen.add(f);
   let c=cache.get(f);if(!c||c.mtime!==st.mtimeMs||c.size!==st.size){try{c={mtime:st.mtimeMs,size:st.size,row:await claudeRow(f,st)};cache.set(f,c);save();}catch{continue;}}
   rows.push({...c.row,managedId:managedId(c.row.id),live:ctx.claudeLive?.liveOf(c.row.id)});}};
  await Promise.all(Array.from({length:8},work));
  for(const f of cache.keys())if(!seen.has(f)){cache.delete(f);save();}
  return rows.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.file.localeCompare(b.file));
 }
 const insideClaude=v=>{if(!root)return false;const file=path.resolve(String(v||''));const rel=path.relative(root,file);return !!rel&&!rel.startsWith('..')&&!path.isAbsolute(rel)&&file.endsWith('.jsonl');};
 const isClaudeFile=v=>typeof v==='string'&&v.length<=4000&&insideClaude(v);
 const claudeFileParam=v=>{const file=path.resolve(text(v,'File',4000));if(!insideClaude(file))throw error('Not a Claude Code session file.');return file;};
 // The transcript file of a Claude Code session id (a panel session's claudeSessionId), or undefined.
 async function claudeFileFor(id){
  if(!/^[\w-]{8,80}$/.test(String(id||'')))return undefined;
  if(!root)return undefined;
  for(const d of await fs.readdir(root,{withFileTypes:true}).catch(()=>[])){if(!d.isDirectory())continue;const f=path.join(root,d.name,id+'.jsonl');try{await fs.access(f);return f;}catch{}}
  return undefined;
 }
 // A panel Claude Code session whose transcript a terminal claude wrote to while the panel did not run it: those turns are
 // added to the panel, as OMP's syncFromFile does for OMP sessions. claudeSyncedAt is the newest record time the panel
 // has (set on resume, after each panel turn and here); claudeFileSeen keeps an unchanged file from being read again.
 async function syncClaudeSession(s){
  if(s?.engine!=='claude'||!s.claudeSessionId)return false;
  const file=await claudeFileFor(s.claudeSessionId);if(!file)return false;
  const st=await fs.stat(file).catch(()=>null);if(!st)return false;
  const seen=st.mtimeMs+':'+st.size;if(s.claudeFileSeen===seen)return false;
  const list=s.messages||(s.messages=[]);
  const mark=s.claudeSyncedAt||list.filter(m=>m.role!=='system'&&typeof m.at==='string').map(m=>m.at).sort().pop()||s.createdAt||'';
  // Open in a terminal claude (claude-live.mjs): its turns come in as it writes them, under one note per terminal run, and a
  // tool card added while it ran gets its result once that is written.
  const live=ctx.claudeLive?.liveOf(s.claudeSessionId);
  const LIMIT=600,BYTES=48*1024*1024,tail=await claudeTranscript(file,LIMIT,BYTES,{live:!!live,stash:ctx.stashImages}),have=new Map(list.map(m=>[m.id,m]));
  // A tail cut short (by count or bytes) whose first message is still newer than the mark: older terminal turns did not fit.
  const cut=(tail.length>=LIMIT||st.size>BYTES)&&tail[0]?.at>mark,fresh=tail.filter(m=>typeof m.at==='string'&&m.at>mark&&!have.has(m.id));
  s.claudeFileSeen=seen;
  for(const m of tail){const had=m.role==='tool'&&have.get(m.id);if(had?.tool?.status==='running'&&m.tool.status!=='running'){had.tool=m.tool;had.text=m.text;}}
  if(fresh.length&&live){
   const mark='claude-live-'+live.pid;
   if(!have.has(mark))list.push({id:mark,role:'system',text:`Watching Claude Code live in a terminal${live.name?` (${live.name})`:''}. Take over to write here.`,at:fresh[0].at});
   list.push(...fresh);
   s.claudeSyncedAt=fresh.at(-1).at;if(!s.updatedAt||s.claudeSyncedAt>s.updatedAt)s.updatedAt=s.claudeSyncedAt;
  }
  else if(fresh.length){
   const turns=fresh.filter(m=>m.role==='user').length;
   list.push({id:'claude-synced-'+Date.now(),role:'system',text:`Added from Claude Code in a terminal: ${turns===1?'1 prompt':turns+' prompts'} and the replies since this panel last ran it${cut?` (the latest ${LIMIT} messages; earlier ones are in Claude Code’s history)`:''}.`,at:fresh[0].at},...fresh);
   s.claudeSyncedAt=fresh.at(-1).at;if(!s.updatedAt||s.claudeSyncedAt>s.updatedAt)s.updatedAt=s.claudeSyncedAt;
  }
  return true;
 }
 async function claudePreview(file){
  let st;try{st=await fs.stat(file);}catch{throw error('Session file not found.',404);}
  const row=await claudeRow(file,st),live=ctx.claudeLive?.liveOf(row.id);
  return {...row,managedId:managedId(row.id),live,tag:claudeTag(st,live),messages:await claudeTranscript(file,150,PREVIEW_BYTES,{live:!!live,stash:ctx.stashImages})};
 }
 // A preview's validator: the file's size and time, and whether (and how) a terminal claude has it open.
 const claudeTag=(st,live)=>`"cp-${st.size}-${Math.floor(st.mtimeMs)}-${live?live.status+(live.pendingTool?'p':''):'off'}"`;
 async function claudePreviewTag(file){const st=await fs.stat(file).catch(()=>null);return st?claudeTag(st,ctx.claudeLive?.liveOf(path.basename(file,'.jsonl'))):'';}
 // Imports a transcript into OMP's session store with OMP's own importer (claude-import.mjs, run on Bun like OMP).
 // Resolves the new OMP session file; a failure carries OMP's own message.
 async function importClaude(file){
  const row=await claudeRow(file);
  const src=ompSources(ctx.ompEntry,dataDir)[0];
  const runtime=process.versions.bun?process.execPath:'bun';
  const script=fileURLToPath(new URL('./claude-import.mjs',import.meta.url));
  const fallback=row.cwd||os.homedir();
  return await new Promise((resolve,reject)=>{
   let out='',err='';
   const child=spawn(runtime,[script,src,file,row.id,fallback],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,NO_COLOR:'1'}});
   const timer=setTimeout(()=>{child.kill();reject(error('Importing into OMP took longer than 2 minutes.',504));},120000);
   child.stdout.setEncoding('utf8').on('data',d=>{out+=d;});child.stderr.setEncoding('utf8').on('data',d=>{err=(err+d).slice(-4000);});
   child.on('error',e=>{clearTimeout(timer);reject(error(e.code==='ENOENT'?'Importing into OMP needs Bun (https://bun.sh), which runs OMP’s importer.':`Could not run OMP’s importer: ${e.message}`,500));});
   child.on('close',code=>{clearTimeout(timer);
    const line=out.trim().split('\n').pop();let r;try{r=JSON.parse(line);}catch{}
    if(code===0&&r?.file)resolve(r.file);
    else reject(error(`OMP could not import this Claude Code session: ${(err.trim().split('\n').filter(Boolean).slice(-3).join(' ')||'it exited with code '+code).slice(0,800)}`,502));});
  });
 }
 // Settings › Claude Code (store.mjs keeps it valid): new sessions, Resume and the engine switch start from it.
 const claudeDefaults=()=>store.claude||{defaultEngine:'omp',model:'sonnet',permissionMode:'',listing:'claude-desktop',codeMode:true,effort:''};
 return {claudeDefaults,listClaudeSessions,claudeFileParam,isClaudeFile,claudeFileFor,syncClaudeSession,claudePreview,claudePreviewTag,importClaude,flushClaudeHeads:flush,claudeProjectsDir:()=>root};
}

// Claude Code sessions: one "claude -p" process per session, spoken to in stream-json (one JSON message per line on stdin
// and stdout). The runner has the OMP runner's shape (omp.mjs: alive, ready, kill, prompt, steer, abort, state, ...) and
// turns Claude's events into the frames runner.mjs event() already renders: agent_start, message_update deltas,
// message_end, tool_execution_start/end, prompt_result. Frames only runner.mjs's Claude branch reads start with "claude_".
//
// Claude keeps one process across turns: each user message written to stdin is one turn, answered by one "result".
// A message written while a turn runs is queued by Claude and runs as the next turn (a steer here). Stop sends Claude's
// interrupt control request, then SIGINT, then kills the process. Model and permission mode change through control
// requests; when Claude refuses one, the process restarts with --resume before the next turn.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { findClaude, claudeEnv } from './claude-cli.mjs';
import { claudeSessionArgs, claudePermissionMode, maxTimeMs, CLAUDE_PERMISSION_MODES } from './launch.mjs';
import { splitPdfRefs } from './pdfs.mjs';
import { samePath } from './util.mjs';

// Claude's tool names as the dashboard's tool cards know them (toolLine/keyArg in local-dist/app.js).
export const CLAUDE_TOOLS={Read:'read',Edit:'edit',MultiEdit:'edit',NotebookEdit:'edit',Write:'write',Bash:'bash',BashOutput:'bash',KillShell:'bash',KillBash:'bash',Grep:'grep',Glob:'glob',LS:'find',WebFetch:'web_fetch',WebSearch:'web_search',Task:'task',Agent:'task',TodoWrite:'todo',AskUserQuestion:'ask'};
// Claude's --effort for OMP's thinking choice.
const EFFORT={minimal:'low',low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:'max'};
export const CLAUDE_EFFORTS=Object.keys(EFFORT);
const MAX_LINE=16*1024*1024;
// Claude Code's own branch/worktree system, which a panel session never uses: isolation is the companion's alone
// (New session's "Isolated git worktree": an omp-web/<id> branch in ~/.omp-web/worktrees/<session id>, workspaces.mjs
// createSession), or none, and then Claude works in the project folder on its current branch. Claude's system has three
// ways in, all making a new branch in <repo>/.claude/worktrees/ that Changes, Finish worktree and Disk space never see:
// - the model's EnterWorktree tool (ExitWorktree moves the session back out): both are denied by name below, and
//   dropped from the session's allowed tools, so an allow rule (Launch options, "Always allow") cannot bring them back;
// - the Agent tool's isolation:"worktree" (a subagent in its own worktree) and the --worktree flag (never passed here):
//   both create through Claude's WorktreeCreate hook when one is set, so CLAUDE_SETTINGS sets one that always fails;
// - background-session isolation (worktree.bgIsolation), which would block edits until EnterWorktree: set to 'none'.
// Applied on every start (#args), so restarts, --resume and model or permission changes keep it.
export const CLAUDE_BLOCKED_TOOLS=['EnterWorktree','ExitWorktree'];
const blockedTool=t=>CLAUDE_BLOCKED_TOOLS.includes(String(t).replace(/\(.*$/,''));
// The settings every Claude Code session starts with (one --settings, which code mode's env joins): no worktree may be
// created (exit 1 fails WorktreeCreate in bash, cmd and PowerShell alike) and background isolation stays off.
const CLAUDE_SETTINGS={hooks:{WorktreeCreate:[{hooks:[{type:'command',command:'exit 1'}]}]},worktree:{bgIsolation:'none'}};
const str=v=>typeof v==='string'?v:'';
const NOT_FOUND='Claude Code CLI not found. Install it, then press Re-check in Settings › Claude Code.';

// A tool call's input in the argument names the dashboard reads (path, command, pattern, query, url, tasks).
export function claudeToolArgs(name,input){
 const i=input&&typeof input==='object'?input:{};
 const p=i.file_path??i.notebook_path??i.path;
 switch(name){
  case 'Read':return {path:p,...(i.offset!==undefined?{offset:i.offset}:{}),...(i.limit!==undefined?{limit:i.limit}:{})};
  case 'Write':return {path:p,content:str(i.content)};
  case 'Edit':return {path:p,old_string:str(i.old_string).slice(0,4000),new_string:str(i.new_string).slice(0,4000),...(i.replace_all?{replace_all:true}:{})};
  case 'MultiEdit':return {path:p,edits:Array.isArray(i.edits)?i.edits.length:0};
  case 'NotebookEdit':return {path:p,cell:i.cell_id,mode:i.edit_mode};
  case 'Bash':return {command:str(i.command),...(i.run_in_background?{background:true}:{}),...(i.timeout?{timeout:i.timeout}:{})};
  case 'Grep':return {pattern:str(i.pattern),...(i.path?{path:i.path}:{}),...(i.glob?{glob:i.glob}:{})};
  case 'Glob':return {pattern:str(i.pattern),...(i.path?{path:i.path}:{})};
  case 'LS':return {path:p};
  case 'WebFetch':return {url:str(i.url),...(i.prompt?{prompt:str(i.prompt).slice(0,500)}:{})};
  case 'WebSearch':return {query:str(i.query)};
  case 'Task':case 'Agent':return {tasks:[{id:str(i.subagent_type)||'task',description:str(i.description),assignment:str(i.prompt).slice(0,4000)}]};
  case 'TodoWrite':return {todos:Array.isArray(i.todos)?i.todos.slice(0,100).map(t=>({content:str(t?.content),status:str(t?.status)})):[]};
  default:return i;
 }
}
// The line a tool card shows under its name: Bash's and a Task's own description.
const toolIntent=(name,input)=>['Bash','Task','Agent'].includes(name)?str(input?.description):'';
// Claude's structured patch hunks as OMP's line-numbered diff (" N|ctx", "-N|old", "+N|new").
export function patchDiff(hunks){
 if(!Array.isArray(hunks)||!hunks.length)return '';
 const out=[];
 for(const h of hunks.slice(0,200)){
  let o=Number(h?.oldStart)||1,n=Number(h?.newStart)||1;
  for(const line of Array.isArray(h?.lines)?h.lines:[]){
   const l=String(line),c=l[0],t=l.slice(1);
   if(c==='-'){out.push('-'+o+'|'+t);o++;}
   else if(c==='+'){out.push('+'+n+'|'+t);n++;}
   else if(c!=='\\'){out.push(' '+n+'|'+t);o++;n++;}
  }
 }
 return out.join('\n');
}
// A tool result's edit as editFiles reads it ({diff,path,op}).
function resultDetails(name,result){
 if(!result||typeof result!=='object')return undefined;
 const diff=patchDiff(result.structuredPatch);
 if(!diff)return undefined;
 return {diff,path:str(result.filePath)||str(result.file_path),op:name==='Write'?(result.type==='create'?'create':'write'):'edit'};
}
// tool_result content as OMP content blocks (text and images).
function resultContent(c){
 if(typeof c==='string')return [{type:'text',text:c}];
 if(!Array.isArray(c))return [];
 return c.map(b=>b?.type==='text'?{type:'text',text:str(b.text)}:b?.type==='image'&&b.source?.type==='base64'?{type:'image',data:b.source.data,mimeType:b.source.media_type}:null).filter(Boolean);
}
// Claude's TodoWrite list as the panel's todo phases.
export function claudeTodos(todos){
 if(!Array.isArray(todos))return undefined;
 const status={pending:'pending',in_progress:'in_progress',completed:'completed'};
 return [{name:'Todos',tasks:todos.slice(0,200).map(t=>({content:str(t?.content).slice(0,2000)||'(task)',status:status[t?.status]||'pending'}))}];
}
// A failed turn or process in words the user can act on.
export function claudeError(text){
 const t=String(text||'').trim();
 if(!t)return 'Claude Code reported an error.';
 if(/not logged in|please run \/login|invalid api key|authentication_error|OAuth token (has )?expired|\b401\b/i.test(t))return 'Claude Code is not logged in. Run "claude" once in a terminal to log in, then send again.';
 if(/rate.?limit|usage limit|\b429\b|overloaded|\b529\b/i.test(t))return 'Claude Code rate limit: '+t.slice(0,600);
 if(/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|Connection error|fetch failed|socket hang up/i.test(t))return 'Network error reaching Anthropic: '+t.slice(0,600);
 return t.slice(0,2000);
}
// The rule that allows a denied tool call (--allowedTools): Bash gets its exact command when that fits a rule.
export function allowRule(d){
 const name=str(d?.tool_name)||'tool';
 const cmd=str(d?.tool_input?.command).trim();
 if(name==='Bash'&&cmd&&cmd.length<=180&&!/[()\r\n]/.test(cmd))return 'Bash('+cmd+')';
 return name;
}
const denialText=d=>{const i=d?.tool_input||{};const what=str(i.file_path)||str(i.command)||str(i.url)||str(i.pattern)||str(i.path);return (d?.tool_name||'a tool')+(what?' ('+(what.length>160?what.slice(0,160)+'…':what)+')':'');};

// Slash commands a Claude Code session offers before its first turn reports its own (system:init slash_commands).
export const CLAUDE_COMMANDS=[{name:'compact',description:'Summarize the conversation so far to free context'},{name:'clear',description:'Start a fresh Claude Code session in this panel entry'},{name:'context',description:'Show what fills the context window'},{name:'cost',description:'Show the cost and duration of this session'},{name:'init',description:'Write a CLAUDE.md that documents this codebase'},{name:'review',description:'Review a pull request'},{name:'security-review',description:'Review the pending changes for security issues'}];
const CLAUDE_DESCRIPTIONS=Object.fromEntries(CLAUDE_COMMANDS.map(c=>[c.name,c.description]));

class ClaudeSession {
 alive=true;stopping=false;startedAt=Date.now();commands=[];account=undefined;
 model;permissionMode;sessionId;ready;
 #s;#cwd;#first;#onEvent;#onExit;#proc;#buf='';#stderr='';#turn=null;#ask=null;#controls=new Map();#costBase=0;
 #respawning=false;#needsRestart=false;#extraTools=[];#dropExtra=false;#quietLocal=0;#contextTokens;#contextWindow;#todos;#rate;
 #exitWaiters=[];#abortWaiters=[];#killing=false;#toolNames=new Map();
 #prefs;
 constructor({cwd,s,first,onEvent,onExit,prefs}){
  this.#prefs=prefs;this.#s=s;this.#cwd=cwd;this.#first=!!first;this.#onEvent=onEvent;this.#onExit=onExit;
  this.model=s.claudeModel||'sonnet';this.sessionId=s.claudeSessionId||undefined;
  this.ready=this.#spawn();
  this.ready.catch(()=>{});
  queueMicrotask(()=>this.#emit({type:'available_commands_update',commands:CLAUDE_COMMANDS.map(c=>({...c,source:'claude'}))}));
 }
 // The claude process this session runs now, if any: claude-live.mjs tells it from one open in a terminal.
 get pid(){return this.#proc?.pid;}
 #emit(f){try{this.#onEvent(f);}catch(e){console.error('Claude Code frame failed:',e);}}
 #args(){
  const s=this.#s,launch=s.launch||{};
  const tools=[...new Set([...(launch.tools||[]),...this.#extraTools])].filter(t=>!blockedTool(t));
  const mode=claudePermissionMode(launch,this.#first,s.claudePermission);
  // The session's own level, else Settings › Claude Code › Default effort, else Claude Code's own default (no --effort).
  const effort=EFFORT[s.thinkingChoice]||EFFORT[this.#prefs?.()?.effort];
  return ['-p','--input-format=stream-json','--output-format=stream-json','--verbose','--include-partial-messages',
   '--model='+this.model,...(this.sessionId?['--resume='+this.sessionId]:[]),
   ...claudeSessionArgs({...launch,tools:tools.length?tools:undefined},this.#first,mode),
   ...(effort?['--effort='+effort]:[]),
   // Lets the session switch to Bypass permissions later (Shift+Tab, the menu) without a restart; on its own it changes
   // Claude Code's own worktrees stay off (CLAUDE_BLOCKED_TOOLS): a deny beats any allow rule.
   '--disallowedTools='+CLAUDE_BLOCKED_TOOLS.join(','),
   // nothing: the mode stays as --permission-mode says.
   '--allow-dangerously-skip-permissions',
   // CLAUDE_SETTINGS, plus code mode (experimental), which Claude Code takes headless only from --settings, never the
   // shell's environment.
   '--settings='+JSON.stringify({...CLAUDE_SETTINGS,...(this.#codeMode()?{env:{CLAUDE_CODE_EXPERIMENTAL_CODE_MODE:'1'}}:{})})];
 }
 #codeMode(){return this.#prefs?.()?.codeMode!==false;}
 // Starts claude; resolves once the process runs. #restart reuses it with --resume.
 #spawn(){
  return new Promise((resolve,reject)=>{
   const bin=findClaude();
   if(!bin){this.alive=false;return reject(new Error(NOT_FOUND));}
   // Only claude's own login (claudeEnv drops inherited keys, tokens, base URLs and a parent Claude Code session's links,
   // so a companion started from a Claude Code terminal does not make its sessions look nested either).
   const env=claudeEnv();
   // Code mode runs headless only as an SDK entrypoint ('sdk-cli'); without it the session is recorded as the listing
   // setting says ('claude-desktop', the default, or 'cli'), which Claude Code's resume lists show.
   delete env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE;delete env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE_RESTART;delete env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE_RESTARTED_FROM;
   const ep=this.#prefs?.()?.listing;env.CLAUDE_CODE_ENTRYPOINT=this.#codeMode()?'sdk-cli':['cli','claude-desktop','sdk-cli'].includes(ep)?ep:'claude-desktop';
   let child;
   try{child=spawn(bin.command,[...bin.prefix,...this.#args()],{cwd:this.#cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});}
   catch(e){this.alive=false;return reject(new Error('Could not start Claude Code: '+e.message));}
   this.#proc=child;this.#buf='';this.#stderr='';this.#costBase=0;
   child.once('spawn',()=>resolve());
   child.once('error',e=>{const why=e.code==='ENOENT'?NOT_FOUND:'Could not start Claude Code: '+e.message;reject(new Error(why));this.#exit(child,null,null,new Error(why));});
   child.stdout.setEncoding('utf8').on('data',d=>{if(this.#proc!==child)return;this.#buf+=d;let i;while((i=this.#buf.indexOf('\n'))>=0){const line=this.#buf.slice(0,i);this.#buf=this.#buf.slice(i+1);this.#line(line);}if(this.#buf.length>MAX_LINE)this.#buf='';});
   child.stderr.setEncoding('utf8').on('data',d=>{if(this.#proc===child)this.#stderr=(this.#stderr+d).slice(-8000);});
   child.stdin.on('error',()=>{});
   child.once('exit',(code,signal)=>this.#exit(child,code,signal));
  });
 }
 #exit(child,code,signal,err){
  if(child.__done)return;child.__done=true;
  child.stdout?.removeAllListeners('data');child.stderr?.removeAllListeners('data');
  if(this.#proc!==child)return;
  this.#proc=undefined;
  for(const [,p] of this.#controls){clearTimeout(p.timer);p.resolve({error:'Claude Code exited.'});}
  this.#controls.clear();
  if(this.#respawning)return;
  const turn=this.#turn;this.#clearTurn();
  const ask=this.#ask;this.#ask=null;
  this.alive=false;
  for(const w of this.#abortWaiters.splice(0))w();
  for(const w of this.#exitWaiters.splice(0))w();
  const stopping=this.stopping||this.#killing||!!turn?.aborting||(!turn&&!ask&&code===0&&!err);
  const tail=this.#stderr.trim().split('\n').slice(-6).join('\n');
  const why=err?.message||claudeError(tail||('Claude Code exited with '+(signal?'signal '+signal:'code '+code)+'.'));
  if(turn?.aborting)this.#emit({type:'prompt_result',id:turn.id,status:'aborted',sessionSettled:true});
  try{this.#onExit(new Error(why),stopping);}catch(e){console.error(e);}
 }
 #write(o){const p=this.#proc;if(!p?.stdin?.writable)throw new Error('Claude Code is not running.');p.stdin.write(JSON.stringify(o)+'\n');}
 #control(request,timeout=8000){
  const request_id=randomUUID();
  return new Promise(resolve=>{
   const timer=setTimeout(()=>{this.#controls.delete(request_id);resolve({error:'Claude Code did not answer.'});},timeout);
   this.#controls.set(request_id,{resolve,timer});
   try{this.#write({type:'control_request',request_id,request});}catch(e){clearTimeout(timer);this.#controls.delete(request_id);resolve({error:e.message});}
  });
 }
 // The user message for a prompt: text, image blocks, and document blocks for the PDFs its "Attached PDF:" lines name.
 async #userMessage(input){
  const own=splitPdfRefs(String(input?.message??''));
  const content=[];let text=own.text;
  // Continue in Claude Code (routes/claude.mjs): the OMP conversation's summary goes before the first message only.
  const handoff=this.#s.claudeHandoff;if(typeof handoff==='string'&&handoff){text=handoff+'\n\n---\n\n'+text;delete this.#s.claudeHandoff;}
  for(const im of Array.isArray(input?.images)?input.images:[])if(im?.data&&im.mimeType)content.push({type:'image',source:{type:'base64',media_type:im.mimeType,data:im.data}});
  for(const p of own.pdfs){
   try{content.push({type:'document',source:{type:'base64',media_type:'application/pdf',data:(await fs.readFile(p.path)).toString('base64')},...(p.name?{title:String(p.name).slice(0,200)}:{})});}
   catch{text+=(text?'\n':'')+'Attached PDF: '+p.name+' — '+p.path;}
  }
  if(text||!content.length)content.push({type:'text',text:text||'(attachment)'});
  return {type:'user',message:{role:'user',content}};
 }
 // Restarts claude with --resume, between turns only (a change Claude could not take live).
 async #restart(){
  if(this.#turn)return;
  const old=this.#proc;
  if(old){this.#respawning=true;try{await new Promise(r=>{old.once('exit',r);try{old.stdin.end();}catch{}setTimeout(()=>{try{old.kill();}catch{}},3000);});}finally{this.#respawning=false;}}
  this.#first=false;
  this.ready=this.#spawn();
  await this.ready;
 }
 async #ensure(){
  if(!this.alive)throw new Error('Claude Code is not running.');
  await this.ready;
  if(this.#dropExtra){this.#dropExtra=false;this.#extraTools=[];this.#needsRestart=true;}
  if(this.#needsRestart||!this.#proc){this.#needsRestart=false;await this.#restart();}
 }
 #clearTurn(){const t=this.#turn;if(!t)return;clearTimeout(t.timer);for(const x of t.stopTimers)clearTimeout(x);this.#turn=null;}
 async #begin(input){
  await this.#ensure();
  const msg=await this.#userMessage(input);
  const turn={id:input.id,pending:1,steers:[],startedAt:Date.now(),stopTimers:[]};
  this.#turn=turn;
  const limit=maxTimeMs(this.#s.launch?.maxTime);
  if(limit>0)turn.timer=setTimeout(()=>{if(this.#turn===turn){turn.timedOut=true;void this.abort({wait:false});}},limit);
  this.#emit({type:'agent_start'});
  this.#write(msg);
 }
 // OMP commands the companion sends on its own (titles, advisor, account pins) mean nothing to Claude: never sent as text.
 #internal(message){return /^\/(advisor|rename|session)(\s|$)/.test(String(message||'').trim());}
 async prompt(input){
  const message=String(input?.message??'');
  if(this.#internal(message))return {id:input?.id,agentInvoked:false};
  if(/^\/clear\s*$/.test(message.trim())){await this.newSession();return {id:input?.id,agentInvoked:false,cleared:true};}
  if(this.#turn)return this.steer(input);
  if(this.#ask)this.#closeAsk();
  await this.#begin(input);
  return {id:input?.id,agentInvoked:true};
 }
 async steer(input){
  if(!this.#turn)return this.prompt(input);
  const msg=await this.#userMessage(input);
  this.#write(msg);this.#turn.pending++;this.#turn.steers.push(String(input?.message??''));
  return {id:input?.id};
 }
 followUp(input){return this.steer(input);}
 // Stop & send: the running turn ends and this message starts the next one.
 async interrupt(input){
  if(!this.#turn)return this.prompt(input);
  this.#turn.replaceWith=input;
  await this.abort({wait:false});
  return {id:input?.id,agentInvoked:true};
 }
 // Stop: Claude's interrupt request; SIGINT when the turn has not ended 4 s later; a kill 3 s after that.
 abort({wait=true}={}){
  const turn=this.#turn;
  if(!turn){if(this.#ask)this.#closeAsk(true);return Promise.resolve();}
  if(!turn.aborting){
   turn.aborting=true;
   void this.#control({subtype:'interrupt'}).then(r=>{const q=r?.response?.still_queued;if(Array.isArray(q)&&this.#turn===turn)turn.pending=1+q.length;});
   const proc=this.#proc;
   turn.stopTimers.push(setTimeout(()=>{if(this.#turn===turn&&this.#proc===proc){try{proc.kill('SIGINT');}catch{}}},4000));
   turn.stopTimers.push(setTimeout(()=>{if(this.#turn===turn&&this.#proc===proc){this.#killing=true;try{proc.kill('SIGKILL');}catch{}}},7000));
  }
  if(!wait)return Promise.resolve();
  return new Promise(r=>{this.#abortWaiters.push(r);setTimeout(r,9000);});
 }
 #closeAsk(stopped){const q=this.#ask;if(!q)return;this.#ask=null;this.#emit({type:'extension_ui_request',id:randomUUID(),method:'cancel',targetId:q.id});if(stopped)this.#emit({type:'prompt_result',id:q.promptId,status:'aborted',sessionSettled:true});}
 kill(){
  this.stopping=true;
  const p=this.#proc;
  if(!p){if(this.alive){this.alive=false;this.#clearTurn();this.#ask=null;try{this.#onExit(new Error('Claude Code stopped.'),true);}catch{}}return Promise.resolve();}
  return new Promise(resolve=>{
   this.#exitWaiters.push(resolve);
   try{p.stdin.end();}catch{}
   try{p.kill();}catch{}
   setTimeout(()=>{try{p.kill('SIGKILL');}catch{}},3000);
  });
 }
 // A fresh Claude Code conversation (/clear): the next turn starts without --resume.
 async newSession(){
  if(this.#turn)throw new Error('Wait for Claude Code to finish first.');
  this.#closeAsk();
  this.sessionId=undefined;this.#contextTokens=undefined;this.#todos=undefined;
  this.#emit({type:'claude_init',sessionId:null,cleared:true});
  await this.#restart();
  return {cancelled:false};
 }
 // A permission card's answer (the extension_ui_request ask): Allow once, Always allow in this session, or Deny.
 answer(id,reply){
  const q=this.#ask;
  if(!q||q.id!==id)return;
  this.#ask=null;
  const picked=reply?.cancelled?'Deny':reply?.answers?.[0]?.selectedOptions?.[0]||'Deny';
  if(picked==='Deny'){this.#emit({type:'prompt_result',id:q.promptId,status:'completed',sessionSettled:true});return;}
  // Always: saved to the session's launch tools (runner.mjs), which the restart reads. Once: only for the next turn.
  if(picked==='Always allow in this session')this.#emit({type:'claude_allow',tools:q.rules});
  else this.#extraTools=[...new Set([...this.#extraTools,...q.rules])];
  this.#needsRestart=true;
  const again={id:q.promptId,message:'Permission granted for '+q.rules.join(', ')+'. Retry what was denied, then continue.'};
  void this.#begin(again).then(()=>{if(picked==='Allow once')this.#dropExtra=true;},e=>this.#emit({type:'prompt_result',id:q.promptId,status:'error',error:{message:e.message}}));
 }
 #line(line){
  if(!line.trim())return;
  let j;try{j=JSON.parse(line);}catch{return;}
  if(!j||typeof j!=='object')return;
  try{this.#handle(j);}catch(e){console.error('Claude Code event failed:',e);}
 }
 #handle(j){
  if(j.type==='control_response'){const r=j.response||{},p=this.#controls.get(r.request_id);if(p){this.#controls.delete(r.request_id);clearTimeout(p.timer);p.resolve(r.subtype==='success'?{response:r.response}:{error:String(r.error||'Claude Code refused the request.')});}return;}
  // Claude asking its host (a permission prompt tool, hooks): none is registered here.
  if(j.type==='control_request'){try{this.#write({type:'control_response',response:{subtype:'error',request_id:j.request_id,error:'Not supported by OMP Control Room.'}});}catch{}return;}
  if(j.type==='system'){
   if(j.subtype==='init'){
    if(j.session_id)this.sessionId=j.session_id;
    if(j.model)this.model=j.model;
    if(j.permissionMode)this.permissionMode=j.permissionMode;
    // Claude works in the session's folder only: a different one means it moved (its own worktree), which Changes,
    // overlap warnings and branch tracking (all on s.cwd) would not follow.
    if(str(j.cwd)&&this.#cwd&&!samePath(j.cwd,this.#cwd))this.#emit({type:'claude_cwd',cwd:j.cwd});
    if(Array.isArray(j.slash_commands))this.#emit({type:'available_commands_update',commands:[...new Set(['clear',...j.slash_commands.filter(c=>typeof c==='string'&&/^[\w:.-]{1,100}$/.test(c))])].slice(0,400).map(name=>({name,description:CLAUDE_DESCRIPTIONS[name]||'',source:'claude'}))});
    this.#emit({type:'claude_init',sessionId:j.session_id,model:j.model,permissionMode:j.permissionMode,version:str(j.claude_code_version),mcpServers:Array.isArray(j.mcp_servers)?j.mcp_servers.slice(0,100).map(m=>({name:str(m?.name),status:str(m?.status)})):[]});
   }
   else if(j.subtype==='status'&&j.status==='compacting')this.#emit({type:'auto_compaction_start'});
   else if(j.subtype==='compact_boundary')this.#emit({type:'auto_compaction_end'});
   return;
  }
  if(j.type==='rate_limit_event'){this.#rate=j.rate_limit_info||{};this.#emit({type:'claude_rate',info:this.#rate});return;}
  // A subagent's own messages (Task): its tool card shows the result.
  if(j.parent_tool_use_id)return;
  if(j.type==='stream_event'){
   const e=j.event||{};
   if(e.type==='content_block_delta'){
    if(e.delta?.type==='text_delta'&&e.delta.text)this.#emit({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:e.delta.text}});
    else if(e.delta?.type==='thinking_delta'&&e.delta.thinking)this.#emit({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:e.delta.thinking}});
   }
   return;
  }
  if(j.type==='assistant'){
   const m=j.message||{},model=str(m.model)||this.model;
   const u=m.usage;if(u){const t=(u.input_tokens||0)+(u.cache_read_input_tokens||0)+(u.cache_creation_input_tokens||0)+(u.output_tokens||0);if(t)this.#contextTokens=t;}
   for(const b of Array.isArray(m.content)?m.content:[]){
    if(b?.type==='text'&&b.text)this.#emit({type:'message_end',message:{role:'assistant',content:[{type:'text',text:b.text}],provider:'anthropic',model,stopReason:'stop'}});
    else if(b?.type==='thinking'&&b.thinking)this.#emit({type:'message_end',message:{role:'assistant',content:[{type:'thinking',thinking:b.thinking}],provider:'anthropic',model,stopReason:'stop'}});
    else if(b?.type==='tool_use'){
     const name=str(b.name);
     if(name==='TodoWrite'){const t=claudeTodos(b.input?.todos);if(t)this.#todos=t;}
     this.#toolNames.set(b.id,name);
     if(this.#toolNames.size>2000)this.#toolNames.delete(this.#toolNames.keys().next().value);
     this.#emit({type:'tool_execution_start',toolCallId:b.id,toolName:CLAUDE_TOOLS[name]||name,args:claudeToolArgs(name,b.input),intent:toolIntent(name,b.input)});
    }
   }
   if(this.#contextTokens)this.#emit({type:'claude_context',tokens:this.#contextTokens});
   return;
  }
  if(j.type==='user'){
   const c=j.message?.content;
   if(typeof c==='string'||(Array.isArray(c)&&c.every(b=>b?.type==='text'))){
    const t=typeof c==='string'?c:c.map(b=>b.text).join('\n');
    const out=/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(t)?.[1]?.trim();
    if(out!==undefined){if(this.#quietLocal>0){this.#quietLocal--;return;}if(out)this.#emit({type:'command_output',text:out});}
    return;
   }
   for(const b of Array.isArray(c)?c:[]){
    if(b?.type!=='tool_result')continue;
    const name=this.#toolNames.get(b.tool_use_id)||'';this.#toolNames.delete(b.tool_use_id);
    this.#emit({type:'tool_execution_end',toolCallId:b.tool_use_id,toolName:CLAUDE_TOOLS[name]||name||'tool',isError:b.is_error===true,result:{content:resultContent(b.content)},details:b.is_error?undefined:resultDetails(name,j.tool_use_result)});
   }
   return;
  }
  if(j.type==='result')this.#result(j);
 }
 #result(j){
  // total_cost_usd adds up over the process's life: a turn costs the difference from the last result.
  const total=Number(j.total_cost_usd)||0,cost=Math.max(0,total-this.#costBase);this.#costBase=Math.max(this.#costBase,total);
  const u=j.usage||{};
  const win=Object.values(j.modelUsage&&typeof j.modelUsage==='object'?j.modelUsage:{}).map(x=>Number(x?.contextWindow)||0).reduce((a,b)=>Math.max(a,b),0);if(win)this.#contextWindow=win;
  if(j.session_id)this.sessionId=j.session_id;
  this.#emit({type:'claude_result',cost,model:this.model,usage:{input:u.input_tokens||0,output:u.output_tokens||0,cacheRead:u.cache_read_input_tokens||0,cacheWrite:u.cache_creation_input_tokens||0},contextTokens:this.#contextTokens,contextWindow:this.#contextWindow,durationMs:j.duration_ms,turns:j.num_turns,sessionId:this.sessionId});
  const turn=this.#turn;
  if(!turn)return;
  turn.pending--;
  if(turn.pending>0){
   if(turn.aborting)return;
   // The next queued message (a steer) is the turn Claude starts now.
   const next=turn.steers.shift();
   if(next!==undefined)this.#emit({type:'message_start',message:{role:'user',content:[{type:'text',text:splitPdfRefs(next).text}]}});
   return;
  }
  this.#clearTurn();
  for(const w of this.#abortWaiters.splice(0))w();
  if(turn.aborting){
   if(turn.timedOut){this.#emit({type:'prompt_result',id:turn.id,status:'error',error:{message:'Stopped: this turn ran past the '+this.#s.launch?.maxTime+' time limit in the launch options.'}});return;}
   this.#emit({type:'prompt_result',id:turn.id,status:'aborted',sessionSettled:true});
   if(turn.replaceWith)void this.#begin(turn.replaceWith).catch(e=>this.#emit({type:'prompt_result',id:turn.replaceWith.id,status:'error',error:{message:e.message}}));
   return;
  }
  if(j.is_error){
   const why=str(j.result)||(Array.isArray(j.errors)?j.errors.map(String).join('\n'):'')||str(j.subtype);
   this.#emit({type:'prompt_result',id:turn.id,status:'error',error:{message:claudeError(why)}});
   return;
  }
  const denials=Array.isArray(j.permission_denials)?j.permission_denials.filter(d=>d?.tool_name):[];
  if(denials.length){
   const rules=[...new Set(denials.map(allowRule))].slice(0,20),id=randomUUID();
   const list=denials.slice(0,5).map(denialText).join('; ')+(denials.length>5?' and '+(denials.length-5)+' more':'');
   this.#ask={id,promptId:turn.id,rules};
   // Auto-approve (New session's checkbox, the composer's toggle) allows each denied call once, as it approves OMP's prompts.
   if(this.#s.autoApprove){this.answer(id,{answers:[{id:'permission',selectedOptions:['Allow once']}]});return;}
   this.#emit({type:'extension_ui_request',id,method:'ask',questions:[{id:'permission',header:'Permission',question:'Claude Code was not allowed to use '+list+'. Allow it?',recommended:0,options:[
    {label:'Allow once',description:'Runs the turn again with '+rules.join(', ')+' allowed'},
    {label:'Always allow in this session',description:'Adds '+rules.join(', ')+' to this session’s allowed tools'},
    {label:'Deny',description:'Leaves the turn as it ended'}]}]});
   return;
  }
  this.#emit({type:'prompt_result',id:turn.id,status:'completed',sessionSettled:true});
 }
 // ---- the rest of the OMP runner interface (omp.mjs); what Claude Code has no counterpart for answers like an idle OMP ----
 async state(){
  const busy=!!this.#turn,win=this.#contextWindow,tokens=this.#contextTokens;
  return {isSettled:!busy&&!this.#ask,isStreaming:busy,isCompacting:false,model:{id:this.model,provider:'anthropic'},todoPhases:this.#todos||[],
   contextUsage:{tokens,contextWindow:win,percent:win&&tokens?Math.min(100,tokens/win*100):undefined},
   permissionMode:this.permissionMode,claudeSessionId:this.sessionId,rateLimit:this.#rate};
 }
 async subagents(){return {subagents:[]};}
 async restore(){return {};}
 async entries(){return {entries:[],leafId:null};}
 async tree(){return {tree:[]};}
 async lastAssistantText(){return {text:''};}
 async sessionStats(){return {};}
 async branchMessages(){return {messages:[]};}
 async setSessionName(){}
 async setPref(){}
 async setTodos(phases){this.#todos=phases;return {todoPhases:phases};}
 // --effort is read at startup: the next turn restarts claude with the new level.
 async setThinking(){this.#needsRestart=true;}
 // Settings › Claude Code changed code mode, the listing or the default effort: both are read at startup, so the next turn restarts claude.
 prefsChanged(){this.#needsRestart=true;}
 async cycleThinking(){return {};}
 async cycleModel(){return {};}
 async availableModels(){return {models:['opus','sonnet','haiku'].map(id=>({provider:'anthropic',id}))};}
 // The model for the next turns: Claude's set_model request, or a restart with --model when Claude refuses it.
 async setModel(provider,id){
  const model=String(id||'').trim();if(!model)return;
  this.model=model;
  if(this.#proc&&!this.#turn){this.#quietLocal++;const r=await this.#control({subtype:'set_model',model});if(r.error){this.#quietLocal=Math.max(0,this.#quietLocal-1);this.#needsRestart=true;}else if(r.response?.model)this.model=r.response.model;}
  else this.#needsRestart=true;
  return {model:{provider:'anthropic',id:this.model}};
 }
 // default, acceptEdits, plan or bypassPermissions (Shift+Tab in the composer).
 async setPermissionMode(mode){
  if(!CLAUDE_PERMISSION_MODES.includes(mode))throw new Error('Unknown permission mode.');
  if(this.#proc){const r=await this.#control({subtype:'set_permission_mode',mode});if(r.error){this.#needsRestart=true;return {deferred:true};}else this.permissionMode=mode;}
  else this.#needsRestart=true;
  return {mode};
 }
 async compact(instructions){await this.prompt({id:randomUUID(),message:'/compact'+(instructions?' '+instructions:'')});return {};}
 async stopCommands(){}
 async removeQueued(){return {};}
 async abortBash(){}
 async loginProviders(){return {providers:[]};}
 async predictWord(){return {};}
 async predictFeedback(){}
 async subagentTranscript(){return {entries:[]};}
}

// The runner factory runner.mjs uses for sessions whose engine is 'claude'.
// prefs(): Settings › Claude Code. codeMode (on unless false) runs Claude Code's experimental code mode; with it off,
// listing is how Claude Code records the sessions (CLAUDE_CODE_ENTRYPOINT): 'claude-desktop' (the default) as the
// desktop app's, 'cli' as a terminal's (`claude --resume`, /resume), 'sdk-cli' (headless -p's own) hides them from both.
export function createClaudeRunner({prefs}={}){
 return {start({cwd,s,first,onEvent,onExit}){return new ClaudeSession({cwd,s,first,onEvent,onExit,prefs});}};
}

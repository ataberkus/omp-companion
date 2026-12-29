// Claude Code sessions: one "claude -p" process per session, spoken to in stream-json (one JSON message per line on stdin
// and stdout). The runner has the OMP runner's shape (omp.mjs: alive, ready, kill, prompt, steer, abort, state, ...) and
// turns Claude's events into the frames runner.mjs event() already renders: agent_start, message_update deltas,
// message_end, tool_execution_start/end, prompt_result. Frames only runner.mjs's Claude branch reads start with "claude_".
//
// Claude keeps one process across turns: each user message written to stdin is one turn, answered by one "result".
// A steer is written as it is sent: Claude queues it and, at the running turn's next tool round, folds it into that turn
// (its result names every message it took in, user_message_uuids); a turn that ends without another tool round leaves
// it to run as the next turn, which the runner's turn waits for. Until Claude takes it, a steer can be taken back
// (cancel_async_message), so it can be cancelled or edited. Stop takes back what Claude has not started, sends Claude's
// interrupt control request, then SIGINT, then kills the process. Model and permission mode change through control
// requests; when Claude refuses one, the process restarts with --resume before the next turn.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { findClaude, claudeEnv } from './claude-cli.mjs';
import { claudeSessionArgs, claudePermissionMode, maxTimeMs, CLAUDE_PERMISSION_MODES } from '../sessions/launch.mjs';
import { splitPdfRefs } from '../media/pdfs.mjs';
import { samePath, str } from '../core/util.mjs';
import { isCopy, copyPrompt } from '../workspaces/folder-copy.mjs';
import { claudeSubagentsOnDisk, claudeLastTodos } from './claude-history.mjs';
import { claudeToolArgs, claudeToolName, toolIntent, claudeAskAnswers, claudeEditDetails, CLAUDE_EDITS, claudeResultContent, claudeTodos, claudeTodoReminder, ASK_DECLINED } from './claude-tools.mjs';
import { EFFORT, CLAUDE_BLOCKED_TOOLS, blockedTool, withRuntimePath, CLAUDE_SETTINGS, CLAUDE_BASE_PROMPT, allowRule } from './claude-launch.mjs';
import { UNIT_PRICE, learnPrices, COST_KEYS, modelCosts } from './claude-costs.mjs';
import { ClaudeSubagents, SUB_MAX, SUB_RUNNING } from './claude-subagents.mjs';
import { ClaudeQuestions } from './claude-questions.mjs';
import { ClaudeMessages } from './claude-messages.mjs';
const MAX_LINE=16*1024*1024;
const NOT_FOUND='Claude Code CLI not found. Install it, then press Re-check in Settings › Claude Code.';
// Whether a new process's first totals carry on from `seen` (the session's totals the companion saw last): every model it
// counted is there with at least as much spent and used. A fresh process only has the models of its own first turn, and
// matches only after outdoing the whole earlier session on every count.
const carriesOn=(seen,total,models)=>total>=(Number(seen.total)||0)&&Object.keys(seen.models||{}).length>0&&Object.entries(seen.models).every(([m,b])=>models[m]&&COST_KEYS.every(k=>models[m][k]>=(Number(b?.[k])||0)));
// Claude Code's headless mode has no way to message a subagent: it answers send_task_message with "Unsupported control
// request subtype" (checked against Claude Code 2.1.332). Stop works (stop_task).
export const CLAUDE_STEER_UNSUPPORTED='Claude Code cannot send a message to a subagent: its headless mode has no way to reach one (send_task_message is unsupported). Stop the subagent, or tell the main conversation what to change.';
// A failed turn or process in words the user can act on.
export function claudeError(text){
 const t=String(text||'').trim();
 if(!t)return 'Claude Code reported an error.';
 if(/not logged in|please run \/login|invalid api key|authentication_error|OAuth token (has )?expired|\b401\b/i.test(t))return 'Claude Code is not logged in. Run "claude" once in a terminal to log in, then send again.';
 if(/rate.?limit|usage limit|\b429\b|overloaded|\b529\b/i.test(t))return 'Claude Code rate limit: '+t.slice(0,600);
 if(/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|Connection error|fetch failed|socket hang up/i.test(t))return 'Network error reaching Anthropic: '+t.slice(0,600);
 return t.slice(0,2000);
}
const denialText=d=>{const i=d?.tool_input||{};const what=str(i.file_path)||str(i.command)||str(i.url)||str(i.pattern)||str(i.path);return (d?.tool_name||'a tool')+(what?' ('+(what.length>160?what.slice(0,160)+'…':what)+')':'');};

// Slash commands a Claude Code session offers before its first turn reports its own (system:init slash_commands).
export const CLAUDE_COMMANDS=[{name:'compact',description:'Summarize the conversation so far to free context'},{name:'clear',description:'Start a fresh Claude Code session in this panel entry'},{name:'context',description:'Show what fills the context window'},{name:'cost',description:'Show the cost and duration of this session'},{name:'init',description:'Write a CLAUDE.md that documents this codebase'},{name:'review',description:'Review a pull request'},{name:'security-review',description:'Review the pending changes for security issues'}];
const CLAUDE_DESCRIPTIONS=Object.fromEntries(CLAUDE_COMMANDS.map(c=>[c.name,c.description]));

class ClaudeSession {
 // What delivering messages needs of this session.
 #messages = new ClaudeMessages((self => ({
   get abortWaiters() { return self.#abortWaiters; }, get lifecycle() { return self.#lifecycle; },
   get needsRestart() { return self.#needsRestart; }, set needsRestart(v) { self.#needsRestart = v; },
   get s() { return self.#s; },
   get todoReminder() { return self.#todoReminder; }, set todoReminder(v) { self.#todoReminder = v; },
   get turn() { return self.#turn; }, clearTurn: (...args) => self.#clearTurn(...args),
   control: (...args) => self.#control(...args), emit: (...args) => self.#emit(...args),
   emitUser: (...args) => self.#emitUser(...args), next: (...args) => self.#next(...args),
   userMessage: (...args) => self.#userMessage(...args), write: (...args) => self.#write(...args),
 }))(this));
 // What the question cards need of this session.
 #asked = new ClaudeQuestions((self => ({
   get proc() { return self.#proc; }, emit: (...args) => self.#emit(...args), write: (...args) => self.#write(...args),
 }))(this));
 // What the subagent list needs of this session.
 #subagents = new ClaudeSubagents((self => ({
   get cwd() { return self.#cwd; }, get history() { return self.#history; }, get proc() { return self.#proc; },
   get turn() { return self.#turn; }, get sessionId() { return self.sessionId; },
   control: (...args) => self.#control(...args), effort: (...args) => self.#effort(...args),
   emit: (...args) => self.#emit(...args), abort: (...args) => self.abort(...args),
 }))(this));
 alive=true;stopping=false;startedAt=Date.now();commands=[];account=undefined;
 model;permissionMode;sessionId;ready;
 // #costBase/#modelBase: the totals this process reported last (#result charges the difference); #costFirst: none yet.
 #s;#cwd;#first;#onEvent;#onExit;#proc;#buf='';#stderr='';#turn=null;#ask=null;#controls=new Map();#costBase=0;#modelBase={};#costFirst=true;
 #respawning=false;#needsRestart=false;#extraTools=[];#dropExtra=false;#quietLocal=0;#contextTokens;#contextWindow;#todos;#rate;
 #exitWaiters=[];#abortWaiters=[];#killing=false;#toolNames=new Map();#editInputs=new Map();
 // #lifecycle: this process reports command_lifecycle frames (Claude Code builds that do not are followed by their turn's
 // output instead). #steering: the steers being written, one after another (steer).
 #lifecycle=false;#steering=Promise.resolve();
 #prefs;#history;
 // A panel todo edit Claude has not been told about yet: it goes before the next message (#userMessage). #todosSeen: a
 // TodoWrite or panel edit came in since this runner started, so the list restored from the transcript is older.
 #todoReminder;#todosSeen=false;
 constructor({cwd,s,first,onEvent,onExit,prefs,history}){
  this.#prefs=prefs;this.#history=history||{};this.#s=s;this.#cwd=cwd;this.#first=!!first;this.#onEvent=onEvent;this.#onExit=onExit;
  this.model=s.claudeModel||'sonnet';this.sessionId=s.claudeSessionId||undefined;
  // What the panel showed last, until the transcript says otherwise (#restore): refresh() writes state().todoPhases over
  // s.todos, which an empty list would wipe.
  if(Array.isArray(s.todos)&&s.todos.length)this.#todos=s.todos;
  if(typeof s.claudeTodoReminder==='string'&&s.claudeTodoReminder)this.#todoReminder=s.claudeTodoReminder;
  if(this.sessionId)void this.#restore().catch(()=>{});
  this.ready=this.#spawn();
  this.ready.catch(()=>{});
  queueMicrotask(()=>this.#emit({type:'available_commands_update',commands:CLAUDE_COMMANDS.map(c=>({...c,source:'claude'}))}));
 }
 // The claude process this session runs now, if any: claude-live.mjs tells it from one open in a terminal.
 get pid(){return this.#proc?.pid;}
 #emit(f){try{this.#onEvent(f);}catch(e){console.error('Claude Code frame failed:',e);}}
 // The session's own level, else Settings › Claude Code › Default effort, else Claude Code's own default (none).
 #effort(){return EFFORT[this.#s.thinkingChoice]||EFFORT[this.#prefs?.()?.effort]||'';}
 // A resumed session (after a companion restart, Resume, --resume): its todo list from the last TodoWrite in its
 // transcript, unless the panel edited the list since (s.claudeTodosAt); and the subagents its folder has transcripts of.
 async #restore(){
  const id=this.sessionId,file=await this.#subagents.mainFile();
  if(!file||this.sessionId!==id)return;
  if(!this.#todosSeen){
   const last=await claudeLastTodos(file).catch(()=>null),edited=Number(this.#s.claudeTodosAt)||0;
   if(last&&!this.#todosSeen&&this.sessionId===id&&!(edited&&Date.parse(last.at)<edited)){const t=claudeTodos(last.todos);if(t)this.#todos=t;}
  }
  const disk=await claudeSubagentsOnDisk(file,SUB_MAX).catch(()=>[]);
  if(this.sessionId!==id)return;
  for(const d of disk){
   if(this.#subagents.byCall.has(d.id))continue;
   const r=this.#subagents.record(d.id);
   Object.assign(r,{agentId:d.agentId,agent:d.agent,description:d.description,model:d.model,sessionFile:d.file,status:d.stopped?'stopped':'completed',startedAt:Date.parse(d.startedAt)||Date.now(),endedAt:Date.parse(d.updatedAt)||Date.now(),restored:true});
   this.#subagents.callByAgent.set(d.agentId,d.id);
  }
 }
 #args(){
  const s=this.#s,launch=s.launch||{};
  const tools=[...new Set([...(launch.tools||[]),...this.#extraTools])].filter(t=>!blockedTool(t));
  const mode=claudePermissionMode(launch,this.#first,s.claudePermission);
  const effort=this.#effort();
  return ['-p','--input-format=stream-json','--output-format=stream-json','--verbose','--include-partial-messages',
   '--model='+this.model,...(this.sessionId?['--resume='+this.sessionId]:[]),
   // One --append-system-prompt: CLAUDE_BASE_PROMPT, then the user's own text (launchOptions caps that at 8,000 characters).
   ...claudeSessionArgs({...launch,tools:tools.length?tools:undefined,appendSystemPrompt:[CLAUDE_BASE_PROMPT,isCopy(s)?copyPrompt(s):'',launch.appendSystemPrompt].filter(Boolean).join('\n\n')},this.#first,mode),
   // Claude Code's own worktrees stay off (CLAUDE_BLOCKED_TOOLS): a deny beats any allow rule.
   '--disallowedTools='+CLAUDE_BLOCKED_TOOLS.join(','),
   ...(effort?['--effort='+effort]:[]),
   // Lets the session switch to Bypass permissions later (Shift+Tab, the menu) without a restart; on its own it changes
   // nothing: the mode stays as --permission-mode says.
   '--allow-dangerously-skip-permissions',
   // Permission prompts reach this host as can_use_tool control requests (#asked.request): AskUserQuestion's questions go to
   // the user's card; without a host, Claude Code refuses them unasked.
   '--permission-prompt-tool=stdio',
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
   // The runtime GIT_GUARD_COMMAND names by its bare name, findable however the companion was started (last, so it
   // never shadows the user's own node or bun).
   withRuntimePath(env);
   // Code mode runs headless only as an SDK entrypoint ('sdk-cli'); without it the session is recorded as the listing
   // setting says ('claude-desktop', the default, or 'cli'), which Claude Code's resume lists show.
   delete env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE;delete env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE_RESTART;delete env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE_RESTARTED_FROM;
   const ep=this.#prefs?.()?.listing;env.CLAUDE_CODE_ENTRYPOINT=this.#codeMode()?'sdk-cli':['cli','claude-desktop','sdk-cli'].includes(ep)?ep:'claude-desktop';
   let child;
   try{child=spawn(bin.command,[...bin.prefix,...this.#args()],{cwd:this.#cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});}
   catch(e){this.alive=false;return reject(new Error('Could not start Claude Code: '+e.message));}
   this.#proc=child;this.#buf='';this.#stderr='';this.#costBase=0;this.#modelBase={};this.#costFirst=true;this.#lifecycle=false;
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
  const asking=!!this.#ask||this.#asked.open.size>0;
  this.#asked.closeAll();
  if(this.#respawning)return;
  const turn=this.#turn;this.#clearTurn();
  this.#ask=null;
  this.alive=false;
  this.#subagents.stopAll();
  for(const w of this.#abortWaiters.splice(0))w();
  for(const w of this.#exitWaiters.splice(0))w();
  const stopping=this.stopping||this.#killing||!!turn?.aborting||(!turn&&!asking&&code===0&&!err);
  const tail=this.#stderr.trim().split('\n').slice(-6).join('\n');
  const why=err?.message||claudeError(tail||('Claude Code stopped unexpectedly: its process '+(signal?'was ended by '+signal:'exited with code '+code)+' without reporting an error, so it crashed or something outside the companion closed it.'))+(turn&&!stopping?' The conversation so far is saved; press Retry last message to continue it.':'');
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
  // A todo list edited in the panel since Claude last heard: told first, with this message (no turn of its own).
  if(this.#todoReminder){content.unshift({type:'text',text:this.#todoReminder});this.#todoReminder=undefined;delete this.#s.claudeTodoReminder;}
  return {type:'user',message:{role:'user',content}};
 }
 // Restarts claude with --resume, between turns only (a change Claude could not take live).
 async #restart(){
  if(this.#turn)return;
  this.#asked.closeAll();
  const old=this.#proc;
  if(old){this.#respawning=true;try{await new Promise(r=>{old.once('exit',r);try{old.stdin.end();}catch{}setTimeout(()=>{try{old.kill();}catch{}},3000);});}finally{this.#respawning=false;}}
  this.#subagents.stopAll();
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
 #clearTurn(){const t=this.#turn;if(!t)return;clearTimeout(t.timer);for(const x of t.stopTimers)clearTimeout(x);for(const d of t.open)clearTimeout(d.timer);this.#turn=null;}
 async #begin(input){
  await this.#ensure();
  const msg=await this.#userMessage(input);
  // open: the messages written to Claude for this turn whose result has not arrived (#messages.deliver), its prompt first.
  // held: steers kept until the turn's result where Claude reports no command_lifecycle (steer). lastResult: the result
  // the turn ends with once no message is open.
  const turn={id:input.id,open:[],held:[],startedAt:Date.now(),stopTimers:[]};
  this.#turn=turn;
  const limit=maxTimeMs(this.#s.launch?.maxTime);
  if(limit>0)turn.timer=setTimeout(()=>{if(this.#turn===turn){turn.timedOut=true;void this.abort({wait:false});}},limit);
  this.#emit({type:'agent_start'});
  // Not written (Claude's input closed): no turn is left behind, or the next message would wait for its end unseen.
  try{this.#messages.deliver(turn,input,msg);}catch(e){if(this.#turn===turn)this.#clearTurn();throw e;}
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
 // A steer is written to Claude at once (#messages.deliver, priority 'next'): Claude folds it into the running turn at its next
 // tool round, or runs it as the next turn when this one ends without another; the runner's turn lasts until then. Until
 // Claude takes it, it can be taken back (removeQueued). Steers are written in the order they were sent. Held until the
 // turn's result (#messages.sendHeld) where Claude reports no command_lifecycle (nothing would tell when it read one, or whether
 // a message written as a turn ends starts one), and while the turn is being stopped (a stopped turn sends none).
 steer(input){
  const run=this.#steering.then(()=>this.#steer(input));
  this.#steering=run.catch(()=>{});
  return run;
 }
 async #steer(input){
  const turn=this.#turn;
  // The turn ended meanwhile: the steer starts the next one, and the chat shows it as read.
  if(!turn){const r=await this.prompt(input);if(r?.agentInvoked)this.#emitUser(input);return r;}
  if(!this.#lifecycle||turn.aborting){turn.held.push(input);return {id:input?.id};}
  const before=this.#todoReminder,msg=await this.#userMessage(input);
  const reminder=before&&!this.#todoReminder?before:undefined;
  if(this.#turn!==turn||turn.aborting){this.#messages.giveBack(reminder);return this.#steer(input);}
  try{this.#messages.deliver(turn,input,msg,{steer:true,reminder});}catch(e){this.#messages.giveBack(reminder);throw e;}
  return {id:input?.id};
 }
 // A steer in the chat where Claude read it (runner.mjs moves it there and ends its Steering state).
 #emitUser(input){this.#emit({type:'message_start',message:{role:'user',content:[{type:'text',text:splitPdfRefs(String(input?.message??'')).text}]}});}
 followUp(input){return this.steer(input);}
 // Stop & send: the running turn ends and this message starts the next one.
 async interrupt(input){
  if(!this.#turn)return this.prompt(input);
  this.#turn.replaceWith=input;
  await this.abort({wait:false});
  return {id:input?.id,agentInvoked:true};
 }
 // Stop: the messages Claude has not started are taken back from its queue (a stopped turn runs no steer; the session
 // marks them not delivered), then Claude's interrupt request; SIGINT when the turn has not ended 4 s later; a kill 3 s
 // after that.
 abort({wait=true}={}){
  const turn=this.#turn;
  if(!turn){if(this.#ask)this.#closeAsk(true);this.#asked.closeAll();return Promise.resolve();}
  // A question still open would hold the turn: Claude hears it was dismissed, and its card goes.
  this.#asked.closeAll();
  if(!turn.aborting){
   turn.aborting=true;
   this.#messages.watch(turn);
   // Written before the interrupt, so Claude has them out of its queue before the stop could start one.
   for(const d of turn.open)if(!d.started&&!d.withdrawn)this.#stopTakeBack(d);
   void this.#control({subtype:'interrupt'}).then(r=>this.#interrupted(turn,r));
   const proc=this.#proc;
   turn.stopTimers.push(setTimeout(()=>{if(this.#turn===turn&&this.#proc===proc){try{proc.kill('SIGINT');}catch{}}},4000));
   turn.stopTimers.push(setTimeout(()=>{if(this.#turn===turn&&this.#proc===proc){this.#killing=true;try{proc.kill('SIGKILL');}catch{}}},7000));
  }
  if(!wait)return Promise.resolve();
  return new Promise(r=>{this.#abortWaiters.push(r);setTimeout(r,9000);});
 }
 #stopTakeBack(d){void this.#messages.takeBack(d).then(taken=>{if(taken&&this.#messages.live(d)){this.#messages.forget(d);this.#messages.giveBack(d.reminder);this.#stopped(d.turn);}});}
 // Claude's answer to the interrupt. still_queued names the messages it kept queued, which run after the stop: ours are
 // taken back once more, and one Claude cannot give back runs, its result ending the turn. No answer: none kept.
 #interrupted(turn,r){
  if(this.#turn!==turn)return;
  const q=r?.response?.still_queued;
  if(Array.isArray(q))for(const d of turn.open)if(!d.started&&q.includes(d.uuid)){d.awaited=true;this.#stopTakeBack(d);}
  turn.interrupted=true;
  this.#stopped(turn);
 }
 // A stopped turn ends once Claude answered the interrupt and nothing written for it still runs or waits to run.
 #stopped(turn){
  if(this.#turn!==turn||!turn.aborting||!turn.interrupted||turn.sending)return;
  if(turn.open.some(d=>d.started||d.awaited))return;
  this.#settle(turn,turn.lastResult||{});
 }
 #closeAsk(stopped){const q=this.#ask;if(!q)return;this.#ask=null;this.#emit({type:'extension_ui_request',id:randomUUID(),method:'cancel',targetId:q.id});if(stopped)this.#emit({type:'prompt_result',id:q.promptId,status:'aborted',sessionSettled:true});}
 // The companion's own stop (pause, archive, hide, workspace removal, engine or launch change): a running turn ends as
 // aborted (#exit), never as a failure of Claude Code.
 kill(){
  this.stopping=true;
  if(this.#turn)this.#turn.aborting=true;
  this.#asked.closeAll();
  const p=this.#proc;
  if(!p){this.#subagents.stopAll();if(this.alive){this.alive=false;this.#clearTurn();this.#ask=null;try{this.#onExit(new Error('Claude Code stopped.'),true);}catch{}}return Promise.resolve();}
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
  this.sessionId=undefined;this.#contextTokens=undefined;this.#todos=undefined;this.#todosSeen=true;this.#todoReminder=undefined;
  delete this.#s.claudeTodoReminder;delete this.#s.claudeTodosAt;
  this.#subagents.stopAll();this.#subagents.byCall.clear();this.#subagents.callByAgent.clear();this.#subagents.projDir=undefined;
  this.#emit({type:'claude_init',sessionId:null,cleared:true});
  await this.#restart();
  return {cancelled:false};
 }
 // A card's answer (the extension_ui_request ask): one of Claude's questions (#asked.request), its answers sent back as
 // AskUserQuestion's input; or the permission card: Allow once, Always allow in this session, or Deny.
 answer(id,reply){
  const question=this.#asked.open.get(id);
  if(question){
   this.#asked.open.delete(id);
   const answers=reply?.cancelled?{}:claudeAskAnswers(question.input,reply?.answers);
   this.#asked.reply(question,Object.keys(answers).length?{behavior:'allow',updatedInput:{...question.input,answers}}:{behavior:'deny',message:ASK_DECLINED});
   return;
  }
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
  if(j.type==='control_request'){this.#asked.request(j);return;}
  // Claude withdrawing a request it sent (a stop, a timeout): its question card goes too.
  if(j.type==='control_cancel_request'){const id=[...this.#asked.open].find(([,q])=>q.requestId===j.request_id)?.[0];if(id)this.#asked.close(id,false);return;}
  if(j.type==='command_lifecycle'){this.#lifecycle=true;this.#lifecycleFrame(j);return;}
  if(j.type==='stream_event'||j.type==='assistant'||j.type==='user'||j.type==='system')this.#messages.busy();
  if(j.type==='system'){
   if(j.subtype==='init'){
    if(j.session_id&&j.session_id!==this.sessionId)this.#subagents.projDir=undefined;
    if(j.session_id)this.sessionId=j.session_id;
    // Claude works in the session's folder only (the project folder, or the session's worktree or folder copy): a
    // different one means it moved (its own worktree), which Changes, overlap warnings and branch tracking (all on s.cwd)
    // would not follow.
    if(str(j.cwd)&&this.#cwd&&!samePath(j.cwd,this.#cwd))this.#emit({type:'claude_cwd',cwd:j.cwd});
    if(j.model)this.model=j.model;
    if(j.permissionMode)this.permissionMode=j.permissionMode;
    if(Array.isArray(j.slash_commands))this.#emit({type:'available_commands_update',commands:[...new Set(['clear',...j.slash_commands.filter(c=>typeof c==='string'&&/^[\w:.-]{1,100}$/.test(c))])].slice(0,400).map(name=>({name,description:CLAUDE_DESCRIPTIONS[name]||'',source:'claude'}))});
    this.#emit({type:'claude_init',sessionId:j.session_id,model:j.model,permissionMode:j.permissionMode,version:str(j.claude_code_version),mcpServers:Array.isArray(j.mcp_servers)?j.mcp_servers.slice(0,100).map(m=>({name:str(m?.name),status:str(m?.status)})):[]});
   }
   else if(j.subtype==='status'&&j.status==='compacting')this.#emit({type:'auto_compaction_start'});
   else if(j.subtype==='compact_boundary')this.#emit({type:'auto_compaction_end'});
   else if(/^task_(started|progress|updated|notification)$/.test(str(j.subtype)))this.#subagents.task(j);
   return;
  }
  if(j.type==='rate_limit_event'){this.#rate=j.rate_limit_info||{};this.#emit({type:'claude_rate',info:this.#rate});return;}
  // A subagent's own messages (Agent/Task): kept apart from the main chat (#subagents.message).
  if(j.parent_tool_use_id){if(['stream_event','assistant','user'].includes(j.type))this.#subagents.message(j);return;}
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
     if(name==='TodoWrite'){const t=claudeTodos(b.input?.todos);if(t){this.#todos=t;this.#todosSeen=true;}}
     if(name==='Task'||name==='Agent')this.#subagents.start(b.id,{agent:str(b.input?.subagent_type),description:str(b.input?.description),prompt:str(b.input?.prompt),background:b.input?.run_in_background===true});
     this.#toolNames.set(b.id,{name,shown:claudeToolName(name,b.input)});
     if(this.#toolNames.size>2000)this.#toolNames.delete(this.#toolNames.keys().next().value);
     if(CLAUDE_EDITS.has(name)){this.#editInputs.set(b.id,b.input);if(this.#editInputs.size>200)this.#editInputs.delete(this.#editInputs.keys().next().value);}
     this.#emit({type:'tool_execution_start',toolCallId:b.id,toolName:claudeToolName(name,b.input),args:claudeToolArgs(name,b.input),intent:toolIntent(name,b.input)});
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
    const call=this.#toolNames.get(b.tool_use_id),name=call?.name||'';this.#toolNames.delete(b.tool_use_id);
    const input=this.#editInputs.get(b.tool_use_id);this.#editInputs.delete(b.tool_use_id);
    if(name==='Task'||name==='Agent')this.#subagents.result(b,j.tool_use_result);
    this.#emit({type:'tool_execution_end',toolCallId:b.tool_use_id,toolName:call?.shown||'tool',isError:b.is_error===true,result:{content:claudeResultContent(b.content,j.tool_use_result),details:b.is_error?undefined:claudeEditDetails(name,input,j.tool_use_result)}});
   }
   return;
  }
  if(j.type==='result')this.#result(j);
 }
 // What became of a message written for the turn (#messages.deliver), by its uuid.
 #lifecycleFrame(j){
  const turn=this.#turn,d=turn?.open.find(x=>x.uuid===j.command_uuid);
  if(!d)return;
  if(j.state==='queued'){d.queued=true;return;}
  if(j.state==='started'||j.state==='completed'){
   // A steer folded into the running turn, or starting a turn of its own: shown in the chat where Claude read it.
   if(!d.started){d.started=true;d.awaited=false;if(d.steer&&!d.shown){d.shown=true;this.#emitUser(d.input);}}
   this.#messages.watch(turn);return;
  }
  if(!['refused','discarded','cancelled'].includes(j.state))return;
  // Being taken back (#messages.takeBack: its answer decides), or swept by a Stop: no failure of delivery.
  if(d.cancelling||d.withdrawn)return;
  if(turn.aborting){if(!d.started){this.#messages.forget(d);this.#messages.giveBack(d.reminder);this.#stopped(turn);}return;}
  this.#messages.undelivered(d,'Claude Code did not take this message (it reported it '+j.state+'), so it was not delivered. Send it again.');
 }
 #result(j){
  // Claude Code's totals add up over the process's life (or the session's, when --resume restored them): a turn costs the
  // difference from the last result, charged per model by modelUsage, so after a model switch each model is charged its own
  // share. A model whose total went down started over (/clear): all it reports is new.
  if(j.session_id)this.sessionId=j.session_id;
  const total=Number(j.total_cost_usd)||0,models=modelCosts(j.modelUsage);
  if(this.#costFirst){this.#costFirst=false;const seen=this.#s.claudeCost;
   if(seen?.sessionId&&seen.sessionId===this.sessionId&&carriesOn(seen,total,models)){this.#costBase=Number(seen.total)||0;this.#modelBase=seen.models;}}
  const charges=[];
  for(const [model,now] of Object.entries(models)){const was=this.#modelBase[model],fresh=!was||now.cost<(Number(was.cost)||0);
   const d={};for(const k of COST_KEYS)d[k]=fresh?now[k]:Math.max(0,now[k]-(Number(was[k])||0));
   if(d.cost>0||d.input||d.output||d.cacheRead||d.cacheWrite)charges.push({model,cost:d.cost,usage:{input:d.input,output:d.output,cacheRead:d.cacheRead,cacheWrite:d.cacheWrite}});}
  const cost=charges.length?charges.reduce((a,c)=>a+c.cost,0):total<this.#costBase?total:total-this.#costBase;
  this.#costBase=total;
  const hasModels=Object.keys(models).length>0;if(hasModels)this.#modelBase=models;
  const u=j.usage||{};
  const win=Object.values(j.modelUsage&&typeof j.modelUsage==='object'?j.modelUsage:{}).map(x=>Number(x?.contextWindow)||0).reduce((a,b)=>Math.max(a,b),0);if(win)this.#contextWindow=win;
  // Subagent cost estimates for models this result priced (learnPrices).
  const priced=new Set([...UNIT_PRICE.keys()]);learnPrices(j.modelUsage);
  for(const r of this.#subagents.byCall.values())if(r.model&&UNIT_PRICE.has(r.model)&&(!priced.has(r.model)||SUB_RUNNING.test(r.status)||r.endedAt>=Date.now()-60000))this.#emit({type:'subagent_lifecycle',payload:this.#subagents.view(r)});
  // costState: the totals a later process of this session carries on from, when Claude Code restores them (#costFirst).
  this.#emit({type:'claude_result',cost,model:this.model,charges,...(hasModels&&this.sessionId?{costState:{sessionId:this.sessionId,total,models}}:{}),usage:{input:u.input_tokens||0,output:u.output_tokens||0,cacheRead:u.cache_read_input_tokens||0,cacheWrite:u.cache_creation_input_tokens||0},contextTokens:this.#contextTokens,contextWindow:this.#contextWindow,durationMs:j.duration_ms,turns:j.num_turns,sessionId:this.sessionId});
  const turn=this.#turn;
  if(!turn)return;
  // The open messages this result answers: those it names (user_message_uuids: the message its turn ran for and every
  // steer folded into that turn), else those Claude started, else the oldest. A result that names none of them is another
  // turn's (a background task's notice), and they are still queued behind it.
  const named=Array.isArray(j.user_message_uuids)&&j.user_message_uuids.length?j.user_message_uuids:(typeof j.user_message_uuid==='string'&&j.user_message_uuid?[j.user_message_uuid]:null);
  let answered;
  if(named)answered=turn.open.filter(d=>named.includes(d.uuid));
  else{answered=turn.open.filter(d=>d.started);if(!answered.length)answered=turn.open.slice(0,1);}
  if(!answered.length&&(turn.open.length||turn.sending))return;
  for(const d of answered)this.#messages.forget(d);
  turn.lastResult=j;
  // Steers Claude has not read (the turn ended without another tool round) run as the next turn: this one goes on.
  this.#next(turn);
 }
 // After a message left the turn (its result, a take-back, a failed delivery): the turn goes on while messages are open,
 // sends a held steer, or ends with its last result. A stopped turn ends once nothing it waits for is left (#stopped).
 #next(turn){
  if(this.#turn!==turn||turn.sending)return;
  if(turn.aborting){this.#stopped(turn);return;}
  if(turn.open.length){this.#messages.watch(turn);return;}
  if(turn.held.length){void this.#messages.sendHeld(turn,turn.held.shift());return;}
  this.#settle(turn,turn.lastResult||{});
 }
 #settle(turn,j){
  this.#clearTurn();
  for(const w of this.#abortWaiters.splice(0))w();
  if(turn.aborting){
   this.#subagents.stopAll(true);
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
  // A question the user dismissed (#asked.request) is refused too, but is no permission to grant.
  const denials=Array.isArray(j.permission_denials)?j.permission_denials.filter(d=>d?.tool_name&&d.tool_name!=='AskUserQuestion'):[];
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
  return {isSettled:!busy&&!this.#ask&&!this.#asked.open.size,isStreaming:busy,isCompacting:false,model:{id:this.model,provider:'anthropic'},todoPhases:this.#todos||[],
   contextUsage:{tokens,contextWindow:win,percent:win&&tokens?Math.min(100,tokens/win*100):undefined},
   permissionMode:this.permissionMode,claudeSessionId:this.sessionId,rateLimit:this.#rate};
 }
 subagents(){return this.#subagents.list();}
 cancelSubagent(id){return this.#subagents.cancel(id);}
 async steerSubagent(){throw new Error(CLAUDE_STEER_UNSUPPORTED);}
 async messageSubagent(){throw new Error(CLAUDE_STEER_UNSUPPORTED);}
 async restore(){return {};}
 async entries(){return {entries:[],leafId:null};}
 async tree(){return {tree:[]};}
 async lastAssistantText(){return {text:''};}
 async sessionStats(){return {};}
 async branchMessages(){return {messages:[]};}
 async setSessionName(){}
 async setPref(){}
 // A todo list edited in the panel: Claude hears of it with the next message (#userMessage), as OMP's agent does after
 // /todo edit; kept on the session (saved) until then, so a restart in between does not lose it.
 async setTodos(phases){
  this.#todos=phases;this.#todosSeen=true;
  this.#s.claudeTodosAt=Date.now();
  this.#todoReminder=this.#s.claudeTodoReminder=claudeTodoReminder(phases);
  return {todoPhases:phases};
 }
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
 removeQueued(text,queue){return this.#messages.removeQueued(text,queue);}
 async abortBash(){}
 async loginProviders(){return {providers:[]};}
 async predictWord(){return {};}
 async predictFeedback(){}
 subagentTranscript(file,stash){return this.#subagents.transcript(file,stash);}
}

// The runner factory runner.mjs uses for sessions whose engine is 'claude'.
// prefs(): Settings › Claude Code. codeMode (on unless false) runs Claude Code's experimental code mode; with it off,
// listing is how Claude Code records the sessions (CLAUDE_CODE_ENTRYPOINT): 'claude-desktop' (the default) as the
// desktop app's, 'cli' as a terminal's (`claude --resume`, /resume), 'sdk-cli' (headless -p's own) hides them from both.
// history: claude-history.mjs's claudeFileFor(id) and claudeProjectsDir(), which find a session's transcript (todos and
// subagents of a resumed session, subagent transcript paths).
export function createClaudeRunner({prefs,history}={}){
 return {start({cwd,s,first,onEvent,onExit}){return new ClaudeSession({cwd,s,first,onEvent,onExit,prefs,history});}};
}

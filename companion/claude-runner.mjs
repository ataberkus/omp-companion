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
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude, claudeEnv } from './claude-cli.mjs';
import { claudeSessionArgs, claudePermissionMode, maxTimeMs, CLAUDE_PERMISSION_MODES } from './launch.mjs';
import { splitPdfRefs } from './pdfs.mjs';
import { samePath } from './util.mjs';
import { isCopy, copyPrompt } from './folder-copy.mjs';
import { claudeMessages, claudeSubagentMessages, claudeSubagentsOnDisk, claudeSubagentFile, claudeLastTodos } from './claude-history.mjs';

// Claude's tool names as the dashboard's tool cards know them (toolLine/keyArg in local-dist/app.js).
export const CLAUDE_TOOLS={Read:'read',Edit:'edit',MultiEdit:'edit',NotebookEdit:'edit',Write:'write',Bash:'bash',BashOutput:'bash',KillShell:'bash',KillBash:'bash',Grep:'grep',Glob:'glob',LS:'find',WebFetch:'web_fetch',WebSearch:'web_search',Task:'task',Agent:'task',TodoWrite:'todo',AskUserQuestion:'ask'};
// Claude's --effort for OMP's thinking choice.
export const EFFORT={minimal:'low',low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:'max'};
export const CLAUDE_EFFORTS=Object.keys(EFFORT);
const MAX_LINE=16*1024*1024;
// Delivery of a message written to Claude (#deliver). Each one carries its own uuid, and Claude reports what becomes of
// it in command_lifecycle frames: 'queued' when read, 'started' when a turn takes it (a steer folded into the running
// turn too), then a terminal state ('refused', 'discarded' or 'cancelled' before it started mean it will not run). Claude
// can also take a message into its queue and start no turn for it (a message written as the turn before it ends): the
// session would show the turn running forever with nothing arriving. So a message not started after START_WAIT_MS of
// silence from Claude, while nothing else written for the turn runs, is taken back from Claude's queue
// (cancel_async_message) and written again, RESENDS times at most; one Claude cannot give back, or that still starts
// nothing, is reported as not delivered once START_LIMIT_MS have passed since it was first written.
const START_WAIT_MS=30000,START_LIMIT_MS=120000,RESENDS=1;
const NOT_STARTED='Claude Code did not start a turn for this message, so it was not delivered. Send it again.';
// Claude Code's own branch/worktree system, which a panel session never uses: isolation is the companion's alone
// (New session's "Work isolated", workspaces.mjs createSession: an omp-web/<id> git worktree in ~/.omp-web/worktrees/
// <session id>, or, for a folder that is not a Git repository or has no commits yet, a copy of the folder in the same place
// with its own repository on an omp-web/<id> branch, folder-copy.mjs), or none, and then Claude works in the project
// folder on its current branch. In a folder copy everything below applies the same way, and the copy is s.cwd, so it is
// the session's folder for the cwd check in #handle. Claude's system has three
// ways in, all making a new branch in <repo>/.claude/worktrees/ that Changes, Finish worktree and Disk space never see
// (a fourth way, plain git through the shell, is the last item):
// - the model's EnterWorktree tool (ExitWorktree moves the session back out): both are denied by name below, and
//   dropped from the session's allowed tools, so an allow rule (Launch options, "Always allow") cannot bring them back;
// - the Agent tool's isolation:"worktree" (a subagent in its own worktree) and the --worktree flag (never passed here):
//   both create through Claude's WorktreeCreate hook when one is set, so CLAUDE_SETTINGS sets one that always fails;
// - background-session isolation (worktree.bgIsolation), which would block edits until EnterWorktree: set to 'none';
// - git itself through Bash, PowerShell or Monitor (git switch -c, git checkout -b, git branch <name>, git worktree add,
//   in any chain, git -C or nested shell): Claude Code's own prompt says "If on the default branch, branch first", so
//   asked to push, the model made a feature branch in the project folder. A PreToolUse hook (claude-git-guard.mjs) refuses
//   these with exit 2, which no allow rule or permission mode overrides and which also runs for subagents' tool calls
//   (Claude Code passes them the same hooks, with an agent_id); CLAUDE_BASE_PROMPT tells the model so up front.
// Applied on every start (#args), so restarts, --resume and model or permission changes keep it, isolated or not (in an
// omp-web/<id> worktree or folder copy a switched branch would also break Finish worktree and Finish copy). A folder copy
// session also gets copyPrompt (folder-copy.mjs) in its --append-system-prompt: where the copy is and what was left out.
export const CLAUDE_BLOCKED_TOOLS=['EnterWorktree','ExitWorktree'];
const blockedTool=t=>CLAUDE_BLOCKED_TOOLS.includes(String(t).replace(/\(.*$/,''));
// The git guard as a hook command. Claude Code runs hooks in Git Bash, or PowerShell where there is none: a bare program
// name and a single-quoted path read the same in both (a quoted program path would not run in PowerShell). The program is
// the runtime running the companion (node, or the desktop app's bun), whose folder #spawn adds to Claude's PATH.
const GUARD_SCRIPT=fileURLToPath(new URL('./claude-git-guard.mjs',import.meta.url)).replace(/\\/g,'/');
const RUNTIME=path.basename(process.execPath).replace(/\.exe$/i,'');
const quote=s=>s.includes("'")?'"'+s+'"':"'"+s+"'";
export const hookCommand=script=>(/^[\w.-]+$/.test(RUNTIME)?RUNTIME:quote(process.execPath.replace(/\\/g,'/')))+' '+quote(script.replace(/\\/g,'/'));
export const GIT_GUARD_COMMAND=hookCommand(GUARD_SCRIPT);
// Puts the runtime hookCommand names by its bare name on PATH, findable however the companion was started (last, so it
// never shadows the user's own node or bun).
export function withRuntimePath(env){
 const pathKey=Object.keys(env).find(k=>k.toUpperCase()==='PATH')||'PATH',runtimeDir=path.dirname(process.execPath);
 if(!String(env[pathKey]||'').split(path.delimiter).some(d=>samePath(d,runtimeDir)))env[pathKey]=[env[pathKey],runtimeDir].filter(Boolean).join(path.delimiter);
 return env;
}
// The settings every Claude Code session starts with (one --settings, which code mode's env joins): no worktree may be
// created (exit 1 fails WorktreeCreate in bash, cmd and PowerShell alike), background isolation stays off, and no shell
// command may create or switch a branch or worktree (GIT_GUARD_COMMAND).
const CLAUDE_SETTINGS={hooks:{WorktreeCreate:[{hooks:[{type:'command',command:'exit 1'}]}],
 PreToolUse:[{matcher:'Bash|PowerShell|Monitor',hooks:[{type:'command',command:GIT_GUARD_COMMAND,timeout:15}]}]},worktree:{bgIsolation:'none'}};
// Said before the user's own Append to system prompt text, in the same --append-system-prompt (#args): the rule the
// guard enforces, so the model neither tries nor follows Claude Code's "branch first".
export const CLAUDE_BASE_PROMPT='This session runs in OMP Control Room, which manages git branches and worktrees itself. Never create, switch, rename or delete git branches or worktrees (git checkout -b, git switch, git branch <name>, git worktree add and the like are refused): work on the branch that is already checked out. When asked to commit or push, commit on the current branch and push that branch, even when it is the default branch; this overrides any instruction to create a branch first. If the user explicitly asks for a new branch or worktree, tell them to create or switch it themselves in a terminal.';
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
// A code-mode REPL script that asks the user (tools.AskUserQuestion(...)) is shown as the question it is, not as "REPL".
const REPL_ASK=/\btools\s*\.\s*AskUserQuestion\s*\(/;
export const claudeToolName=(name,input)=>name==='REPL'&&REPL_ASK.test(str(input?.code))?'ask':CLAUDE_TOOLS[name]||name;
// What a question call asks, for its tool line: its questions' headers (else the questions), from the input or, for a
// REPL script, from its header: / question: string literals.
function askIntent(name,input){
 let parts=[];
 if(name==='AskUserQuestion'){const qs=Array.isArray(input?.questions)?input.questions:[];parts=qs.map(q=>str(q?.header)||str(q?.question));}
 else if(claudeToolName(name,input)==='ask'){
  const lit=key=>[...str(input?.code).matchAll(new RegExp('\\b'+key+'\\s*:\\s*(["\'`])((?:\\\\.|(?!\\1)[^\\\\])*)\\1','g'))].map(m=>m[2]);
  parts=lit('header');if(!parts.length)parts=lit('question');
 }
 const text=parts.filter(Boolean).join(' · ');
 return text.length>300?text.slice(0,300)+'…':text;
}
// The line a tool card shows under its name: Bash's and a Task's own description, or what a question asks.
export const toolIntent=(name,input)=>['Bash','Task','Agent'].includes(name)?str(input?.description):askIntent(name,input);
// AskUserQuestion's questions ({question, header, options:[{label, description, preview}], multiSelect}) as the panel's
// ask card questions (runner.mjs askQuestion). Labels stay exact: the answer names them back to Claude. Claude marks its
// suggested option with a "(Recommended)" label.
export function claudeAskQuestions(input){
 const list=Array.isArray(input?.questions)?input.questions.slice(0,20):[];
 return list.map((x,i)=>{
  const options=(Array.isArray(x?.options)?x.options:[]).filter(o=>typeof o?.label==='string'&&o.label).slice(0,50)
   .map(o=>({label:o.label,...(str(o.description)?{description:o.description}:{}),...(str(o.preview)?{preview:o.preview}:{})}));
  const rec=options.findIndex(o=>/\(recommended\)\s*$/i.test(o.label));
  return {id:'q'+i,question:str(x?.question)||str(x?.header)||'Question',...(str(x?.header)?{header:x.header}:{}),multi:x?.multiSelect===true,options,...(rec>=0?{recommended:rec}:{})};
 });
}
// The card's answers ({id, selectedOptions, customInput}, session-views.mjs askAnswers) as AskUserQuestion's answers:
// each question's own text to its picked labels and typed answer, comma-separated as Claude joins a multi-select.
export function claudeAskAnswers(input,answers){
 const list=Array.isArray(input?.questions)?input.questions:[],out={};
 claudeAskQuestions(input).forEach((q,i)=>{
  const a=(Array.isArray(answers)?answers:[]).find(x=>x?.id===q.id);
  const parts=[...(Array.isArray(a?.selectedOptions)?a.selectedOptions:[]),str(a?.customInput).trim()].filter(v=>typeof v==='string'&&v);
  const key=str(list[i]?.question)||q.question;
  if(parts.length)out[key]=parts.join(', ');
 });
 return out;
}
const ASK_DECLINED='The user dismissed the questions without answering them.';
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
// An Edit's or MultiEdit's own old/new strings as the same diff, for a result that carries no structuredPatch. Each edit
// is placed by finding its old text in the file as it stood before the call (the result's originalFile, edited in turn);
// without it the lines are numbered from 1.
function stringsDiff(edits,original){
 let text=typeof original==='string'?original:null;const out=[];
 for(const e of edits.slice(0,200)){
  const o=str(e?.old_string),n=str(e?.new_string);if(o===n)continue;
  const at=text!==null&&o?text.indexOf(o):-1,start=at>=0?text.slice(0,at).split('\n').length:1;
  if(at>=0)text=e?.replace_all?text.split(o).join(n):text.slice(0,at)+n+text.slice(at+o.length);
  if(o)o.split('\n').forEach((l,i)=>out.push('-'+(start+i)+'|'+l));
  if(n)n.split('\n').forEach((l,i)=>out.push('+'+(start+i)+'|'+l));
 }
 return out.join('\n');
}
// A tool call's edit as editFiles reads it ({diff,path,op}): the result's structuredPatch, else (Edit, MultiEdit) the
// call's own old/new strings. input: the tool_use input; result: the tool_use_result (toolUseResult in a transcript).
export function claudeEditDetails(name,input,result){
 const r=result&&typeof result==='object'?result:{},i=input&&typeof input==='object'?input:{};
 let diff=patchDiff(r.structuredPatch);
 if(!diff&&name==='Edit')diff=stringsDiff([i],r.originalFile);
 if(!diff&&name==='MultiEdit')diff=stringsDiff(Array.isArray(i.edits)?i.edits:Array.isArray(r.edits)?r.edits:[],r.originalFile);
 if(!diff)return undefined;
 return {diff,path:str(r.filePath)||str(r.file_path)||str(i.file_path),op:name==='Write'?(r.type==='create'?'create':'write'):'edit'};
}
// The tools whose input claudeEditDetails needs again when their result arrives.
export const CLAUDE_EDITS=new Set(['Edit','MultiEdit']);
// tool_result content as OMP content blocks (text and images). An image read Claude Code recorded only in its
// tool_use_result ({type:'image', file:{base64, type}}) gives that image.
export function claudeResultContent(c,res){
 const out=typeof c==='string'?[{type:'text',text:c}]:!Array.isArray(c)?[]:c.map(b=>b?.type==='text'?{type:'text',text:str(b.text)}:b?.type==='image'&&b.source?.type==='base64'?{type:'image',data:b.source.data,mimeType:b.source.media_type}:null).filter(Boolean);
 const f=res&&typeof res==='object'&&res.type==='image'?res.file:null;
 if(f&&typeof f.base64==='string'&&typeof f.type==='string'&&!out.some(b=>b.type==='image'))out.push({type:'image',data:f.base64,mimeType:f.type});
 return out;
}
// Claude's TodoWrite list as the panel's todo phases.
export function claudeTodos(todos){
 if(!Array.isArray(todos))return undefined;
 const status={pending:'pending',in_progress:'in_progress',completed:'completed'};
 return [{name:'Todos',tasks:todos.slice(0,200).map(t=>({content:str(t?.content).slice(0,2000)||'(task)',status:status[t?.status]||'pending'}))}];
}
// A todo list edited in the panel, told to Claude with its next message (setTodos) as the TUI tells OMP's agent
// (todo-host.mjs reminder), in TodoWrite's own form: one list of {content, status}.
const TODO_STATUS={pending:'pending',in_progress:'in_progress',completed:'completed',blocked:'pending',abandoned:'completed'};
export function claudeTodoReminder(phases){
 const todos=(Array.isArray(phases)?phases:[]).flatMap(p=>Array.isArray(p?.tasks)?p.tasks:[]).filter(t=>str(t?.content).trim())
  .map(t=>({content:str(t.content).slice(0,2000)+(t.status==='abandoned'?' (abandoned)':''),status:TODO_STATUS[t.status]||'pending'}));
 return ['<system-reminder>','The user manually modified the todo list (edited in the panel).','Current todo list (TodoWrite format; keep it as your todo list from now on):','',todos.length?JSON.stringify(todos,null,1):'(empty)','</system-reminder>'].join('\n');
}
// Claude's per-token list price is not in its stream, but each result's modelUsage gives a model's cost with its token
// counts. Anthropic prices every token kind as a fixed multiple of the input price (output 5×, cache reads 0.1×, 5-minute
// cache writes 1.25×, 1-hour ones 2×; web searches $0.01 each), so one result is enough to learn a model's input price.
// A subagent's cost is that price times its own tokens: an estimate, never added to the turn's cost (claude_result) or the
// session's, because total_cost_usd and modelUsage already count every call in the process, its subagents' included.
const UNIT_PRICE=new Map();
const weighted=u=>(u.input||0)+5*(u.output||0)+0.1*(u.cacheRead||0)+1.25*(u.cacheWrite5m||0)+2*(u.cacheWrite1h||0);
function learnPrices(modelUsage){
 for(const [model,u] of Object.entries(modelUsage&&typeof modelUsage==='object'?modelUsage:{})){
  const cost=(Number(u?.costUSD)||0)-0.01*(Number(u?.webSearchRequests)||0);
  const w5=Number(u?.cacheCreationEphemeral5mInputTokens),w1=Number(u?.cacheCreationEphemeral1hInputTokens);
  const w=weighted({input:Number(u?.inputTokens)||0,output:Number(u?.outputTokens)||0,cacheRead:Number(u?.cacheReadInputTokens)||0,
   cacheWrite5m:Number.isFinite(w5)||Number.isFinite(w1)?w5||0:Number(u?.cacheCreationInputTokens)||0,cacheWrite1h:w1||0});
  if(cost>0&&w>1000)UNIT_PRICE.set(model,cost/w);
 }
}
// A message's usage block (Claude's API shape) in the counts weighted() reads.
function usageOf(u){
 if(!u||typeof u!=='object')return null;
 const c=u.cache_creation||{},w5=Number(c.ephemeral_5m_input_tokens),w1=Number(c.ephemeral_1h_input_tokens);
 return {input:Number(u.input_tokens)||0,output:Number(u.output_tokens)||0,cacheRead:Number(u.cache_read_input_tokens)||0,
  cacheWrite5m:Number.isFinite(w5)||Number.isFinite(w1)?w5||0:Number(u.cache_creation_input_tokens)||0,cacheWrite1h:w1||0};
}
// What each model cost so far by a result's modelUsage: Claude Code's running totals for its process, or for the whole session
// when a --resume restored them (it does when this session was the last one its project saved on a clean exit).
const COST_KEYS=['cost','input','output','cacheRead','cacheWrite'];
function modelCosts(modelUsage){
 const out={};
 for(const [model,u] of Object.entries(modelUsage&&typeof modelUsage==='object'?modelUsage:{}))if(model)
  out[model]={cost:Number(u?.costUSD)||0,input:Number(u?.inputTokens)||0,output:Number(u?.outputTokens)||0,cacheRead:Number(u?.cacheReadInputTokens)||0,cacheWrite:Number(u?.cacheCreationInputTokens)||0};
 return out;
}
// Whether a new process's first totals carry on from `seen` (the session's totals the companion saw last): every model it
// counted is there with at least as much spent and used. A fresh process only has the models of its own first turn, and
// matches only after outdoing the whole earlier session on every count.
const carriesOn=(seen,total,models)=>total>=(Number(seen.total)||0)&&Object.keys(seen.models||{}).length>0&&Object.entries(seen.models).every(([m,b])=>models[m]&&COST_KEYS.every(k=>models[m][k]>=(Number(b?.[k])||0)));
// Claude Code's headless mode has no way to message a subagent: it answers send_task_message with "Unsupported control
// request subtype" (checked against Claude Code 2.1.332). Stop works (stop_task).
export const CLAUDE_STEER_UNSUPPORTED='Claude Code cannot send a message to a subagent: its headless mode has no way to reach one (send_task_message is unsupported). Stop the subagent, or tell the main conversation what to change.';
const SUB_MAX=50,SUB_RECORDS=3000;
const SUB_RUNNING=/run|start/;
// A task event's final status as the panel's: completed, failed or stopped.
const subFinal=v=>/kill|stop|cancel|abort|interrupt/i.test(v)?'stopped':/fail|error/i.test(v)?'failed':'completed';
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
 // #costBase/#modelBase: the totals this process reported last (#result charges the difference); #costFirst: none yet.
 #s;#cwd;#first;#onEvent;#onExit;#proc;#buf='';#stderr='';#turn=null;#ask=null;#controls=new Map();#costBase=0;#modelBase={};#costFirst=true;
 #respawning=false;#needsRestart=false;#extraTools=[];#dropExtra=false;#quietLocal=0;#contextTokens;#contextWindow;#todos;#rate;
 #exitWaiters=[];#abortWaiters=[];#killing=false;#toolNames=new Map();#editInputs=new Map();
 // Claude's questions to the user (AskUserQuestion through can_use_tool, #hostRequest) waiting on their card: card id to
 // {requestId, input, proc}. Apart from #ask (the permission card after a turn): a question comes while a turn runs.
 #questions=new Map();
 // #lifecycle: this process reports command_lifecycle frames (Claude Code builds that do not are followed by their turn's
 // output instead). #steering: the steers being written, one after another (steer).
 #lifecycle=false;#steering=Promise.resolve();
 #prefs;#history;
 // Subagents (the Agent/Task tool), by the id of the tool call that started each: what subagents() lists and the Activity
 // panel shows. #subByAgent: Claude's own agent id (task_id) to that tool call id.
 #subs=new Map();#subByAgent=new Map();#projDir;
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
  const id=this.sessionId,file=await this.#mainFile();
  if(!file||this.sessionId!==id)return;
  if(!this.#todosSeen){
   const last=await claudeLastTodos(file).catch(()=>null),edited=Number(this.#s.claudeTodosAt)||0;
   if(last&&!this.#todosSeen&&this.sessionId===id&&!(edited&&Date.parse(last.at)<edited)){const t=claudeTodos(last.todos);if(t)this.#todos=t;}
  }
  const disk=await claudeSubagentsOnDisk(file,SUB_MAX).catch(()=>[]);
  if(this.sessionId!==id)return;
  for(const d of disk){
   if(this.#subs.has(d.id))continue;
   const r=this.#subRec(d.id);
   Object.assign(r,{agentId:d.agentId,agent:d.agent,description:d.description,model:d.model,sessionFile:d.file,status:d.stopped?'stopped':'completed',startedAt:Date.parse(d.startedAt)||Date.now(),endedAt:Date.parse(d.updatedAt)||Date.now(),restored:true});
   this.#subByAgent.set(d.agentId,d.id);
  }
 }
 // This session's transcript file (<project>/<session id>.jsonl), once Claude has written it.
 async #mainFile(){
  const id=this.sessionId;if(!id)return undefined;
  if(this.#projDir){const f=path.join(this.#projDir,id+'.jsonl');try{await fs.access(f);return f;}catch{}}
  let f;try{f=await this.#history.claudeFileFor?.(id);}catch{}
  if(f&&this.sessionId===id){this.#projDir=path.dirname(f);return f;}
  // Not found yet (a fresh session's file appears with its first message): Claude's folder for this cwd.
  const root=this.#history.claudeProjectsDir?.();
  if(root&&this.#cwd){this.#projDir=path.join(root,String(this.#cwd).replace(/[^a-zA-Z0-9]/g,'-'));return path.join(this.#projDir,id+'.jsonl');}
  return undefined;
 }
 // ---- subagents ----
 #subRec(id){
  let r=this.#subs.get(id);
  if(r)return r;
  r={id,agentId:'',agent:'task',description:'',prompt:'',status:'started',startedAt:Date.now(),endedAt:0,model:'',usage:{input:0,output:0,cacheRead:0,cacheWrite5m:0,cacheWrite1h:0},
   msgIds:new Set(),toolIds:new Set(),totalTokens:0,toolCount:0,currentTool:'',lastIntent:'',durationMs:0,summary:'',background:false,sessionFile:'',records:[],thinking:'',thinkId:''};
  this.#subs.set(id,r);
  // Bounded like subagentList (runner.mjs keeps the last 50): finished ones go first.
  while(this.#subs.size>SUB_MAX){const old=[...this.#subs.values()].find(x=>!SUB_RUNNING.test(x.status))||this.#subs.values().next().value;this.#subs.delete(old.id);if(old.agentId)this.#subByAgent.delete(old.agentId);}
  return r;
 }
 #subCost(r){const p=UNIT_PRICE.get(r.model);return p?p*weighted(r.usage):undefined;}
 // A subagent as subagentView (session-views.mjs) keeps it: flat progress values only. Claude subagents cannot be
 // steered or messaged (steerable:false hides Steer and the message box on the web and in the iOS app).
 #subView(r){
  const u=r.usage,tokens=Math.max(r.totalTokens,u.input+u.output+u.cacheRead+u.cacheWrite5m+u.cacheWrite1h),cost=this.#subCost(r);
  const running=SUB_RUNNING.test(r.status);
  return {id:r.id,agent:r.agent||'task',description:r.description,status:r.status,sessionFile:r.sessionFile,parentToolCallId:r.id,steerable:false,lastUpdate:r.updatedAt||r.startedAt,
   progress:{id:r.id,status:r.status,agentId:r.agentId,model:r.model,effort:this.#effort(),tokens,inputTokens:u.input+u.cacheRead+u.cacheWrite5m+u.cacheWrite1h,outputTokens:u.output,
    toolCount:r.toolCount,...(running&&r.currentTool?{currentTool:r.currentTool}:{}),...(running&&r.lastIntent?{lastIntent:r.lastIntent}:{}),
    durationMs:r.durationMs||((r.endedAt||Date.now())-r.startedAt),startedAt:new Date(r.startedAt).toISOString(),...(cost!==undefined?{cost,costEstimated:true}:{}),
    ...(r.summary?{summary:r.summary}:{}),...(r.background?{background:true}:{})}};
 }
 #subEmit(r){r.updatedAt=Date.now();this.#emit({type:'subagent_lifecycle',payload:this.#subView(r)});}
 // Its transcript path (subagents/agent-<agent id>.jsonl beside the session's), once both ids are known.
 async #subFile(r){
  if(r.sessionFile||!r.agentId)return;
  const main=await this.#mainFile();
  if(!main||r.sessionFile)return;
  r.sessionFile=claudeSubagentFile(main,r.agentId);
  this.#subEmit(r);
 }
 #subStart(id,{agent,description,prompt,background}={}){
  const known=this.#subs.has(id),r=this.#subRec(id);
  if(agent)r.agent=agent;if(description)r.description=description.slice(0,300);if(prompt)r.prompt=prompt.slice(0,4000);if(background)r.background=true;
  if(!known){r.status='started';this.#subEmit(r);r.status='running';}
  else if(r.status==='started')r.status='running';
  this.#subEmit(r);
  return r;
 }
 #subEnd(r,status,summary){
  if(!r)return;
  if(SUB_RUNNING.test(r.status)){r.status=status;r.endedAt=r.endedAt||Date.now();}
  if(summary&&!r.summary)r.summary=summary.slice(0,4000);
  r.currentTool='';
  if(r.thinking)this.#emit({type:'subagent_event',payload:{id:r.id,event:{type:'message_end',message:{role:'assistant',content:[{type:'thinking',thinking:r.thinking.slice(-40000)}],timestamp:Date.now()}}}});
  this.#subEmit(r);
 }
 // Every subagent still at work stops with the process or turn that ran it (#exit, kill, /clear, restart). only: the ones
 // that ran in the foreground of a stopped turn (background ones go on in the same process).
 #subsStop(foregroundOnly=false){for(const r of this.#subs.values())if(SUB_RUNNING.test(r.status)&&!(foregroundOnly&&r.background))this.#subEnd(r,'stopped');}
 #subRecord(r,j){r.records.push({type:j.type,message:j.message,uuid:str(j.uuid),timestamp:str(j.timestamp)||new Date().toISOString(),...(j.tool_use_result?{toolUseResult:j.tool_use_result}:{})});if(r.records.length>SUB_RECORDS)r.records.splice(0,r.records.length-SUB_RECORDS);}
 // A message of a subagent (parent_tool_use_id: the tool call that started it). It never reaches the main chat: its
 // thinking goes to the Activity panel's live reasoning (subagent_event), its tool calls to the card's progress, and all of
 // it to the transcript Watch → opens while the subagent runs.
 #subMessage(j){
  const r=this.#subRec(j.parent_tool_use_id),fresh=r.status==='started';
  if(str(j.agent_id)&&!r.agentId){r.agentId=j.agent_id;this.#subByAgent.set(r.agentId,r.id);void this.#subFile(r).catch(()=>{});}
  if(!r.description&&str(j.task_description))r.description=j.task_description.slice(0,300);
  if((!r.agent||r.agent==='task')&&str(j.subagent_type))r.agent=j.subagent_type;
  if(fresh){this.#subEmit(r);r.status='running';}
  const think=text=>{r.thinking=text.slice(-40000);this.#emit({type:'subagent_event',payload:{id:r.id,event:{type:'message_update',message:{role:'assistant',content:[{type:'thinking',thinking:r.thinking}],timestamp:Date.now()}}}});};
  if(j.type==='stream_event'){
   const e=j.event||{};
   if(e.type==='message_start'){r.thinkId=str(e.message?.id)||randomUUID();r.liveThinking='';}
   else if(e.type==='content_block_delta'&&e.delta?.type==='thinking_delta'&&e.delta.thinking){r.liveThinking=((r.liveThinking||'')+e.delta.thinking).slice(-40000);think(r.liveThinking);}
   return;
  }
  if(j.type==='assistant'){
   const m=j.message||{};
   if(str(m.model)&&m.model!=='<synthetic>')r.model=m.model;
   const u=usageOf(m.usage),mid=str(m.id);
   if(u&&!(mid&&r.msgIds.has(mid))){if(mid)r.msgIds.add(mid);for(const k of Object.keys(r.usage))r.usage[k]+=u[k];}
   this.#subRecord(r,j);
   const blocks=Array.isArray(m.content)?m.content:[];
   const th=blocks.filter(b=>b?.type==='thinking'&&b.thinking).map(b=>b.thinking).join('\n\n');
   if(th){if(mid&&r.thinkId===mid&&r.thinking&&!r.liveThinking)think(r.thinking+'\n\n'+th);else think(th);r.thinkId=mid;r.liveThinking='';}
   for(const b of blocks)if(b?.type==='tool_use'){const name=str(b.name);if(str(b.id))r.toolIds.add(b.id);r.toolCount=Math.max(r.toolCount,r.toolIds.size);r.currentTool=claudeToolName(name,b.input);const intent=toolIntent(name,b.input)||str(b.input?.file_path)||str(b.input?.pattern)||str(b.input?.command).split('\n')[0];if(intent)r.lastIntent=intent.slice(0,300);}
  }
  else if(j.type==='user'){this.#subRecord(r,j);if(Array.isArray(j.message?.content)&&j.message.content.some(b=>b?.type==='tool_result'))r.currentTool='';}
  this.#subEmit(r);
 }
 // Claude's task events (system task_started, task_progress, task_updated, task_notification) for its subagents; other
 // tasks (background shells, workflows) are not subagents.
 #task(j){
  const tid=str(j.task_id),known=this.#subByAgent.get(tid),id=str(j.tool_use_id)||known;
  if(!id)return;
  if(j.subtype==='task_started'){
   if(str(j.task_type)&&!/agent/i.test(j.task_type))return;
   const r=this.#subStart(id,{agent:str(j.subagent_type),description:str(j.description),prompt:str(j.prompt),background:j.is_backgrounded===true});
   if(tid&&!r.agentId){r.agentId=tid;this.#subByAgent.set(tid,id);void this.#subFile(r).catch(()=>{});}
   return;
  }
  const r=this.#subs.get(id);if(!r)return;
  if(tid&&!r.agentId){r.agentId=tid;this.#subByAgent.set(tid,id);void this.#subFile(r).catch(()=>{});}
  const u=j.usage||{};
  if(Number(u.total_tokens))r.totalTokens=Number(u.total_tokens);
  if(Number(u.tool_uses))r.toolCount=Math.max(r.toolCount,Number(u.tool_uses));
  if(Number(u.duration_ms))r.durationMs=Number(u.duration_ms);
  if(j.subtype==='task_progress'){if(str(j.last_tool_name))r.currentTool=CLAUDE_TOOLS[j.last_tool_name]||j.last_tool_name;if(str(j.description))r.lastIntent=j.description.slice(0,300);this.#subEmit(r);return;}
  if(j.subtype==='task_updated'){const st=str(j.patch?.status);if(Number(j.patch?.end_time))r.endedAt=Number(j.patch.end_time);if(st&&!/run|pend/i.test(st))this.#subEnd(r,subFinal(st));else this.#subEmit(r);return;}
  if(j.subtype==='task_notification'){this.#subEnd(r,subFinal(str(j.status)),str(j.summary));}
 }
 // The Agent/Task tool's own result: the subagent's answer (a background one only reports that it started).
 #subResult(b,res){
  const r=this.#subs.get(b.tool_use_id);if(!r)return;
  const o=res&&typeof res==='object'?res:{};
  if(str(o.agentId)&&!r.agentId){r.agentId=o.agentId;this.#subByAgent.set(r.agentId,r.id);void this.#subFile(r).catch(()=>{});}
  if(str(o.resolvedModel))r.model=r.model||o.resolvedModel;
  if(/async|launch/i.test(str(o.status))){r.background=true;this.#subEmit(r);return;}
  if(Number(o.totalTokens))r.totalTokens=Number(o.totalTokens);
  if(Number(o.totalToolUseCount))r.toolCount=Math.max(r.toolCount,Number(o.totalToolUseCount));
  if(Number(o.totalDurationMs))r.durationMs=Number(o.totalDurationMs);
  // The final message's usage (its reply is the tool's result, not a message of its own in the stream).
  const u=usageOf(o.usage);if(u&&r.status!=='stopped')for(const k of Object.keys(r.usage))r.usage[k]+=u[k];
  const text=(Array.isArray(o.content)?o.content:claudeResultContent(b.content)).filter(x=>x?.type==='text').map(x=>str(x.text)).join('\n').replace(/<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>\s*/g,'').trim();
  if(text&&!b.is_error)this.#subRecord(r,{type:'assistant',message:{role:'assistant',model:r.model,content:[{type:'text',text}]},uuid:'result-'+r.id});
  this.#subEnd(r,b.is_error?(/interrupt|stopp|cancel/i.test(text)?'stopped':'failed'):subFinal(str(o.status)||'completed'),text);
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
   // Permission prompts reach this host as can_use_tool control requests (#hostRequest): AskUserQuestion's questions go to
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
  const asking=!!this.#ask||this.#questions.size>0;
  this.#closeQuestions();
  if(this.#respawning)return;
  const turn=this.#turn;this.#clearTurn();
  this.#ask=null;
  this.alive=false;
  this.#subsStop();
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
  this.#closeQuestions();
  const old=this.#proc;
  if(old){this.#respawning=true;try{await new Promise(r=>{old.once('exit',r);try{old.stdin.end();}catch{}setTimeout(()=>{try{old.kill();}catch{}},3000);});}finally{this.#respawning=false;}}
  this.#subsStop();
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
  // open: the messages written to Claude for this turn whose result has not arrived (#deliver), its prompt first.
  // held: steers kept until the turn's result where Claude reports no command_lifecycle (steer). lastResult: the result
  // the turn ends with once no message is open.
  const turn={id:input.id,open:[],held:[],startedAt:Date.now(),stopTimers:[]};
  this.#turn=turn;
  const limit=maxTimeMs(this.#s.launch?.maxTime);
  if(limit>0)turn.timer=setTimeout(()=>{if(this.#turn===turn){turn.timedOut=true;void this.abort({wait:false});}},limit);
  this.#emit({type:'agent_start'});
  // Not written (Claude's input closed): no turn is left behind, or the next message would wait for its end unseen.
  try{this.#deliver(turn,input,msg);}catch(e){if(this.#turn===turn)this.#clearTurn();throw e;}
 }
 // Writes a user message under a fresh uuid, open on the turn until a result answers it. steer: sent while the turn runs
 // (priority 'next': Claude folds it into the running turn at its next tool round); shown: already in the chat where
 // Claude read it; reminder: the todo reminder it carries (#giveBack); replace: the message this one resends (#unstarted);
 // first: when the message was first written, kept across its resends.
 #deliver(turn,input,msg,{steer=false,shown=false,reminder,replace,attempt=0,first=Date.now()}={}){
  const uuid=randomUUID();
  this.#write({...msg,uuid,...(steer?{priority:'next'}:{})});
  const d={turn,input,msg,uuid,steer,shown,reminder,attempt,first,started:false,queued:false,cancelling:false,withdrawn:false,awaited:false,timer:null};
  const i=replace?turn.open.indexOf(replace):-1;
  if(i>=0)turn.open[i]=d;else turn.open.push(d);
  this.#watch(turn);
  return d;
 }
 #live(d){return this.#turn===d.turn&&d.turn.open.includes(d);}
 #forget(d){clearTimeout(d.timer);d.timer=null;const i=d.turn.open.indexOf(d);if(i>=0)d.turn.open.splice(i,1);}
 // The start watch (START_WAIT_MS above) runs on the messages Claude has not started, and only while nothing written for
 // the turn runs: a steer waits in Claude's queue for as long as the turn's tools take, which is no failure to start.
 #watch(turn){
  if(this.#turn!==turn)return;
  const idle=!turn.aborting&&!turn.sending&&!turn.open.some(d=>d.started);
  for(const d of turn.open){
   if(!idle||d.started||d.cancelling||d.withdrawn){clearTimeout(d.timer);d.timer=null;continue;}
   if(!d.timer)d.timer=setTimeout(()=>{d.timer=null;void this.#unstarted(d);},START_WAIT_MS);
  }
 }
 // Claude is at work on a turn. With lifecycle frames that turn may be another one (a background task's notice) with the
 // messages still queued behind it: Claude is busy, not stuck, so their wait starts over. Without them, it is the turn of
 // the message written last (steers are held there, so no other one waits).
 #busy(){
  const turn=this.#turn;if(!turn)return;
  for(const d of turn.open){if(!this.#lifecycle)d.started=true;clearTimeout(d.timer);d.timer=null;}
  this.#watch(turn);
 }
 // Takes a message back from Claude's queue (cancel_async_message): true when it was there and now will not run. One
 // request per message at a time, which the start watch, Cancel or Edit (removeQueued) and Stop share.
 #takeBack(d){
  if(!d.takeBack){
   d.cancelling=true;clearTimeout(d.timer);d.timer=null;
   d.takeBack=this.#control({subtype:'cancel_async_message',message_uuid:d.uuid}).then(r=>{d.cancelling=false;d.takeBack=null;return r.response?.cancelled===true;});
  }
  return d.takeBack;
 }
 // No turn started for the message: taken back from Claude's queue and written again, or reported as not delivered.
 async #unstarted(d){
  const turn=d.turn;
  if(!this.#live(d)||turn.aborting||d.withdrawn)return;
  const taken=await this.#takeBack(d);
  if(!this.#live(d)||turn.aborting||d.withdrawn)return;
  if(taken){
   // Out of Claude's queue: it cannot run twice.
   if(d.attempt>=RESENDS)return this.#undelivered(d,NOT_STARTED);
   try{this.#deliver(turn,d.input,d.msg,{steer:d.steer,shown:d.shown,reminder:d.reminder,replace:d,attempt:d.attempt+1,first:d.first});}
   catch(e){this.#undelivered(d,'Claude Code could not take this message: '+e.message+' It was not delivered. Send it again.');}
   return;
  }
  // Not in the queue: taken for a turn still being set up (MCP servers connecting), never read, or a Claude Code that
  // does not know the request. Waited for up to START_LIMIT_MS.
  if(Date.now()-d.first<START_LIMIT_MS){this.#watch(turn);return;}
  this.#undelivered(d,NOT_STARTED);
 }
 // The message will not run: it is marked not delivered (claude_undelivered, runner.mjs). Claude may still hold it, so
 // the next turn starts a fresh process (--resume) where it cannot run unasked. The turn's own prompt ends the turn in an
 // error that says so, taking back the steers queued behind it; a steer leaves the turn to go on, or to end as its last
 // result ended it.
 #undelivered(d,why){
  const turn=d.turn;
  if(!this.#live(d)||turn.aborting)return;
  this.#forget(d);
  this.#needsRestart=true;
  const own=splitPdfRefs(String(d.input?.message??'')).text;
  this.#emit({type:'claude_undelivered',text:own,hasImage:Array.isArray(d.input?.images)&&d.input.images.length>0});
  if(d.steer){this.#next(turn);return;}
  for(const x of turn.open)if(!x.started)void this.#takeBack(x);
  this.#clearTurn();
  for(const w of this.#abortWaiters.splice(0))w();
  this.#emit({type:'prompt_result',id:turn.id,status:'error',error:{message:why}});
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
 // A steer is written to Claude at once (#deliver, priority 'next'): Claude folds it into the running turn at its next
 // tool round, or runs it as the next turn when this one ends without another; the runner's turn lasts until then. Until
 // Claude takes it, it can be taken back (removeQueued). Steers are written in the order they were sent. Held until the
 // turn's result (#sendHeld) where Claude reports no command_lifecycle (nothing would tell when it read one, or whether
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
  if(this.#turn!==turn||turn.aborting){this.#giveBack(reminder);return this.#steer(input);}
  try{this.#deliver(turn,input,msg,{steer:true,reminder});}catch(e){this.#giveBack(reminder);throw e;}
  return {id:input?.id};
 }
 // The todo reminder a steer carried (#userMessage), back for the next message when the steer never reached the model and
 // no newer one is waiting.
 #giveBack(reminder){if(reminder&&!this.#todoReminder)this.#todoReminder=this.#s.claudeTodoReminder=reminder;}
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
  if(!turn){if(this.#ask)this.#closeAsk(true);this.#closeQuestions();return Promise.resolve();}
  // A question still open would hold the turn: Claude hears it was dismissed, and its card goes.
  this.#closeQuestions();
  if(!turn.aborting){
   turn.aborting=true;
   this.#watch(turn);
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
 #stopTakeBack(d){void this.#takeBack(d).then(taken=>{if(taken&&this.#live(d)){this.#forget(d);this.#giveBack(d.reminder);this.#stopped(d.turn);}});}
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
 // Withdraws every open question card; Claude, while the process that asked still runs, hears each was dismissed.
 #closeQuestions(){for(const id of [...this.#questions.keys()])this.#closeQuestion(id);}
 #closeQuestion(id,reply=true){
  const q=this.#questions.get(id);if(!q)return;
  this.#questions.delete(id);
  this.#emit({type:'extension_ui_request',id:randomUUID(),method:'cancel',targetId:id});
  if(reply)this.#hostReply(q,{behavior:'deny',message:ASK_DECLINED});
 }
 // A success control_response to one of Claude's control requests, only to the process that sent it.
 #hostReply(q,response){
  if(!q.proc||q.proc!==this.#proc)return;
  try{this.#write({type:'control_response',response:{subtype:'success',request_id:q.requestId,response}});}catch{}
 }
 // Claude asking its host. can_use_tool for AskUserQuestion becomes the user's question card (autoApprove never answers
 // it). Any other tool is refused as Claude refuses it with no host: the call lands in the result's permission_denials,
 // and #settle offers Allow once / Always allow / Deny (or autoApprove allows it) as before. Other requests (hooks,
 // elicitations, dialogs) have no handler here.
 #hostRequest(j){
  const r=j.request||{},requestId=str(j.request_id);
  if(r.subtype==='can_use_tool'&&requestId){
   const q={requestId,input:r.input,proc:this.#proc};
   if(r.tool_name!=='AskUserQuestion'){this.#hostReply(q,{behavior:'deny',message:'Permission to use '+(str(r.tool_name)||'this tool')+' has not been granted.'});return;}
   const questions=claudeAskQuestions(r.input);
   if(!questions.length){this.#hostReply(q,{behavior:'deny',message:'AskUserQuestion needs at least one question.'});return;}
   const id=randomUUID();
   this.#questions.set(id,q);
   this.#emit({type:'extension_ui_request',id,method:'ask',questions});
   return;
  }
  try{this.#write({type:'control_response',response:{subtype:'error',request_id:j.request_id,error:'Not supported by OMP Control Room.'}});}catch{}
 }
 // The companion's own stop (pause, archive, hide, workspace removal, engine or launch change): a running turn ends as
 // aborted (#exit), never as a failure of Claude Code.
 kill(){
  this.stopping=true;
  if(this.#turn)this.#turn.aborting=true;
  this.#closeQuestions();
  const p=this.#proc;
  if(!p){this.#subsStop();if(this.alive){this.alive=false;this.#clearTurn();this.#ask=null;try{this.#onExit(new Error('Claude Code stopped.'),true);}catch{}}return Promise.resolve();}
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
  this.#subsStop();this.#subs.clear();this.#subByAgent.clear();this.#projDir=undefined;
  this.#emit({type:'claude_init',sessionId:null,cleared:true});
  await this.#restart();
  return {cancelled:false};
 }
 // A card's answer (the extension_ui_request ask): one of Claude's questions (#hostRequest), its answers sent back as
 // AskUserQuestion's input; or the permission card: Allow once, Always allow in this session, or Deny.
 answer(id,reply){
  const question=this.#questions.get(id);
  if(question){
   this.#questions.delete(id);
   const answers=reply?.cancelled?{}:claudeAskAnswers(question.input,reply?.answers);
   this.#hostReply(question,Object.keys(answers).length?{behavior:'allow',updatedInput:{...question.input,answers}}:{behavior:'deny',message:ASK_DECLINED});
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
  if(j.type==='control_request'){this.#hostRequest(j);return;}
  // Claude withdrawing a request it sent (a stop, a timeout): its question card goes too.
  if(j.type==='control_cancel_request'){const id=[...this.#questions].find(([,q])=>q.requestId===j.request_id)?.[0];if(id)this.#closeQuestion(id,false);return;}
  if(j.type==='command_lifecycle'){this.#lifecycle=true;this.#lifecycleFrame(j);return;}
  if(j.type==='stream_event'||j.type==='assistant'||j.type==='user'||j.type==='system')this.#busy();
  if(j.type==='system'){
   if(j.subtype==='init'){
    if(j.session_id&&j.session_id!==this.sessionId)this.#projDir=undefined;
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
   else if(/^task_(started|progress|updated|notification)$/.test(str(j.subtype)))this.#task(j);
   return;
  }
  if(j.type==='rate_limit_event'){this.#rate=j.rate_limit_info||{};this.#emit({type:'claude_rate',info:this.#rate});return;}
  // A subagent's own messages (Agent/Task): kept apart from the main chat (#subMessage).
  if(j.parent_tool_use_id){if(['stream_event','assistant','user'].includes(j.type))this.#subMessage(j);return;}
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
     if(name==='Task'||name==='Agent')this.#subStart(b.id,{agent:str(b.input?.subagent_type),description:str(b.input?.description),prompt:str(b.input?.prompt),background:b.input?.run_in_background===true});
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
    if(name==='Task'||name==='Agent')this.#subResult(b,j.tool_use_result);
    this.#emit({type:'tool_execution_end',toolCallId:b.tool_use_id,toolName:call?.shown||'tool',isError:b.is_error===true,result:{content:claudeResultContent(b.content,j.tool_use_result),details:b.is_error?undefined:claudeEditDetails(name,input,j.tool_use_result)}});
   }
   return;
  }
  if(j.type==='result')this.#result(j);
 }
 // What became of a message written for the turn (#deliver), by its uuid.
 #lifecycleFrame(j){
  const turn=this.#turn,d=turn?.open.find(x=>x.uuid===j.command_uuid);
  if(!d)return;
  if(j.state==='queued'){d.queued=true;return;}
  if(j.state==='started'||j.state==='completed'){
   // A steer folded into the running turn, or starting a turn of its own: shown in the chat where Claude read it.
   if(!d.started){d.started=true;d.awaited=false;if(d.steer&&!d.shown){d.shown=true;this.#emitUser(d.input);}}
   this.#watch(turn);return;
  }
  if(!['refused','discarded','cancelled'].includes(j.state))return;
  // Being taken back (#takeBack: its answer decides), or swept by a Stop: no failure of delivery.
  if(d.cancelling||d.withdrawn)return;
  if(turn.aborting){if(!d.started){this.#forget(d);this.#giveBack(d.reminder);this.#stopped(turn);}return;}
  this.#undelivered(d,'Claude Code did not take this message (it reported it '+j.state+'), so it was not delivered. Send it again.');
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
  for(const r of this.#subs.values())if(r.model&&UNIT_PRICE.has(r.model)&&(!priced.has(r.model)||SUB_RUNNING.test(r.status)||r.endedAt>=Date.now()-60000))this.#emit({type:'subagent_lifecycle',payload:this.#subView(r)});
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
  for(const d of answered)this.#forget(d);
  turn.lastResult=j;
  // Steers Claude has not read (the turn ended without another tool round) run as the next turn: this one goes on.
  this.#next(turn);
 }
 // After a message left the turn (its result, a take-back, a failed delivery): the turn goes on while messages are open,
 // sends a held steer, or ends with its last result. A stopped turn ends once nothing it waits for is left (#stopped).
 #next(turn){
  if(this.#turn!==turn||turn.sending)return;
  if(turn.aborting){this.#stopped(turn);return;}
  if(turn.open.length){this.#watch(turn);return;}
  if(turn.held.length){void this.#sendHeld(turn,turn.held.shift());return;}
  this.#settle(turn,turn.lastResult||{});
 }
 // Writes a held steer (steer: no lifecycle frames) once the turn before it ended. Its user message is built only now: it
 // takes the pending todo reminder (#userMessage), which a cancelled steer must leave for the next message.
 async #sendHeld(turn,input){
  turn.sending=true;
  let msg;try{msg=await this.#userMessage(input);}catch{}finally{turn.sending=false;}
  if(this.#turn!==turn)return;
  if(msg&&!turn.aborting){
   try{this.#deliver(turn,input,msg,{steer:true,shown:true});this.#emitUser(input);return;}catch{}
  }
  // Not sent (stopped meanwhile, or Claude's input closed): the turn ends with the result it already has.
  this.#next(turn);
 }
 #settle(turn,j){
  this.#clearTurn();
  for(const w of this.#abortWaiters.splice(0))w();
  if(turn.aborting){
   this.#subsStop(true);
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
  // A question the user dismissed (#hostRequest) is refused too, but is no permission to grant.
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
  return {isSettled:!busy&&!this.#ask&&!this.#questions.size,isStreaming:busy,isCompacting:false,model:{id:this.model,provider:'anthropic'},todoPhases:this.#todos||[],
   contextUsage:{tokens,contextWindow:win,percent:win&&tokens?Math.min(100,tokens/win*100):undefined},
   permissionMode:this.permissionMode,claudeSessionId:this.sessionId,rateLimit:this.#rate};
 }
 async subagents(){return {subagents:[...this.#subs.values()].map(r=>this.#subView(r))};}
 // Stop: Claude's stop_task stops one subagent and the turn goes on; when Claude refuses it (an older CLI), the turn that
 // runs the subagent is stopped instead. {cancelled, scope: 'subagent' | 'turn'}.
 async cancelSubagent(id){
  const r=this.#subs.get(id);
  if(!r||!SUB_RUNNING.test(r.status))return {cancelled:false};
  if(r.agentId&&this.#proc){const x=await this.#control({subtype:'stop_task',task_id:r.agentId});if(!x.error){this.#subEnd(r,'stopped');return {cancelled:true,scope:'subagent'};}}
  if(this.#turn){await this.abort({wait:false});this.#subEnd(r,'stopped');return {cancelled:true,scope:'turn'};}
  return {cancelled:false};
 }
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
 // Cancel or edit a steer (session-command.mjs): one still held (steer) is dropped; one written to Claude is taken back
 // from its queue (#takeBack) until Claude takes it into a turn, after which it cannot be. text is the steer's message as
 // sent, its PDFs' "Attached PDF:" lines included (omp.mjs removeQueued).
 async removeQueued(text,queue){
  const turn=this.#turn;
  if(queue!=='steering'||!turn)return {removed:false};
  const same=x=>String(x?.message??'')===String(text??'');
  const i=turn.held.findIndex(same);
  if(i>=0){turn.held.splice(i,1);return {removed:true};}
  const d=turn.open.find(x=>x.steer&&!x.started&&!x.withdrawn&&same(x.input));
  if(!d)return {removed:false};
  d.withdrawn=true;
  const taken=await this.#takeBack(d);
  if(!taken){d.withdrawn=false;if(this.#live(d))this.#watch(turn);return {removed:false};}
  if(this.#live(d)){this.#forget(d);this.#giveBack(d.reminder);this.#next(turn);}
  return {removed:true};
 }
 async abortBash(){}
 async loginProviders(){return {providers:[]};}
 async predictWord(){return {};}
 async predictFeedback(){}
 // A subagent's transcript (routes/history.mjs /api/transcript): its file, or what this runner holds of it while it runs
 // (whichever has more). False for a file no subagent of this session has.
 async subagentTranscript(file,stash){
  const r=[...this.#subs.values()].find(x=>x.sessionFile&&samePath(x.sessionFile,file));
  if(!r)return false;
  let disk=null;try{disk=await claudeSubagentMessages(file,r.id,600,stash);}catch{}
  const mem=r.records.length?claudeMessages(r.records,600,{sidechain:true,stash}):[];
  const messages=disk&&disk.messages.length>=mem.length?disk.messages:mem;
  const cost=this.#subCost(r);
  return {messages,title:r.description||disk?.title||'',agent:r.agent||disk?.agent||'',model:r.model||disk?.model||'',effort:this.#effort(),active:SUB_RUNNING.test(r.status),status:r.status,
   result:SUB_RUNNING.test(r.status)?'':r.summary,...(cost!==undefined?{cost}:{}),updatedAt:disk?.updatedAt||new Date(r.endedAt||Date.now()).toISOString()};
 }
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

// Claude Code's tool calls, questions, edits and todos in the shapes the dashboard's cards read.
import { str } from '../core/util.mjs';


// Claude's tool names as the dashboard's tool cards know them (toolLine/keyArg in local-dist/activity/format.js).
export const CLAUDE_TOOLS={Read:'read',Edit:'edit',MultiEdit:'edit',NotebookEdit:'edit',Write:'write',Bash:'bash',BashOutput:'bash',KillShell:'bash',KillBash:'bash',Grep:'grep',Glob:'glob',LS:'find',WebFetch:'web_fetch',WebSearch:'web_search',Task:'task',Agent:'task',TodoWrite:'todo',AskUserQuestion:'ask'};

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
export const ASK_DECLINED='The user dismissed the questions without answering them.';

// The subagents of a Claude Code session (its Agent/Task tool): what each does, costs and wrote, and its transcript.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { samePath, str } from '../core/util.mjs';
import { claudeMessages, claudeSubagentMessages, claudeSubagentFile } from './claude-history.mjs';
import { CLAUDE_TOOLS, claudeToolName, toolIntent, claudeResultContent } from './claude-tools.mjs';
import { UNIT_PRICE, weighted, usageOf } from './claude-costs.mjs';

export const SUB_MAX=50,SUB_RECORDS=3000;
export const SUB_RUNNING=/run|start/;
// A task event's final status as the panel's: completed, failed or stopped.
const subFinal=v=>/kill|stop|cancel|abort|interrupt/i.test(v)?'stopped':/fail|error/i.test(v)?'failed':'completed';

export class ClaudeSubagents {
 #session;
 // Subagents (the Agent/Task tool), by the id of the tool call that started each: what subagents() lists and the Activity
 // panel shows. callByAgent: Claude's own agent id (task_id) to that tool call id.
 byCall = new Map();
 callByAgent = new Map();
 projDir;
 constructor(session) { this.#session = session; }

 // This session's transcript file (<project>/<session id>.jsonl), once Claude has written it.
 async mainFile(){
  const id=this.#session.sessionId;if(!id)return undefined;
  if(this.projDir){const f=path.join(this.projDir,id+'.jsonl');try{await fs.access(f);return f;}catch{}}
  let f;try{f=await this.#session.history.claudeFileFor?.(id);}catch{}
  if(f&&this.#session.sessionId===id){this.projDir=path.dirname(f);return f;}
  // Not found yet (a fresh session's file appears with its first message): Claude's folder for this cwd.
  const root=this.#session.history.claudeProjectsDir?.();
  if(root&&this.#session.cwd){this.projDir=path.join(root,String(this.#session.cwd).replace(/[^a-zA-Z0-9]/g,'-'));return path.join(this.projDir,id+'.jsonl');}
  return undefined;
 }
 // ---- subagents ----
 record(id){
  let r=this.byCall.get(id);
  if(r)return r;
  r={id,agentId:'',agent:'task',description:'',prompt:'',status:'started',startedAt:Date.now(),endedAt:0,model:'',usage:{input:0,output:0,cacheRead:0,cacheWrite5m:0,cacheWrite1h:0},
   msgIds:new Set(),toolIds:new Set(),totalTokens:0,toolCount:0,currentTool:'',lastIntent:'',durationMs:0,summary:'',background:false,sessionFile:'',records:[],thinking:'',thinkId:''};
  this.byCall.set(id,r);
  // Bounded like subagentList (runner.mjs keeps the last 50): finished ones go first.
  while(this.byCall.size>SUB_MAX){const old=[...this.byCall.values()].find(x=>!SUB_RUNNING.test(x.status))||this.byCall.values().next().value;this.byCall.delete(old.id);if(old.agentId)this.callByAgent.delete(old.agentId);}
  return r;
 }
 #cost(r){const p=UNIT_PRICE.get(r.model);return p?p*weighted(r.usage):undefined;}
 // A subagent as subagentView (session-views.mjs) keeps it: flat progress values only. Claude subagents cannot be
 // steered or messaged (steerable:false hides Steer and the message box on the web and in the iOS app).
 view(r){
  const u=r.usage,tokens=Math.max(r.totalTokens,u.input+u.output+u.cacheRead+u.cacheWrite5m+u.cacheWrite1h),cost=this.#cost(r);
  const running=SUB_RUNNING.test(r.status);
  return {id:r.id,agent:r.agent||'task',description:r.description,status:r.status,sessionFile:r.sessionFile,parentToolCallId:r.id,steerable:false,lastUpdate:r.updatedAt||r.startedAt,
   progress:{id:r.id,status:r.status,agentId:r.agentId,model:r.model,effort:this.#session.effort(),tokens,inputTokens:u.input+u.cacheRead+u.cacheWrite5m+u.cacheWrite1h,outputTokens:u.output,
    toolCount:r.toolCount,...(running&&r.currentTool?{currentTool:r.currentTool}:{}),...(running&&r.lastIntent?{lastIntent:r.lastIntent}:{}),
    durationMs:r.durationMs||((r.endedAt||Date.now())-r.startedAt),startedAt:new Date(r.startedAt).toISOString(),...(cost!==undefined?{cost,costEstimated:true}:{}),
    ...(r.summary?{summary:r.summary}:{}),...(r.background?{background:true}:{})}};
 }
 #emit(r){r.updatedAt=Date.now();this.#session.emit({type:'subagent_lifecycle',payload:this.view(r)});}
 // Its transcript path (subagents/agent-<agent id>.jsonl beside the session's), once both ids are known.
 async #findFile(r){
  if(r.sessionFile||!r.agentId)return;
  const main=await this.mainFile();
  if(!main||r.sessionFile)return;
  r.sessionFile=claudeSubagentFile(main,r.agentId);
  this.#emit(r);
 }
 start(id,{agent,description,prompt,background}={}){
  const known=this.byCall.has(id),r=this.record(id);
  if(agent)r.agent=agent;if(description)r.description=description.slice(0,300);if(prompt)r.prompt=prompt.slice(0,4000);if(background)r.background=true;
  if(!known){r.status='started';this.#emit(r);r.status='running';}
  else if(r.status==='started')r.status='running';
  this.#emit(r);
  return r;
 }
 #end(r,status,summary){
  if(!r)return;
  if(SUB_RUNNING.test(r.status)){r.status=status;r.endedAt=r.endedAt||Date.now();}
  if(summary&&!r.summary)r.summary=summary.slice(0,4000);
  r.currentTool='';
  if(r.thinking)this.#session.emit({type:'subagent_event',payload:{id:r.id,event:{type:'message_end',message:{role:'assistant',content:[{type:'thinking',thinking:r.thinking.slice(-40000)}],timestamp:Date.now()}}}});
  this.#emit(r);
 }
 // Every subagent still at work stops with the process or turn that ran it (#exit, kill, /clear, restart). only: the ones
 // that ran in the foreground of a stopped turn (background ones go on in the same process).
 stopAll(foregroundOnly=false){for(const r of this.byCall.values())if(SUB_RUNNING.test(r.status)&&!(foregroundOnly&&r.background))this.#end(r,'stopped');}
 #keep(r,j){r.records.push({type:j.type,message:j.message,uuid:str(j.uuid),timestamp:str(j.timestamp)||new Date().toISOString(),...(j.tool_use_result?{toolUseResult:j.tool_use_result}:{})});if(r.records.length>SUB_RECORDS)r.records.splice(0,r.records.length-SUB_RECORDS);}
 // A message of a subagent (parent_tool_use_id: the tool call that started it). It never reaches the main chat: its
 // thinking goes to the Activity panel's live reasoning (subagent_event), its tool calls to the card's progress, and all of
 // it to the transcript Watch → opens while the subagent runs.
 message(j){
  const r=this.record(j.parent_tool_use_id),fresh=r.status==='started';
  if(str(j.agent_id)&&!r.agentId){r.agentId=j.agent_id;this.callByAgent.set(r.agentId,r.id);void this.#findFile(r).catch(()=>{});}
  if(!r.description&&str(j.task_description))r.description=j.task_description.slice(0,300);
  if((!r.agent||r.agent==='task')&&str(j.subagent_type))r.agent=j.subagent_type;
  if(fresh){this.#emit(r);r.status='running';}
  const think=text=>{r.thinking=text.slice(-40000);this.#session.emit({type:'subagent_event',payload:{id:r.id,event:{type:'message_update',message:{role:'assistant',content:[{type:'thinking',thinking:r.thinking}],timestamp:Date.now()}}}});};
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
   this.#keep(r,j);
   const blocks=Array.isArray(m.content)?m.content:[];
   const th=blocks.filter(b=>b?.type==='thinking'&&b.thinking).map(b=>b.thinking).join('\n\n');
   if(th){if(mid&&r.thinkId===mid&&r.thinking&&!r.liveThinking)think(r.thinking+'\n\n'+th);else think(th);r.thinkId=mid;r.liveThinking='';}
   for(const b of blocks)if(b?.type==='tool_use'){const name=str(b.name);if(str(b.id))r.toolIds.add(b.id);r.toolCount=Math.max(r.toolCount,r.toolIds.size);r.currentTool=claudeToolName(name,b.input);const intent=toolIntent(name,b.input)||str(b.input?.file_path)||str(b.input?.pattern)||str(b.input?.command).split('\n')[0];if(intent)r.lastIntent=intent.slice(0,300);}
  }
  else if(j.type==='user'){this.#keep(r,j);if(Array.isArray(j.message?.content)&&j.message.content.some(b=>b?.type==='tool_result'))r.currentTool='';}
  this.#emit(r);
 }
 // Claude's task events (system task_started, task_progress, task_updated, task_notification) for its subagents; other
 // tasks (background shells, workflows) are not subagents.
 task(j){
  const tid=str(j.task_id),known=this.callByAgent.get(tid),id=str(j.tool_use_id)||known;
  if(!id)return;
  if(j.subtype==='task_started'){
   if(str(j.task_type)&&!/agent/i.test(j.task_type))return;
   const r=this.start(id,{agent:str(j.subagent_type),description:str(j.description),prompt:str(j.prompt),background:j.is_backgrounded===true});
   if(tid&&!r.agentId){r.agentId=tid;this.callByAgent.set(tid,id);void this.#findFile(r).catch(()=>{});}
   return;
  }
  const r=this.byCall.get(id);if(!r)return;
  if(tid&&!r.agentId){r.agentId=tid;this.callByAgent.set(tid,id);void this.#findFile(r).catch(()=>{});}
  const u=j.usage||{};
  if(Number(u.total_tokens))r.totalTokens=Number(u.total_tokens);
  if(Number(u.tool_uses))r.toolCount=Math.max(r.toolCount,Number(u.tool_uses));
  if(Number(u.duration_ms))r.durationMs=Number(u.duration_ms);
  if(j.subtype==='task_progress'){if(str(j.last_tool_name))r.currentTool=CLAUDE_TOOLS[j.last_tool_name]||j.last_tool_name;if(str(j.description))r.lastIntent=j.description.slice(0,300);this.#emit(r);return;}
  if(j.subtype==='task_updated'){const st=str(j.patch?.status);if(Number(j.patch?.end_time))r.endedAt=Number(j.patch.end_time);if(st&&!/run|pend/i.test(st))this.#end(r,subFinal(st));else this.#emit(r);return;}
  if(j.subtype==='task_notification'){this.#end(r,subFinal(str(j.status)),str(j.summary));}
 }
 // The Agent/Task tool's own result: the subagent's answer (a background one only reports that it started).
 result(b,res){
  const r=this.byCall.get(b.tool_use_id);if(!r)return;
  const o=res&&typeof res==='object'?res:{};
  if(str(o.agentId)&&!r.agentId){r.agentId=o.agentId;this.callByAgent.set(r.agentId,r.id);void this.#findFile(r).catch(()=>{});}
  if(str(o.resolvedModel))r.model=r.model||o.resolvedModel;
  if(/async|launch/i.test(str(o.status))){r.background=true;this.#emit(r);return;}
  if(Number(o.totalTokens))r.totalTokens=Number(o.totalTokens);
  if(Number(o.totalToolUseCount))r.toolCount=Math.max(r.toolCount,Number(o.totalToolUseCount));
  if(Number(o.totalDurationMs))r.durationMs=Number(o.totalDurationMs);
  // The final message's usage (its reply is the tool's result, not a message of its own in the stream).
  const u=usageOf(o.usage);if(u&&r.status!=='stopped')for(const k of Object.keys(r.usage))r.usage[k]+=u[k];
  const text=(Array.isArray(o.content)?o.content:claudeResultContent(b.content)).filter(x=>x?.type==='text').map(x=>str(x.text)).join('\n').replace(/<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>\s*/g,'').trim();
  if(text&&!b.is_error)this.#keep(r,{type:'assistant',message:{role:'assistant',model:r.model,content:[{type:'text',text}]},uuid:'result-'+r.id});
  this.#end(r,b.is_error?(/interrupt|stopp|cancel/i.test(text)?'stopped':'failed'):subFinal(str(o.status)||'completed'),text);
 }
 async list(){return {subagents:[...this.byCall.values()].map(r=>this.view(r))};}
 // Stop: Claude's stop_task stops one subagent and the turn goes on; when Claude refuses it (an older CLI), the turn that
 // runs the subagent is stopped instead. {cancelled, scope: 'subagent' | 'turn'}.
 async cancel(id){
  const r=this.byCall.get(id);
  if(!r||!SUB_RUNNING.test(r.status))return {cancelled:false};
  if(r.agentId&&this.#session.proc){const x=await this.#session.control({subtype:'stop_task',task_id:r.agentId});if(!x.error){this.#end(r,'stopped');return {cancelled:true,scope:'subagent'};}}
  if(this.#session.turn){await this.#session.abort({wait:false});this.#end(r,'stopped');return {cancelled:true,scope:'turn'};}
  return {cancelled:false};
 }
 // A subagent's transcript (routes/history.mjs /api/transcript): its file, or what this runner holds of it while it runs
 // (whichever has more). False for a file no subagent of this session has.
 async transcript(file,stash){
  const r=[...this.byCall.values()].find(x=>x.sessionFile&&samePath(x.sessionFile,file));
  if(!r)return false;
  let disk=null;try{disk=await claudeSubagentMessages(file,r.id,600,stash);}catch{}
  const mem=r.records.length?claudeMessages(r.records,600,{sidechain:true,stash}):[];
  const messages=disk&&disk.messages.length>=mem.length?disk.messages:mem;
  const cost=this.#cost(r);
  return {messages,title:r.description||disk?.title||'',agent:r.agent||disk?.agent||'',model:r.model||disk?.model||'',effort:this.#session.effort(),active:SUB_RUNNING.test(r.status),status:r.status,
   result:SUB_RUNNING.test(r.status)?'':r.summary,...(cost!==undefined?{cost}:{}),updatedAt:disk?.updatedAt||new Date(r.endedAt||Date.now()).toISOString()};
 }
}

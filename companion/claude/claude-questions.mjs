// Claude Code's control requests to the panel: its questions to the user, waiting on their cards, and the answers back.
import { randomUUID } from 'node:crypto';
import { str } from '../core/util.mjs';
import { claudeAskQuestions, ASK_DECLINED } from './claude-tools.mjs';

export class ClaudeQuestions {
 #session;
 // Claude's questions to the user (AskUserQuestion through can_use_tool, request) waiting on their card: card id to
 // {requestId, input, proc}. Apart from #ask (the permission card after a turn): a question comes while a turn runs.
 open = new Map();
 constructor(session) { this.#session = session; }

 // Withdraws every open question card; Claude, while the process that asked still runs, hears each was dismissed.
 closeAll(){for(const id of [...this.open.keys()])this.close(id);}
 close(id,reply=true){
  const q=this.open.get(id);if(!q)return;
  this.open.delete(id);
  this.#session.emit({type:'extension_ui_request',id:randomUUID(),method:'cancel',targetId:id});
  if(reply)this.reply(q,{behavior:'deny',message:ASK_DECLINED});
 }
 // A success control_response to one of Claude's control requests, only to the process that sent it.
 reply(q,response){
  if(!q.proc||q.proc!==this.#session.proc)return;
  try{this.#session.write({type:'control_response',response:{subtype:'success',request_id:q.requestId,response}});}catch{}
 }
 // Claude asking its host. can_use_tool for AskUserQuestion becomes the user's question card (autoApprove never answers
 // it). Any other tool is refused as Claude refuses it with no host: the call lands in the result's permission_denials,
 // and #settle offers Allow once / Always allow / Deny (or autoApprove allows it) as before. Other requests (hooks,
 // elicitations, dialogs) have no handler here.
 request(j){
  const r=j.request||{},requestId=str(j.request_id);
  if(r.subtype==='can_use_tool'&&requestId){
   const q={requestId,input:r.input,proc:this.#session.proc};
   if(r.tool_name!=='AskUserQuestion'){this.reply(q,{behavior:'deny',message:'Permission to use '+(str(r.tool_name)||'this tool')+' has not been granted.'});return;}
   const questions=claudeAskQuestions(r.input);
   if(!questions.length){this.reply(q,{behavior:'deny',message:'AskUserQuestion needs at least one question.'});return;}
   const id=randomUUID();
   this.open.set(id,q);
   this.#session.emit({type:'extension_ui_request',id,method:'ask',questions});
   return;
  }
  try{this.#session.write({type:'control_response',response:{subtype:'error',request_id:j.request_id,error:'Not supported by OMP Control Room.'}});}catch{}
 }
}

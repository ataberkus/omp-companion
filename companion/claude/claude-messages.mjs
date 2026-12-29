// Messages on their way to Claude Code: written, picked up by a turn, taken back, or handed back to the panel when Claude never read them.
import { randomUUID } from 'node:crypto';
import { splitPdfRefs } from '../media/pdfs.mjs';

// Delivery of a message written to Claude (deliver). Each one carries its own uuid, and Claude reports what becomes of
// it in command_lifecycle frames: 'queued' when read, 'started' when a turn takes it (a steer folded into the running
// turn too), then a terminal state ('refused', 'discarded' or 'cancelled' before it started mean it will not run). Claude
// can also take a message into its queue and start no turn for it (a message written as the turn before it ends): the
// session would show the turn running forever with nothing arriving. So a message not started after START_WAIT_MS of
// silence from Claude, while nothing else written for the turn runs, is taken back from Claude's queue
// (cancel_async_message) and written again, RESENDS times at most; one Claude cannot give back, or that still starts
// nothing, is reported as not delivered once START_LIMIT_MS have passed since it was first written.
const START_WAIT_MS=30000,START_LIMIT_MS=120000,RESENDS=1;
const NOT_STARTED='Claude Code did not start a turn for this message, so it was not delivered. Send it again.';

export class ClaudeMessages {
 #session;
 constructor(session) { this.#session = session; }

 // Writes a user message under a fresh uuid, open on the turn until a result answers it. steer: sent while the turn runs
 // (priority 'next': Claude folds it into the running turn at its next tool round); shown: already in the chat where
 // Claude read it; reminder: the todo reminder it carries (giveBack); replace: the message this one resends (#unstarted);
 // first: when the message was first written, kept across its resends.
 deliver(turn,input,msg,{steer=false,shown=false,reminder,replace,attempt=0,first=Date.now()}={}){
  const uuid=randomUUID();
  this.#session.write({...msg,uuid,...(steer?{priority:'next'}:{})});
  const d={turn,input,msg,uuid,steer,shown,reminder,attempt,first,started:false,queued:false,cancelling:false,withdrawn:false,awaited:false,timer:null};
  const i=replace?turn.open.indexOf(replace):-1;
  if(i>=0)turn.open[i]=d;else turn.open.push(d);
  this.watch(turn);
  return d;
 }
 live(d){return this.#session.turn===d.turn&&d.turn.open.includes(d);}
 forget(d){clearTimeout(d.timer);d.timer=null;const i=d.turn.open.indexOf(d);if(i>=0)d.turn.open.splice(i,1);}
 // The start watch (START_WAIT_MS above) runs on the messages Claude has not started, and only while nothing written for
 // the turn runs: a steer waits in Claude's queue for as long as the turn's tools take, which is no failure to start.
 watch(turn){
  if(this.#session.turn!==turn)return;
  const idle=!turn.aborting&&!turn.sending&&!turn.open.some(d=>d.started);
  for(const d of turn.open){
   if(!idle||d.started||d.cancelling||d.withdrawn){clearTimeout(d.timer);d.timer=null;continue;}
   if(!d.timer)d.timer=setTimeout(()=>{d.timer=null;void this.#unstarted(d);},START_WAIT_MS);
  }
 }
 // Claude is at work on a turn. With lifecycle frames that turn may be another one (a background task's notice) with the
 // messages still queued behind it: Claude is busy, not stuck, so their wait starts over. Without them, it is the turn of
 // the message written last (steers are held there, so no other one waits).
 busy(){
  const turn=this.#session.turn;if(!turn)return;
  for(const d of turn.open){if(!this.#session.lifecycle)d.started=true;clearTimeout(d.timer);d.timer=null;}
  this.watch(turn);
 }
 // Takes a message back from Claude's queue (cancel_async_message): true when it was there and now will not run. One
 // request per message at a time, which the start watch, Cancel or Edit (removeQueued) and Stop share.
 takeBack(d){
  if(!d.takeBack){
   d.cancelling=true;clearTimeout(d.timer);d.timer=null;
   d.takeBack=this.#session.control({subtype:'cancel_async_message',message_uuid:d.uuid}).then(r=>{d.cancelling=false;d.takeBack=null;return r.response?.cancelled===true;});
  }
  return d.takeBack;
 }
 // No turn started for the message: taken back from Claude's queue and written again, or reported as not delivered.
 async #unstarted(d){
  const turn=d.turn;
  if(!this.live(d)||turn.aborting||d.withdrawn)return;
  const taken=await this.takeBack(d);
  if(!this.live(d)||turn.aborting||d.withdrawn)return;
  if(taken){
   // Out of Claude's queue: it cannot run twice.
   if(d.attempt>=RESENDS)return this.undelivered(d,NOT_STARTED);
   try{this.deliver(turn,d.input,d.msg,{steer:d.steer,shown:d.shown,reminder:d.reminder,replace:d,attempt:d.attempt+1,first:d.first});}
   catch(e){this.undelivered(d,'Claude Code could not take this message: '+e.message+' It was not delivered. Send it again.');}
   return;
  }
  // Not in the queue: taken for a turn still being set up (MCP servers connecting), never read, or a Claude Code that
  // does not know the request. Waited for up to START_LIMIT_MS.
  if(Date.now()-d.first<START_LIMIT_MS){this.watch(turn);return;}
  this.undelivered(d,NOT_STARTED);
 }
 // The message will not run: it is marked not delivered (claude_undelivered, runner.mjs). Claude may still hold it, so
 // the next turn starts a fresh process (--resume) where it cannot run unasked. The turn's own prompt ends the turn in an
 // error that says so, taking back the steers queued behind it; a steer leaves the turn to go on, or to end as its last
 // result ended it.
 undelivered(d,why){
  const turn=d.turn;
  if(!this.live(d)||turn.aborting)return;
  this.forget(d);
  this.#session.needsRestart=true;
  const own=splitPdfRefs(String(d.input?.message??'')).text;
  this.#session.emit({type:'claude_undelivered',text:own,hasImage:Array.isArray(d.input?.images)&&d.input.images.length>0});
  if(d.steer){this.#session.next(turn);return;}
  for(const x of turn.open)if(!x.started)void this.takeBack(x);
  this.#session.clearTurn();
  for(const w of this.#session.abortWaiters.splice(0))w();
  this.#session.emit({type:'prompt_result',id:turn.id,status:'error',error:{message:why}});
 }
 // The todo reminder a steer carried (#userMessage), back for the next message when the steer never reached the model and
 // no newer one is waiting.
 giveBack(reminder){if(reminder&&!this.#session.todoReminder)this.#session.todoReminder=this.#session.s.claudeTodoReminder=reminder;}
 // Writes a held steer (steer: no lifecycle frames) once the turn before it ended. Its user message is built only now: it
 // takes the pending todo reminder (#userMessage), which a cancelled steer must leave for the next message.
 async sendHeld(turn,input){
  turn.sending=true;
  let msg;try{msg=await this.#session.userMessage(input);}catch{}finally{turn.sending=false;}
  if(this.#session.turn!==turn)return;
  if(msg&&!turn.aborting){
   try{this.deliver(turn,input,msg,{steer:true,shown:true});this.#session.emitUser(input);return;}catch{}
  }
  // Not sent (stopped meanwhile, or Claude's input closed): the turn ends with the result it already has.
  this.#session.next(turn);
 }
 // Cancel or edit a steer (session-command.mjs): one still held (steer) is dropped; one written to Claude is taken back
 // from its queue (takeBack) until Claude takes it into a turn, after which it cannot be. text is the steer's message as
 // sent, its PDFs' "Attached PDF:" lines included (omp.mjs removeQueued).
 async removeQueued(text,queue){
  const turn=this.#session.turn;
  if(queue!=='steering'||!turn)return {removed:false};
  const same=x=>String(x?.message??'')===String(text??'');
  const i=turn.held.findIndex(same);
  if(i>=0){turn.held.splice(i,1);return {removed:true};}
  const d=turn.open.find(x=>x.steer&&!x.started&&!x.withdrawn&&same(x.input));
  if(!d)return {removed:false};
  d.withdrawn=true;
  const taken=await this.takeBack(d);
  if(!taken){d.withdrawn=false;if(this.live(d))this.watch(turn);return {removed:false};}
  if(this.live(d)){this.forget(d);this.giveBack(d.reminder);this.#session.next(turn);}
  return {removed:true};
 }
}

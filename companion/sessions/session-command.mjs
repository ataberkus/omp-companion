// Session commands from the dashboard (POST /api/sessions/:id/command): prompts, queues, models, preferences,
// accounts, worktree actions and the rest, plus queued-message dispatch.
import { consumeNotification } from '../notifications/notification-actions.mjs';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { unhostedMessage } from '../omp/hosts/command-hosts.mjs';
import { now, error, text, samePath } from '../core/util.mjs';
import { engineFailure } from '../http/http-errors.mjs';
import { textTokens, imagesTokens, chatImages, promptImages } from '../media/images.mjs';
import { chatPdfs, storePdfs, splitPdfRefs, withPdfRefs, pdfTokens, attachedText } from '../media/pdfs.mjs';
import { finishWork, askAnswers, btwView, modelUsageText, todoPhases, EDITOR_MAX } from './session-views.mjs';
import { THINKING, toolSummary, shellRecord, readSessionHead, treeView, userPrompt } from './transcript.mjs';
import { worktreeChanges, gitLog, gitCommit } from '../workspaces/git.mjs';
import { launchOptions, agySessionArgs } from './launch.mjs';
import { engineFor, engineById } from '../engines/index.mjs';
export function createSessionCommand(ctx){
 const {start,append,notice,store,refresh,dataDir,activity,persist,scheduleSave,runners,accountsChanged,autoApprove,cancelResume,dropSteers,reload,showPath,advisorStatus,titleSession,retriesStopped}=ctx;
 // A stop can arrive while the turn snapshot still holds the session lock.
 // A live handover drains commands first. An ordinary pause kills the runner.
 const preparing=new WeakMap();
 const stopping=()=>ctx.closing||(ctx.pausing&&!ctx.handingOver);
 async function prepareTurn(s,stop){
  preparing.set(s,stop);
  try{
   await ctx.beginTurn(s);
   if(!stopping()&&preparing.has(s))return true;
   await ctx.finishTurn(s);
   return false;
  }finally{preparing.delete(s);}
 }
 // Stop, Remove and Mark done while a slash command waits for an answer: its dialogs are cancelled first, since the
 // command holds the session's lock until they are gone. A running turn's own questions are left to Stop.
 function releaseDialogs(s,type){
  if(preparing.get(s)===type)preparing.delete(s);
  const runner=runners.get(s.id);if(!s._slashing||!runner?.alive||!(type==='abort'||(['hide','complete'].includes(type)&&s.status!=='running')))return;
  for(const q of s.uiRequests||[])runner.answer(q.id,{cancelled:true});
  delete s.uiRequests;
 }
 // Defined by modules created after this one: called through ctx once they exist.
 const sent=(...args)=>ctx.sent(...args);
 const discardDraft=(...args)=>ctx.discardDraft(...args);
 const worktreeStatus=(...args)=>ctx.worktreeStatus(...args);
 const finishWorktree=(...args)=>ctx.finishWorktree(...args);
 const sessionFileParam=(...args)=>ctx.sessionFileParam(...args);
 const setAdvisorModel=(...args)=>ctx.setAdvisorModel(...args);
 const queuedImageFile=id=>path.join(dataDir,'queued-images',id+'.json');
 // Session toggles the dashboard can change; values are validated in command().
 const PREF_VALUES={fast:[true,false],autoCompaction:[true,false],autoRetry:[true,false],steeringMode:['one-at-a-time','all'],followUpMode:['one-at-a-time','all'],interruptMode:['immediate','wait'],slowMode:[true,false],cacheWarming:['off','streaming','idle']};
 // Runs a local slash command and returns its output instead of adding it to the chat. OMP emits a command's
 // command_output events before the prompt resolves, so they all land while the capture is open.
 async function slashOutput(s,runner,message){const out=s._capture=[];try{await runner.prompt({message});}finally{if(s._capture===out)delete s._capture;}return out.join('\n').trim();}
 // OMP rotates between a provider's OAuth accounts unless the session is pinned (/session pin applies to the current
 // model's provider and survives restarts of that session). Pins the account the user chose, once per runner and choice.
 async function applyAccount(s,runner){
  const provider=s.provider,label=store.accountChoices[provider],key=provider+'\n'+label;
  if(!provider||!label||runner.account===key)return;
  runner.account=key;
  const out=await slashOutput(s,runner,`/session pin ${label}`).catch(e=>e.message);
  if(out.startsWith('Pinned '))return;
  if(/streaming/i.test(out)){delete runner.account;return;}
  notice(s,'warning',`Could not switch ${provider} to ${label}: ${out||'OMP did not answer.'}`);
 }
 // A session's engine, switched only while nothing runs: the runner stops, and the next send starts the other engine. The
 // panel keeps the transcript; the new engine starts a conversation of its own. The folder, isolation and branch stay as
 // they are (s.cwd, s.isolated, s.isolation, s.copyOf, s.branch): either engine starts in s.cwd, the worktree or folder
 // copy included, and neither engine makes a branch or worktree of its own there (claude-git-guard.mjs, omp-git-guard.mjs).
async function switchEngine(s,engine){
 const next=engineById(engine);
 if(engineFor(s)===next)return s;
 if(['running','queued'].includes(s.status)||s._task||s._bash||s.queuedMessages?.length)throw error('Stop the session and clear its queue before switching engines.',409);
 const runner=runners.get(s.id);
 if(runner?.alive){await runner.kill();for(let i=0;i<50&&runners.has(s.id);i++)await new Promise(r=>setTimeout(r,100));}
 delete s.claudeModel;delete s.claudePermission;delete s._claudeMode;
 delete s.agyModel;delete s.agyPermission;delete s._agyMode;
 delete s.codexModel;delete s.codexPermission;delete s._codexMode;delete s.codexRate;
 await next.activate(ctx,s);
 delete s.contextTokens;delete s.contextPercent;delete s.contextWindow;
 const label=next.name;
 append(s,'system',`Engine: ${label}. Earlier turns stay in this panel; the next message starts a new conversation there.`);
 await persist(s);return s;
}
 const providerUsage=s=>engineFor(s).usage(ctx,s);
 const command=(...args)=>dispatch(...args).catch(e=>{throw engineFailure(e);});
 async function dispatch(s,body,checkedImages,queuedId){
  const allowed=['prompt','steer','follow_up','edit_follow_up','cancel_follow_up','cancel_steer','edit_steer','send_follow_up','answer','auto_approve','abort','stop_commands','live_audio','complete','compact','hide','set_model','advisor','plan_mode','plan_review','plan_approve','rename','pref','abort_retry','bash','abort_bash','stats','export','branch_messages','branch','edit_last','regenerate','handoff','login_providers','login','login_cancel','tree','navigate_tree','set_label','copy_text','new_session','switch_session','interrupt','cycle_model','cycle_thinking','todos','last_reply','launch','predict_word','predict_word_feedback','discard','btw','btw_cancel','btw_history','subagent_cancel','subagent_steer','subagent_message','changes_worktree','git_log','git_commit','worktree_status','worktree_finish','copy_cancel','editor_text_applied','permission_mode','engine'];if(!allowed.includes(body.type))throw error('Unsupported session command.');
  // A session deleted with its worktree or folder copy (workspaces.mjs deleteWorktree) is never used again, also while
  // Windows still holds its folder; nor is a deleted conversation (deleteConversation), also while it is being deleted.
  if(s.worktreeRemoved||s.deleted)throw error('Session not found.',404);
  if(s._deleting)throw error('This session is being deleted.',409);
  // A folder copy still being made (workspaces.mjs startCopy): a message waits for it and is sent once it is ready; what
  // would start the agent in the half-copied folder is refused. Cancel stops the copy and removes the session.
  if(body.type==='copy_cancel')return ctx.cancelCopy(s);
  if(s.copying){
   if(['prompt','follow_up','steer','interrupt'].includes(body.type)){
    const images=checkedImages??chatImages(body),msg={...body,type:'prompt'};
    if(ctx.afterCopy(s,()=>command(s,msg,images,queuedId))){delete s.draft;append(s,'system','Your message is sent as soon as the folder copy is ready.');scheduleSave(s);return s;}
   }
   else if(!['worktree_status','worktree_finish','auto_approve','rename','hide','discard','engine','predict_word','predict_word_feedback','editor_text_applied'].includes(body.type))throw error('Wait for the folder copy to finish.',409);
  }
  if(s.setup&&!['ready','skipped'].includes(s.setup.status)){
   if(['prompt','steer','follow_up','interrupt'].includes(body.type)){
    const images=checkedImages??chatImages(body),pdfs=chatPdfs(body);
    if(!images.length&&!pdfs.length)text(body.message,'Prompt',200000);
    return ctx.holdForSetup(s,body);
   }
   if(!['worktree_status','auto_approve','rename','discard','engine'].includes(body.type)&&!(body.type==='worktree_finish'&&body.action==='delete'))throw error('Finish worktree setup first.',409);
  }
  // Draft sessions (created by Enhance on New session) become normal on their first send. Cleared before any await,
  // so a discard can never act on a session whose first message is being dispatched; restored if nothing was sent.
  if(s.draft&&['prompt','steer','follow_up','interrupt','bash','send_follow_up'].includes(body.type)){
   delete s.draft;
   try{return await command(s,body,checkedImages,queuedId);}finally{if(!sent(s)){s.draft=true;scheduleSave(s);}}
  }
  if(body.type==='discard')return discardDraft(s);
  if(body.type==='engine')return switchEngine(s,body.engine);
  const adapter=engineFor(s),features=adapter.capabilities;
  // Engine-specific commands take precedence over the shared queue and session controls.
  const result=adapter.command(ctx,s,body);
  if(result){const handled=await result;if(handled!==undefined)return handled;}
  // A dashboard put an extension's composer pre-fill (set_editor_text) into the session's draft, which syncs it to every
  // device: forgotten here, so no other device or later page load adds it a second time.
  if(body.type==='editor_text_applied'){if(s._editorText&&s._editorText.id===body.id){delete s._editorText;scheduleSave(s);}return {};}
  // Composer ghost text (OMP's spelling.autocomplete engine). Never starts OMP; any failure means no suggestion.
  if(body.type==='predict_word'||body.type==='predict_word_feedback'){
   const runner=runners.get(s.id),draft=body.text,cursor=body.cursor;
   if(typeof draft!=='string'||draft.length>200000||!Number.isInteger(cursor)||cursor<0||cursor>draft.length)throw error('Invalid draft.');
   // An empty draft (a focused, untouched composer) has nothing to complete: no engine work, and OMP is never started for it.
   if(!draft.trim())return {suffix:null};
   if(!runner?.alive)return {suffix:null};
   if(body.type==='predict_word_feedback'){if(typeof body.suggestion!=='string'||!body.suggestion||body.suggestion.length>200)throw error('Invalid suggestion.');void runner.predictFeedback(draft,cursor,body.suggestion,body.accepted===true).catch(()=>{});return {};}
   // The first request can wait minutes while OMP's prediction daemon loads its engine.
   try{const r=await runner.predictWord(draft,cursor);return {suffix:typeof r?.suffix==='string'&&r.suffix?r.suffix:null};}catch{return {suffix:null};}
  }
  // /btw typed in the composer goes to OMP's side-question channel instead of the transcript, running or not.
  if(['prompt','steer','follow_up','interrupt'].includes(body.type)&&typeof body.message==='string'&&/^\/btw(\s|$)/.test(body.message.trimStart())){
   if(checkedImages?.length||body.images?.length)throw error('Side questions cannot carry images.');
   if(body.pdfs?.length||splitPdfRefs(body.message).pdfs.length)throw error('Side questions cannot carry PDFs.');
   return command(s,{type:'btw',question:body.message.trimStart().slice(4)});
  }
  if(body.type==='btw'){
   const question=text(body.question,'Side question',20000),recordId=body.recordId===undefined?undefined:text(body.recordId,'Topic',200);
   const runner=await start(s);let r;
   try{r=await runner.btw(question,recordId);}catch(e){throw error(e.message,/still running/.test(e.message)?409:400);}
   // The btw_record frame normally lands first; keep it, since answer deltas may already have been added to it.
   if(r?.record?.id&&!s._btw?.some(x=>x.id===r.record.id))s._btw=[btwView(r.record),...(s._btw||[])].slice(0,20);
   return {record:s._btw?.find(x=>x.id===r?.record?.id)};
  }
  if(body.type==='btw_cancel'){const runner=runners.get(s.id);if(!runner?.alive)return {cancelled:false};const recordId=body.recordId===undefined?undefined:text(body.recordId,'Topic',200);const r=await runner.btwCancel(recordId);return {cancelled:r?.cancelled===true};}
  if(body.type==='btw_history'){const runner=await start(s);const r=await runner.btwHistory();s._btw=(Array.isArray(r?.records)?r.records:[]).filter(x=>x?.id).slice(0,20).map(btwView);return {records:s._btw};}
  // Stop or steer one running subagent of this session (ids from subagents()).
  if(body.type==='subagent_cancel'||body.type==='subagent_steer'){
   const id=text(body.id,'Subagent ID',200),runner=runners.get(s.id);
   if(!s.subagentList?.some(a=>a.id===id))throw error('This subagent is not part of this session.',404);
   if(!runner?.alive)throw error(adapter.name+' is no longer running.',409);
   // Claude Code: scope 'turn' when it could not stop the subagent alone and its whole turn was stopped (claude-runner.mjs).
   if(body.type==='subagent_cancel'){const r=await runner.cancelSubagent(id);await refresh(s,runner);return {cancelled:r?.cancelled===true,...(r?.scope?{scope:r.scope}:{})};}
   const message=text(body.message,'Message',20000);
   try{await runner.steerSubagent(id,message);}catch(e){throw error(e.message,409);}
   return {steered:true};
  }
  // Message any subagent of this session by its transcript, finished ones included (omp.mjs messageSubagent).
  if(body.type==='subagent_message'){
   const file=text(body.file,'Subagent transcript',4000),message=text(body.message,'Message',20000),runner=runners.get(s.id);
   if(!runner?.alive)throw error('Continue the parent session first: its OMP is not running.',409);
   try{await runner.messageSubagent(file,message);}catch(e){throw error(e.message,409);}
   return {sent:true};
  }
  if(body.type==='changes_worktree')return worktreeChanges(s,body.base==='head'?'head':'start');
  if(body.type==='git_log')return gitLog(s);
  if(body.type==='git_commit')return gitCommit(s,body.sha);
  if(body.type==='worktree_status')return worktreeStatus(s);
  if(body.type==='worktree_finish')return finishWorktree(s,body.action,{commit:body.commit===true,paths:body.paths,overwrite:body.overwrite});
  const prompting=['prompt','steer','follow_up','interrupt'].includes(body.type);
  const images=prompting?(checkedImages??chatImages(body)):[];
  // PDFs uploaded with this request; ones already stored ride in the message as its "Attached PDF:" lines (a queued
  // message, a retry, Regenerate) and are folded in below, once the message is known to go out.
  const pdfs=prompting?chatPdfs(body):[];
  if(prompting&&s._task)throw error(`Wait for OMP to finish first (${s._task.replace(/…$/,'').toLowerCase()}).`);
  if(body.type==='answer'){
   const runner=runners.get(s.id),id=text(body.id,'Question ID',200),q=s.uiRequests?.find(q=>q.id===id);
   if(!runner?.alive||!q)throw error('This question is no longer pending.');
   // A panel takes terminal input (one key or bracketed paste per string) and its size in cells (custom-ui.mjs clamps it),
   // and stays until its component is done; Close aborts it.
   if(q.method==='custom'){
    if(body.cancelled===true){await runner.answer(id,{cancelled:true});s.uiRequests=s.uiRequests.filter(x=>x.id!==id);return s;}
    if(body.resize!==undefined){const columns=body.resize?.columns,rows=body.resize?.rows;if(!Number.isFinite(columns)||!Number.isFinite(rows))throw error('Panel size must be numeric columns and rows.');await runner.answer(id,{resize:{columns,rows}});return s;}
    const keys=[].concat(body.input??[]);
    if(!keys.length||keys.length>500||keys.some(k=>typeof k!=='string'||!k)||keys.join('').length>20000)throw error('Panel input must be keys under 20,000 characters.');
    await runner.answer(id,{input:keys});return s;
   }
   const reply={};
   if(body.cancelled===true)reply.cancelled=true;
   else if(q.method==='ask')reply.answers=askAnswers(q,body.answers);
   else if(q.method==='confirm'){if(typeof body.confirmed!=='boolean')throw error('Choose Yes, No, or Cancel.');reply.confirmed=body.confirmed;}
   else{const max=q.method==='editor'?EDITOR_MAX:20000;if(typeof body.value!=='string'||body.value.length>max)throw error(`Answer must be text under ${max.toLocaleString('en-US')} characters.`);if(q.method==='select'&&!q.options.includes(body.value))throw error('Choose one of the listed options.');if(q.method==='select'&&q.disabled?.includes(q.options.indexOf(body.value)))throw error('That option is not available; choose another.');reply.value=body.value;}
   consumeNotification(q,body);
   await runner.answer(id,reply);s.uiRequests=s.uiRequests.filter(x=>x.id!==id);return s;
  }
  // Approves OMP's tool-approval prompts as they arrive (approvalPrompt); turning it on also approves the ones already waiting.
  if(body.type==='auto_approve'){
   if(typeof body.enabled!=='boolean')throw error('Auto-approve must be true or false.');
   if(body.enabled){s.autoApprove=true;const runner=runners.get(s.id);if(runner?.alive)for(const q of (s.uiRequests||[]).filter(q=>q._approval))await autoApprove(s,runner,q.id,q._approval);}
   else{delete s.autoApprove;cancelResume(s,'auto-approve turned off');}
   await persist(s);return s;
  }
  if(body.type==='send_follow_up'){
   const queue=s.queuedMessages||[];const i=queue.findIndex(q=>q.id===body.id);
   if(i<0)throw error('Queued message was already sent or removed.');
   const item=queue[i];const images=item.hasImage?chatImages({images:JSON.parse(await fs.readFile(queuedImageFile(item.id),'utf8'))}):[];
   const live=['running','queued'].includes(s.status);
   const result=await command(s,{type:live?'steer':'prompt',message:withPdfRefs(item.text,item.pdfs),preview:item.imagePreview},images,item.id);
   if(result.status==='error')return result;
   s.queuedMessages=(s.queuedMessages||[]).filter(q=>q.id!==item.id);await persist(s);
   if(item.hasImage)await fs.rm(queuedImageFile(item.id),{force:true}).catch(()=>{});
   return s;
  }
  if(body.type==='edit_follow_up'||body.type==='cancel_follow_up'){
   const queue=s.queuedMessages||[];const i=queue.findIndex(q=>q.id===body.id);
   if(i<0)throw error('Queued message was already sent or removed.');
   if(body.type==='edit_follow_up'){const value=body.message;queue[i].text=(queue[i].hasImage||queue[i].pdfs?.length)&&typeof value==='string'&&!value.trim()?'':text(value,'Message',200000);}
   else{const [item]=queue.splice(i,1);await persist(s);if(item.hasImage)await fs.rm(queuedImageFile(item.id),{force:true}).catch(()=>{});return s;}
   await persist(s);return s;
  }
  if(body.type==='cancel_steer'||body.type==='edit_steer'){
   const m=s.messages.find(m=>m.id===body.id);
   if(!m){if(body.type==='cancel_steer')return s;throw error('This steer is no longer available.');}
   if(m.steer==='dropped')throw error('This steer was not delivered.');
   if(body.type==='edit_steer'&&m.hasImage)throw error('Steers with images can only be cancelled.');
   if(body.type==='edit_steer'&&m.pdfs?.length)throw error('Steers with PDFs can only be cancelled.');
  const runner=runners.get(s.id),agent=adapter.name;
   // OMP queued the text as sent: the user's own (none for an attachment-only steer) with its PDFs' lines.
   const own=(m.hasImage&&m.text==='Image attached')||(m.pdfs?.length&&m.text==='PDF attached')?'':m.text;
   // A runner that cannot take a steer back (no removeQueued) already handed it to its engine.
   const takesBack=typeof runner?.removeQueued==='function';
   const r=m.steer==='pending'&&runner?.alive&&takesBack?await runner.removeQueued(withPdfRefs(own,m.pdfs),'steering'):null;
   if(!r?.removed){
    if(m.steer==='pending'&&!runner?.alive)throw error(agent+' is no longer running.');
    // Delivery can win the cancel request before its transcript echo arrives.
    if(m.steer==='pending')m.steer='received';
    if(body.type==='cancel_steer')notice(s,'info',takesBack?agent+' has already started delivering this steer; it can no longer be cancelled.':agent+' cannot take back a steer it was sent; it can no longer be cancelled.');
    await persist(s);if(body.type==='edit_steer')throw error(takesBack?agent+' already read this steer.':agent+' cannot take back a steer it was sent; it can no longer be edited.');
    return s;
   }
   // RPC events can reorder the transcript while removal is awaiting its reply.
   const i=s.messages.indexOf(m);if(i>=0)s.messages.splice(i,1);await persist(s);
   return body.type==='edit_steer'?command(s,{type:'steer',message:body.message}):s;
  }
  if(body.type==='set_model'){
   const {selector,thinking}=modelChoice(body);
   // The live model's own levels (OMP would otherwise clamp silently); another model is checked by OMP when it applies.
   const live=runners.get(s.id)?.alive&&s._thinkingLevels?.length&&(!selector||selector===`${s.provider}/${s.model}`);
   if(live&&thinking&&thinking!=='auto'&&!s._thinkingLevels.includes(thinking))throw error(`${s.model} has no ${thinking} reasoning level; it offers ${s._thinkingLevels.join(', ')}.`,409);
   if(selector)s.modelSelector=selector;if(thinking)s.thinkingChoice=thinking;
   const runner=runners.get(s.id);
   // A model on the other side of the Antigravity CLI boundary needs the other launch (its own prompt and tool set): OMP
   // fixes those when it starts, so an idle OMP is stopped and the next prompt starts it that way.
   const agy=agySessionArgs(selector||s.modelSelector,s.launch).length>0;
   if(runner?.alive&&s._agy!==undefined&&s._agy!==agy&&!['running','queued'].includes(s.status)&&!s._task&&!s._bash){await runner.kill();s._agy=agy;}
   if(runner?.alive&&!runner.stopping){const i=selector.indexOf('/');if(selector)await runner.setModel(selector.slice(0,i),selector.slice(i+1));if(thinking)await runner.setThinking(thinking);await refresh(s,runner);}
   else{if(selector){const i=selector.indexOf('/');s.provider=selector.slice(0,i);s.model=selector.slice(i+1);}if(thinking)s.thinking=thinking;}
   await persist(s);return s;
  }
  const busy=()=>{if(['running','queued'].includes(s.status)||s._task||s._bash)throw error('Wait for OMP to finish first.');};
  if(['plan_mode','plan_review','plan_approve'].includes(body.type)){
   let call;
   if(body.type==='plan_mode'){
    if(typeof body.enabled!=='boolean')throw error('Plan mode enabled must be true or false.');
    if(body.workflow!==undefined&&!['parallel','iterative'].includes(body.workflow))throw error('Choose parallel or iterative planning.');
    call=runner=>runner.setPlanMode(body.enabled,body.workflow);
   }else if(body.type==='plan_approve'){
    const proposalId=text(body.proposalId,'Proposal ID',200);
    if(!['preserve','fresh','compact','refine','save'].includes(body.action))throw error('Choose an approval action or request refinement.');
    if(body.feedback!==undefined&&(typeof body.feedback!=='string'||body.feedback.length>20000))throw error('Feedback must be text under 20,000 characters.');
    if(body.action==='refine'&&!body.feedback?.trim())throw error('Refinement requires feedback describing what should change.');
    if(body.action!=='refine'&&body.feedback?.trim())throw error('Feedback is only supported for refinement.');
    if(body.executionModel!==undefined&&(typeof body.executionModel!=='string'||!/^[\w.~@+-]+\/[\w.~@:+\/-]+$/.test(body.executionModel)))throw error('Invalid execution model.');
    if(body.action==='refine'&&body.executionModel!==undefined)throw error('Refinement keeps the planning model; do not select an execution model.');
    if(body.action==='save'&&body.executionModel!==undefined)throw error('Save and quit does not run the plan; do not select an execution model.');
    if(body.savePath!==undefined&&(body.action!=='save'||typeof body.savePath!=='string'||body.savePath.length>1000))throw error('A save path is only for Save and quit, as text under 1,000 characters.');
    if(s._planReview?.id!==proposalId)throw error('This plan is no longer pending. Reopen the current plan before approving.',409);
    const request={proposalId,action:body.action,...(body.feedback?.trim()?{feedback:body.feedback.trim()}:{}),...(body.executionModel?{executionModel:body.executionModel}:{}),...(body.savePath?.trim()?{savePath:body.savePath.trim()}:{})};
    call=runner=>{
     if(s._planReview?.id!==proposalId)throw error('This plan is no longer pending.',409);
     consumeNotification(s._planReview,body);
     return runner.approvePlan(request);
    };
   }else call=runner=>runner.reviewPlan();
   busy();const runner=await start(s);
   if(!s._planSupported)throw error('This OMP build does not expose plan mode over RPC. Set OMP_BIN to an updated build or the patched checkout’s packages/coding-agent/src/cli.ts.',409);
   try{const result=await call(runner);
    if(body.type==='plan_review')s._planReview=result?.proposal;
    if(body.type==='plan_approve'){if(s._planReview?.id===body.proposalId)delete s._planReview;if(body.action!=='refine'&&body.action!=='save'||body.feedback?.trim())s.status='running';}
    // Save and quit (OMP's TUI): the plan was saved and OMP started a fresh session, as the ⋯ menu's new session does.
    if(body.type==='plan_approve'&&body.action==='save'){
     if(result?.sessionChanged){s.messages=[];delete s.promptTrimmed;s.todos=[];s.subagentList=[];delete s.contextTokens;delete s.contextPercent;await reload(s,runner);}
     append(s,'system',result?.note||'Saved the plan.');s.status='paused';await persist(s);return s;
    }
    await refresh(s,runner);await persist(s);return body.type==='plan_review'?{proposal:s._planReview}:s;
   }catch(e){throw error(e.message,e.code==='stale_proposal'?409:400);}
  }
  // renamed: the user named it here, so a title the session file holds (OMP's, or one set in a terminal) does not replace it.
  if(body.type==='rename'){const name=text(body.name,'Session name',120);const runner=runners.get(s.id);if(runner?.alive)await runner.setSessionName(name);s.title=name;s.renamed=true;delete s.autoTitle;await persist(s);return s;}
  if(body.type==='pref'){
   if(!Object.hasOwn(PREF_VALUES,body.key)||!PREF_VALUES[body.key].includes(body.value))throw error('Invalid session setting.');
   const runner=await start(s);try{await runner.setPref(body.key,body.value);}catch(e){throw error(e.message);}
   // Slow mode belongs to the live model (Anthropic's is OMP's global config), so it is not replayed on restarts.
   if(body.key!=='slowMode')(s.prefs??={})[body.key]=body.value;await refresh(s,runner);await persist(s);return s;
  }
  // Stop (■) ends the turn and pauses the session. Stop retrying ends OMP's retry saga, a retried request in flight
  // included: the turn failed, so the session stays in error with the error OMP was retrying, for Retry last message.
  // Without a retry in progress it is a Stop.
  if(body.type==='abort'||body.type==='abort_retry'){
   const retry=body.type==='abort_retry'?s._retry:undefined;
   // Set first, so the frames the abort flushes read as the user's Stop (runner.mjs: no retry error, no error report).
   if(!retry){delete s._retry;s.status='paused';}
   const runner=runners.get(s.id);if(runner?.alive)await runner.abort();
   // Ends the saga unless the abort's own frames (auto_retry_end, the aborted message) already did.
   if(retry)retriesStopped(s,retry.attempt,'Retry cancelled');
   else{s.status='paused';s.error=undefined;delete s._connectionAttempt;}
   if(!retry)ctx.push?.notify({sessionId:s.id,kind:'stopped',workStartedAt:s.workStartedAt});
   finishWork(s);dropSteers(s);cancelResume(s,'session stopped');
   delete s._promptId;delete s._promptMsg;delete s._interrupt;delete s._retry;delete s._compacting;delete s.uiRequests;delete s._planReview;delete s._rateLimit;delete s._connectionLost;
   await persist(s);return s;
  }
  if(body.type==='abort_bash'){const runner=runners.get(s.id);if(runner?.alive)await runner.abortBash();return s;}
  if(body.type==='stop_commands'){const runner=runners.get(s.id);if(runner?.alive)await runner.stopCommands(typeof body.run==='string'?body.run:undefined);return s;}
  // A /live call whose microphone and speaker are the phone app's (live-host.mjs PhoneAudio). 'start' brings the phone's
  // WebRTC offer and answers { active, call, sdp }; 'beat' and 'end' follow while the call runs.
  if(body.type==='live_audio'){
   const level=v=>Number.isFinite(v)?Math.min(1,Math.max(0,v)):0;
   if(body.op==='beat'||body.op==='end'){
    const runner=runners.get(s.id);if(!runner?.alive)return {active:false};
    return runner.liveAudio({op:body.op,call:String(body.call),input:level(body.input),output:level(body.output),error:typeof body.error==='string'&&body.error?body.error.slice(0,300):undefined,playback:typeof body.playback==='string'&&body.playback?body.playback.slice(0,500):undefined});
   }
   if(body.op!=='start')throw error('Unsupported live audio request.');
   if(typeof body.sdp!=='string'||!body.sdp.startsWith('v=0')||body.sdp.length>50000)throw error('The phone sent no valid audio offer.');
   if(s.sessionFile&&ctx.ompLive?.terminalHolds(s.sessionFile))throw error('This session is open in OMP in a terminal. Take it over to write here.',409);
   const label=typeof body.label==='string'&&body.label.trim()?body.label.trim().slice(0,60):'Phone';
   const runner=await start(s);if(s._unhosted?.includes('live'))throw error(unhostedMessage('live'),409);
   noteActive(s,'prompt');
   try{await runner.liveAudio({op:'offer',sdp:body.sdp,label});}catch(e){throw error(e.message,409);}
   await command(s,{type:'prompt',message:'/live phone',control:true});
   return (await runners.get(s.id)?.liveAudio({op:'answer'}))??{active:false};
  }
  if(body.type==='tree'){const runner=await start(s);return treeView(await runner.tree());}
  // Moves this session to another point of its tree, in the same session file. Outside the session lock like a compaction,
  // so Stop reaches a branch summary while the model writes it.
  if(body.type==='navigate_tree'){
   busy();const entryId=text(body.entryId,'Entry',200),summarize=body.summarize===true,instructions=typeof body.instructions==='string'?body.instructions.trim().slice(0,5000):'';
   const runner=await start(s);s._moving=true;s._task=summarize?'Summarizing the branch you leave…':'Moving in the session tree…';
   runner.navigate(entryId,{summarize,instructions:instructions||undefined}).then(async r=>{
    if(r?.cancelled||r?.aborted){append(s,'system',r.aborted?'Branch summary stopped; the conversation stays where it was.':'The conversation was not moved.');return;}
    await showPath(s,runner);append(s,'system','Moved to another point of the session tree. The branch you left stays in the tree.');
    // Its message goes to the composer of every client, behind whatever is typed there.
    if(typeof r?.editorText==='string'&&r.editorText.trim())s._editorText={id:randomUUID(),text:r.editorText.slice(0,200000)};
    if(r?.images)notice(s,'warning','The message you went back to had images; attach them again before sending it.');
   }).catch(e=>append(s,'system',`Could not move in the session tree: ${e.message}`)).finally(()=>{delete s._task;delete s._moving;void persist(s);});
   await persist(s);return s;
  }
  if(body.type==='set_label'){
   const entryId=text(body.entryId,'Entry',200),label=body.label===undefined||body.label===''?'':text(body.label,'Label',80);
   const runner=await start(s);try{await runner.setLabel(entryId,label);}catch(e){throw error(e.message,409);}return treeView(await runner.tree());
  }
  if(body.type==='copy_text'){const runner=await start(s);try{return await runner.copyText(typeof body.what==='string'?body.what.trim().toLowerCase():'');}catch(e){throw error(e.message,409);}}
  if(body.type==='last_reply'){const runner=await start(s);const r=await runner.lastAssistantText();return {text:typeof r?.text==='string'?r.text:''};}
  if(body.type==='cycle_model'||body.type==='cycle_thinking'){
   const runner=await start(s);const r=body.type==='cycle_model'?await runner.cycleModel():await runner.cycleThinking();
   if(!r)throw error(body.type==='cycle_model'?'OMP has only one model to cycle through. Configure model roles or scoped models.':'This model has no thinking levels to cycle through.');
   // Remember the choice so a restarted runner keeps it.
   if(r.model?.provider&&r.model?.id){s.modelSelector=`${r.model.provider}/${r.model.id}`;if(r.thinkingLevel)s.thinkingChoice=r.thinkingLevel;}
   if(typeof r.level==='string')s.thinkingChoice=r.level;
   await refresh(s,runner);await persist(s);return s;
  }
  // Claude Code, Antigravity CLI or Codex CLI with no process running: kept on the session, where the next runner picks the list and
  // its reminder up.
  if(body.type==='todos'&&features.idleTodos&&!runners.get(s.id)?.alive){
   s.todos=todoPhases(body.phases);adapter.todos(s,s.todos);await persist(s);return s;
  }
  if(body.type==='todos'){const phases=todoPhases(body.phases);const runner=await start(s);const r=await runner.setTodos(phases);s.todos=Array.isArray(r?.todoPhases)?r.todoPhases:phases;await persist(s);return s;}
  if(body.type==='launch'){
   busy();const launch=await launchOptions(body.launch,{engine:s.engine});
   if(JSON.stringify(launch??null)!==JSON.stringify(s.launch??null)){
    if(launch)s.launch=launch;else delete s.launch;
    // Launch flags are read at startup, so a live runner restarts (idle only) to apply them.
    if(runners.get(s.id)?.alive){const prev=s.status,prevError=s.error;runners.get(s.id).kill();for(let i=0;i<50&&runners.has(s.id);i++)await new Promise(r=>setTimeout(r,100));await start(s);s.status=prev;s.error=prev==='error'?prevError:undefined;}
   const engineName=adapter.name;
    append(s,'system',launch?`Launch options updated. ${engineName} restarted with them.`:`Launch options cleared. ${engineName} restarted with its defaults.`);
   }
   await persist(s);return s;
  }
  if(body.type==='compact'){
   busy();const runner=await start(s);const instructions=typeof body.instructions==='string'?body.instructions.trim().slice(0,5000):'';s._task='Compacting context…';s._compacting=true;
   runner.compact(instructions||undefined).then(async r=>{await refresh(s,runner);append(s,'system',`Context compacted${typeof r?.tokensBefore==='number'?` (was ${r.tokensBefore.toLocaleString('en-US')} tokens)`:''}.`);},e=>append(s,'system',`Compaction failed: ${e.message}`))
    .finally(()=>{delete s._task;s._compacting=false;void persist(s);});
   await persist(s);return s;
  }
  if(body.type==='new_session'||body.type==='switch_session'){
   busy();let file;
   if(body.type==='switch_session'){file=sessionFileParam(body.file);const other=store.sessions.find(x=>x.id!==s.id&&!x.hidden&&x.sessionFile&&samePath(x.sessionFile,file));if(other)throw error(`That session is already open in the panel as “${other.title}”.`,409);}
   const runner=await start(s);
   const r=body.type==='new_session'?await runner.newSession():await runner.switchSession(file);
   if(r?.cancelled)throw error('An extension cancelled the session change.');
   s.messages=[];delete s.promptTrimmed;s.todos=[];s.subagentList=[];delete s.contextTokens;delete s.contextPercent;await reload(s,runner);
   if(body.type==='switch_session'){const head=await readSessionHead(file).catch(()=>null);if(head?.title){s.title=head.title.slice(0,120);delete s.renamed;}}
   append(s,'system',body.type==='new_session'?'Started a fresh OMP session. The previous conversation stays in its own session file.':'Switched to another saved OMP session.');
   s.status='paused';await persist(s);return s;
  }
  // Runs outside the session lock (timeout 0) so Stop, answers and other commands still get through while it works.
  if(body.type==='bash'){
   const cmd=text(body.command,'Command',20000);if(s._bash)throw error('A shell command is already running.');
   const runner=await start(s);const msg=append(s,'tool','bash','tool-bash-'+randomUUID());msg.tool=shellRecord(cmd);msg.startedAt=now();msg.text=toolSummary(msg.tool);s._bash=msg.id;s._bashCmd=cmd;
   const separateTurn=!['running','queued'].includes(s.status);
   if(separateTurn&&!await prepareTurn(s,'abort_bash')){
    delete s._bash;delete s._bashCmd;msg.tool.status='cancelled';msg.tool.result='Stopped before the command ran.';
    msg.text=toolSummary(msg.tool);await persist(s);return s;
   }
   runner.bash(cmd).then(r=>Object.assign(msg.tool,shellRecord(cmd,r)),e=>{msg.tool.status='error';msg.tool.result=e.message;})
    .finally(()=>{msg.tool.ms=Date.now()-new Date(msg.startedAt).getTime();msg.text=toolSummary(msg.tool);delete s._bash;delete s._bashCmd;if(separateTurn&&!['running','queued'].includes(s.status))void ctx.finishTurn(s);scheduleSave(s);});
   await persist(s);return s;
  }
  if(body.type==='stats'){const runner=await start(s);return {stats:await runner.sessionStats()};}
  if(body.type==='export'){
   const runner=await start(s);const dir=path.join(dataDir,'exports');await fs.mkdir(dir,{recursive:true,mode:0o700});
   const r=await runner.exportHtml(path.join(dir,s.id+'.html'));
   return {name:(s.title.replace(/[^\w.-]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||'omp-session')+'.html',html:await fs.readFile(r?.path||path.join(dir,s.id+'.html'),'utf8')};
  }
  if(body.type==='branch_messages'){busy();const runner=await start(s);const r=await runner.branchMessages();return {messages:(Array.isArray(r?.messages)?r.messages:[]).map(m=>{const own=splitPdfRefs(String(m.text||''));return {entryId:String(m.entryId),text:attachedText(own.text,false,own.pdfs).slice(0,300)};}).reverse()};}
  // OMP's `branch` copies the path up to just before a user message into a new session file, keeping the old file intact
  // (navigate_tree moves inside this one). Edit last / Regenerate rewind with it too.
  if(body.type==='branch'||body.type==='edit_last'||body.type==='regenerate'){
   busy();const runner=await start(s);const entryId=body.type==='branch'?text(body.entryId,'Message',200):undefined;
   const picked=userPrompt(await runner.entries(),entryId);
   if(!picked&&entryId===undefined)throw error('OMP has no message of yours in this conversation yet.');
   const r=await runner.branch(entryId??picked.entryId);if(r?.cancelled)throw error('An extension cancelled the branch.');
   await reload(s,runner);s.status='paused';
   if(body.type==='regenerate'){append(s,'system','Went back to before your last message in a new session and sent it again. The previous reply stays in the old session file.');return command(s,{type:'prompt',message:picked.text},picked.images);}
   append(s,'system',body.type==='branch'?'Branched into a new session from this point. The message you picked is back in the composer.':'Went back to before your last message in a new session. It is back in the composer to edit and resend.');
   await persist(s);return {session:s,text:typeof r?.text==='string'?r.text:picked?.text||'',images:picked?.images||[]};
  }
  if(body.type==='handoff'){
   busy();const runner=await start(s);const instructions=typeof body.instructions==='string'?body.instructions.trim().slice(0,5000):'';s._task='Writing the handoff…';
   runner.handoff(instructions||undefined).then(async()=>{await reload(s,runner);append(s,'system','Handed off: a handoff document now stands in for the earlier conversation.');},e=>append(s,'system',`Handoff failed: ${e.message}`))
    .finally(()=>{delete s._task;void persist(s);});
   await persist(s);return s;
  }
  // The picker's list, with each provider's logged-in state read when it opens.
  if(body.type==='login_providers'){const runner=await start(s);const r=await runner.loginProviders();return {providers:(Array.isArray(r?.providers)?r.providers:[]).map(p=>({id:String(p.id),name:String(p.name||p.id),available:p.available!==false,authenticated:!!p.authenticated}))};}
  // /login's flow (login-host.mjs), started here as the ⋯ menu's "Log in to a provider…" and a failed turn's "Log in to …":
  // it runs until the user finishes in the browser, and every client follows it (_login, _openUrl, its dialogs). Its
  // outcome is a notice and a transcript note (runner.mjs login_end).
  if(body.type==='login'){const id=text(body.provider,'Provider',100);const runner=await start(s);try{await runner.login(id);}catch(e){throw error(e.message,409);}return s;}
  if(body.type==='login_cancel'){const runner=runners.get(s.id);if(runner?.alive)await runner.cancelLogin();delete s._login;delete s._openUrl;return s;}
  if(['hide','complete'].includes(body.type)&&s.queuedMessages?.length)throw error('Send or remove queued messages before closing this session.');
  if(body.type==='hide'){if(s.status==='running')throw error('Stop the session before removing it from the panel.');runners.get(s.id)?.kill();s.hidden=true;await persist(s);return s;}
  if(body.type==='complete'){if(!['review','paused','done','error'].includes(s.status))throw error('Stop or finish the session before marking it complete.');if(s._live)await runners.get(s.id)?.stopCommands('live');s.status='done';cancelResume(s,'session marked complete');activity(s,`Completed ${s.title}`,'done');await persist(s);return s;}
  if(prompting){if(typeof body.message!=='string')throw error('Prompt is required.');body.message=(images.length||pdfs.length)&&!body.message.trim()?'':text(body.message,'Prompt',200000);const full=contextError(s,body.message,images,pdfs);if(full)throw error(full);}
  // The move replaces the transcript: a message sent meanwhile would vanish from it.
  if(prompting&&s._moving)throw error('Wait for the move in the session tree to finish, or stop it, before sending.',409);
  // /queue: OMP's TUI queues the message (or each item of a numbered list) behind the running turn. Here they go to the
  // session's own queue, which every client shows and can edit; the first one starts a turn when nothing runs.
  if(prompting&&body.type!=='interrupt'&&features.queueCommand&&/^\/queue(?=\s|$)/.test(body.message)){
   const own=splitPdfRefs(body.message.replace(/^\/queue\s*/,'')),runner=await start(s);
   let items;try{items=await runner.queueItems(own.text);}catch(e){throw error(e.message,409);}
   if(!items.length&&(images.length||pdfs.length||own.pdfs.length))items=[''];
   if(!items.length)throw error('Usage: /queue <message>');
   for(const [i,message] of items.entries()){
    const r=await command(s,{type:'follow_up',message:i?message:withPdfRefs(message,own.pdfs),...(i?{}:{pdfs:body.pdfs,preview:body.preview})},i?[]:images);
    if(r.status==='error')return r;
   }
   return s;
  }
  if(prompting&&/^\/usage(?:\s+show)?$/.test(body.message)){
   if(images.length)throw error('Remove image attachments before checking /usage.');
   if(pdfs.length)throw error('Remove PDF attachments before checking /usage.');
   // A Claude Code session needs no runner for it: its windows are saved on the session, and OMP's report is read here.
  if(features.dynamicUsage){const runner=await start(s);await refresh(s,runner);}
   const report=modelUsageText(await providerUsage(s));
   const asked=append(s,'user',body.message,queuedId||randomUUID());if(body.control===true)asked.control=true;append(s,'assistant',report);s.updatedAt=now();
   await persist(s);return s;
  }
  const slashCommand=prompting&&/^\/\S/.test(body.message);
  // OMP's own state decides whether it is busy; a drifted status would otherwise send a prompt OMP rejects.
  if(prompting&&!['running','queued'].includes(s.status)&&runners.get(s.id)?.alive){await refresh(s,runners.get(s.id));if(s.status==='running'&&body.type==='prompt'&&!slashCommand)body.type='steer';}
  if(body.type==='interrupt'){if(slashCommand)throw error('Run slash commands with Enter; Stop & send is for messages.');if(!['running','queued'].includes(s.status))body.type='prompt';}
  if(prompting&&images.length&&/^\/skill:/.test(body.message)){await start(s);if(!s._skillImages)throw error('This OMP build drops image attachments on /skill: commands. Set OMP_BIN to an updated build, or send the image in a normal message, then invoke the skill.');}
  if(prompting&&/^\/goal(?:\s|$)/.test(body.message)){
   await start(s);
   if(!s._goalSupported)throw error('This OMP build has no goal mode the companion can host (see the companion log); /goal was not sent to the model.',409);
   if(!s._goalAvailable)throw error('Goal mode is disabled in OMP. Enable goal.enabled in OMP settings; /goal was not sent to the model.',409);
  }
  // OMP built-ins that only its terminal UI runs, and the companion does not host: rejected, never sent as text.
  const slashName=prompting?body.message.match(/^\/([^\s:]+)/)?.[1]:undefined;
  // A call goes on while other sessions are viewed: a second one would listen on the computer's microphone beside it.
  if(slashName==='live'&&!s._live&&/^\/live(?:\s+start)?\s*$/i.test(body.message)){
   const other=store.sessions.find(x=>x!==s&&x._live&&!x._live.remote);
   if(other)throw error(`A live call is running in “${other.title}”. End it there first.`,409);
  }
  if(slashName&&!['goal','plan','plan-review'].includes(slashName)){await start(s);if(s._unhosted?.includes(slashName))throw error(unhostedMessage(slashName),409);}
  // A secret's value is only typed into the masked field /secrets add opens: one written after the name is never stored.
  if(slashName==='secrets'&&/^\/secrets\s+\S+\s+\S+\s+\S/.test(body.message))throw error('Usage: /secrets add <name>. The value is asked for in a masked field; nothing was stored or sent.');
  if((slashName==='move'||slashName==='cd')&&s.isolated)throw error(`This session works in its own ${s.isolation==='copy'?'folder copy':'worktree'}, which it cannot leave. Start a session in the other folder instead.`,409);
  // OMP's `/login <redirect URL>` (its hint): the address or code goes to the running login's masked paste field, never to
  // the transcript, a draft or the model. Without a login waiting for one it is refused before anything is stored.
  const pasted=slashName==='login'?body.message.match(/^\/login\s+(\S*(?::\/\/|[?&#]code=)\S*|\S{48,})\s*$/)?.[1]:undefined;
  if(pasted){
   const runner=runners.get(s.id),field=s._login&&runner?.alive?(s.uiRequests||[]).find(q=>q.method==='input'&&q.secret):undefined;
   if(!field)throw error(s._login?`The ${s._login.name||'login'} is not waiting for an address or code yet. Nothing was sent.`:'That looks like a sign-in code or address, not a provider id. /login alone opens the provider picker; a login asks for codes in a masked field. Nothing was sent.',409);
   runner.answer(field.id,{value:pasted});s.uiRequests=s.uiRequests.filter(q=>q.id!==field.id);
   notice(s,'info',`Sent to the ${s._login.name||'login'} login. It was not stored or added to the chat.`);return s;
  }
  // The message as it goes out: the user's own text, then a line per PDF naming its stored file, which the agent opens
  // with its read tool. The transcript shows the own text and the PDFs as chips (msg.pdfs).
  let shown=prompting?body.message:'',attachedPdfs=[];
  if(prompting){
   const own=splitPdfRefs(body.message),stored=await storePdfs(dataDir,pdfs),byId=new Map();
   for(const p of [...own.pdfs,...stored])if(!byId.has(p.id))byId.set(p.id,p);
   attachedPdfs=[...byId.values()];shown=own.text;body.message=withPdfRefs(shown,attachedPdfs);
  }
  // Never queue a microphone toggle for a future turn. Live controls apply to the current call.
  if(body.type==='follow_up'&&slashName!=='live'&&['running','queued'].includes(s.status)){
   const item={id:randomUUID(),text:shown,hasImage:!!images.length,imagePreview:images.length?body.preview:undefined,...(attachedPdfs.length?{pdfs:attachedPdfs}:{}),at:now()};
   const refs=promptImages(images,ctx.stashImages);if(refs.length)item.images=refs;
   if(images.length){await fs.mkdir(path.dirname(queuedImageFile(item.id)),{recursive:true,mode:0o700});await fs.writeFile(queuedImageFile(item.id),JSON.stringify(images),{mode:0o600});}
   (s.queuedMessages??=[]).push(item);await persist(s);return s;
  }
  if(body.type==='follow_up')body.type='prompt';
  if(body.type==='advisor'){
   if(!['on','off','status','model'].includes(body.action))throw error('Invalid advisor action.');
   const runner=await start(s);
   if(body.action==='model'){
    // A running OMP reads its advisors only at startup, so the session is restarted (while idle) to pick up the new model.
    if(['running','queued'].includes(s.status))throw error('Wait for this turn to finish, then change the advisor model.');
    const where=await setAdvisorModel(text(body.model,'Advisor model',300));
    const prev=s.status,prevError=s.error;runners.get(s.id)?.kill();
    for(let i=0;i<50&&runners.has(s.id);i++)await new Promise(r=>setTimeout(r,100));
    const fresh=await start(s);s.status=prev;s.error=prev==='error'?prevError:undefined;
    s._silentAdvisorUntil=Date.now()+5000;await fresh.prompt({message:'/advisor on'});
    append(s,'system',`Advisor model set to ${body.model} (${where}).`);
    await advisorStatus(s,fresh);await persist(s);return s;
   }
   // The composer's advisor chip shows the result, so the on/off reply stays out of the chat.
   if(body.action!=='status'){s._silentAdvisorUntil=Date.now()+5000;await runner.prompt({message:`/advisor ${body.action}`});}
   await advisorStatus(s,runner);await persist(s);return s;}
  if(body.type==='prompt'&&s.status==='running'&&!slashCommand)throw error('This session is running. Use Steer or Queue follow-up.');
  let cancelled=false,dispatched=false;
  try{
   let runner=await start(s);
   // OMP fixes prompt and tools when it starts, so a process that came up on an Antigravity model without the Antigravity
   // launch (its model was OMP's default, or a switch landed while a turn ran) would be refused with 429. It is restarted
   // with that profile (launch.mjs) before the turn, once.
   if(prompting&&features.accountPinning&&s._agy!==true){
    const live=await runner.state().catch(()=>null);
    // The live model is what the restart must launch with: the session never had a selector of its own.
    if(live?.model&&agySessionArgs(`${live.model.provider}/${live.model.id}`,s.launch).length>0){s.provider=live.model.provider;s.model=live.model.id;await runner.kill().catch(()=>{});runner=await start(s);}
   }
   // Before the turn starts: OMP refuses to change the account mid-stream.
  if(prompting&&s.status!=='running'&&features.accountPinning)await applyAccount(s,runner);
  if(prompting&&features.rpcPlanGuard&&/^\/plan(?:-review)?(?:\s|$)/.test(body.message)&&!s._planSupported)throw error('This OMP build has no RPC plan mode. Use an updated OMP build; /plan was not sent to the model.');
   // Only prompt dispatch executes slash commands; steer would queue their literal text.
   // Stop & send: OMP aborts the turn and starts this prompt in one step (interrupt).
   const interrupt=body.type==='interrupt',opening=s.status==='queued';
   const kind=slashCommand?'prompt':interrupt?'interrupt':body.type,wasRunning=['running','queued'].includes(s.status);
   // Do not publish a running turn or append its prompt until it can be sent.
   // A restart during capture still sees an automatic resume as queued.
   const captureTurn=(kind==='prompt'&&(!wasRunning||opening))||interrupt;
   if((captureTurn&&!await prepareTurn(s,'abort'))||stopping()){
    if(body.resume)return s;
    cancelled=true;
    throw error('The session stopped before the message was sent.',409);
   }
   // A message of the user's own supersedes a pending automatic resume; slash commands (say /usage) leave it armed. Only the
   // companion's own resend after a lost connection (rate-limit.mjs, body.resume) keeps counting resends in a row.
   // control: a slash command a button, menu or shortcut sent for the user (not typed in the composer). Its bubble is kept
   // with this mark, which every client leaves out of the chat; the command's output, errors and live turns still show.
   let msg;if(prompting){if(!slashCommand){cancelResume(s);if(!body.resume)delete s._connectionAttempt;if(body.type==='prompt'||interrupt){delete s._streamId;delete s._thinkId;}s.status='running';s.error=undefined;}msg=append(s,'user',attachedText(shown,images.length>0,attachedPdfs),queuedId||randomUUID());if(body.type==='steer'&&!slashCommand)msg.steer='pending';if(images.length){msg.hasImage=true;if(body.preview)msg.imagePreview=body.preview;const refs=promptImages(images,ctx.stashImages);if(refs.length)msg.images=refs;}if(attachedPdfs.length)msg.pdfs=attachedPdfs;if(slashCommand&&body.control===true)msg.control=true;}
   const id=randomUUID();
   if((kind==='prompt'||interrupt)&&!slashCommand){s._promptId=id;s._promptMsg=msg.id;}
   if(interrupt){s._interrupt=id;delete s._retry;}
   const input={id,...(prompting?{message:body.message,...(slashCommand&&wasRunning?{streamingBehavior:'steer'}:{}),...(images.length?{images}:{})}:{})};
   if(slashCommand)s._slashing=slashName||true;
   let result;
   dispatched=true;
   try{result=kind==='prompt'?await runner.prompt(input,slashCommand?0:30000):kind==='steer'?await runner.steer(input):kind==='follow_up'?await runner.followUp(input):await runner.interrupt(input);}
   finally{if(slashCommand)delete s._slashing;}
   if(captureTurn&&result?.agentInvoked===false)await ctx.finishTurn(s);
   // Local commands must not replace the active turn's result correlation.
   if(slashCommand&&(result?.agentInvoked===true||(!wasRunning&&result?.agentInvoked!==false)))s._promptId=id;
   if(kind==='prompt'&&result?.agentInvoked===false&&!slashCommand){s.status='review';delete s._promptMsg;}
   // The user's own message (never a slash command, an automatic resend or an imported turn) is what starts the session's
   // automatic title; OMP's RPC mode never titles one, so the companion asks with /rename here.
   if((kind==='prompt'||interrupt)&&!slashCommand&&!body.resume&&result?.agentInvoked!==false)titleSession(s,runner);
   if(slashCommand){
    if(result?.agentInvoked===true)s.status='running';
    // The command replaced the transcript (/fork, /clear): show the session as OMP now has it.
    if(result?.sessionChanged){await reload(s,runner);if(result.note)append(s,'system',result.note);}else await refresh(s,runner);
    if(result?.failed)throw new Error(`/${slashName} failed; see its output above.`);
   }
   await persist(s);return s;
  }catch(e){
   if(cancelled)throw e;
   // A slash command that failed beside a running turn leaves that turn's file history open.
   if(prompting&&!s._retry&&!(slashCommand&&s.status==='running'))void ctx.finishTurn(s);
   if(prompting&&stopping()){
    if(body.resume)return s;
    throw error(dispatched?'The session stopped during delivery. Check the conversation before sending again.':'The session stopped before the message was sent.',409);
   }
   if(slashCommand){await persist(s);throw error(e.message);}delete s._interrupt;delete s._promptMsg;s.status='error';s.error=e.message;dropSteers(s);append(s,'system',e.message);ctx.offerLogin?.(s,e.message,s.provider);ctx.crossEngine?.onFailure(s);ctx.attention(s,'error',s.error);await persist(s);return s;}
 }
 // Room left in the session's context window, or null when the window is unknown (no runner state yet and the
 // model isn't in the cached model list, e.g. "OMP default"): then only the upload size limits images.
 function contextLeft(s){
  const sel=s.modelSelector||(s.provider&&s.model&&s.model!=='OMP default'?`${s.provider}/${s.model}`:'');
  const win=s.contextWindow||(sel&&ctx.modelCache?.data.models.find(m=>m.selector===sel)?.contextWindow);
  return win>0?{left:Math.max(0,win-(s.contextTokens||0)),win}:null;
 }
 // Images and PDFs, new (pdfs: chatPdfs) or already in the message as its "Attached PDF:" lines, against the context left.
 function contextError(s,message,images,pdfs=[]){
  const own=splitPdfRefs(message),docs=[...pdfs.map(p=>({pages:p.pages,bytes:p.bytes.length})),...own.pdfs];
  const c=images.length||docs.length?contextLeft(s):null;if(!c)return '';
  const img=imagesTokens(images),doc=docs.reduce((t,p)=>t+pdfTokens(p,c.left),0),txt=textTokens(own.text),n=v=>v.toLocaleString('en-US');
  if(img+doc+txt<=c.left)return '';
  const parts=[images.length?`${images.length} ${images.length===1?'image':'images'} ≈ ${n(img)}`:'',docs.length?`${docs.length} ${docs.length===1?'PDF':'PDFs'} ≈ ${n(doc)}`:'',`text ≈ ${n(txt)}`].filter(Boolean).join(', ');
  return `Not enough context left for this message: it needs about ${n(img+doc+txt)} tokens (${parts}), but only ${n(c.left)} of ${n(c.win)} tokens remain. Remove some ${images.length&&docs.length?'attachments':images.length?'images':'PDFs'}, or run /compact or start a new session.`;
 }
 async function sendQueued(s){
  while(s.queuedMessages?.length&&s.status==='running'){
   if(ctx.budget.blocked()){s.status='review';notice(s,'warning','Spending limit reached. Queued messages are on hold.');scheduleSave(s);return;}
   // Follow-up mode "all" delivers every queued message as one prompt, like OMP's own queue,
   // unless their combined text and images don't fit the context left; then they go one at a time.
   let batch=s.prefs?.followUpMode==='all'?s.queuedMessages.slice():[s.queuedMessages[0]];
   const load=async list=>{const out=[];for(const q of list)if(q.hasImage)out.push(...JSON.parse(await fs.readFile(queuedImageFile(q.id),'utf8')));return out;};
   const joined=list=>withPdfRefs(list.map(q=>q.text).filter(Boolean).join('\n\n'),list.flatMap(q=>q.pdfs??[]));
   let raw=await load(batch);if(batch.length>1&&contextError(s,joined(batch),raw)){batch=[batch[0]];raw=await load(batch);}
   const item=batch[0],images=raw.length?chatImages({images:raw}):[];
   const message=batch.length>1?joined(batch):withPdfRefs(item.text,item.pdfs);
   const preview=batch.length>1?batch.flatMap(q=>[].concat(q.imagePreview??[])):item.imagePreview;
   s.status='review';
   // A message that alone no longer fits stays queued, holding back the ones behind it: the user can compact, edit or remove it.
   // Named for a restart that hands over while this is sent (session-handover.mjs).
   s._queuedSend=batch.map(q=>q.id);
   try{await command(s,{type:'prompt',message,preview:Array.isArray(preview)&&!preview.length?undefined:preview},images,item.id);}
   catch(e){notice(s,'error',`The next queued message was not sent and stays queued, with any queued after it. ${e.message}`);return;}
   finally{delete s._queuedSend;}
   if(s.status==='error'){s.messages=s.messages.filter(m=>m.id!==item.id);await persist(s);return;}
   if(ctx.closing)return;
   const sent=new Set(batch.map(q=>q.id));s.queuedMessages=s.queuedMessages.filter(q=>!sent.has(q.id));
   await persist(s);
   for(const q of batch)if(q.hasImage)await fs.rm(queuedImageFile(q.id),{force:true}).catch(()=>{});
   if(s.status==='review'&&s.queuedMessages.length)s.status='running';
   else break;
  }
 }
 function modelChoice(body){
  const raw=typeof body.model==='string'?body.model.trim():'';if(raw&&!/^[\w.~@+-]+\/[\w.~@:+\/-]+$/.test(raw))throw error('Invalid model.');
  const suffix=raw.includes(':')?raw.split(':').pop():'';
  const thinking=typeof body.thinking==='string'&&body.thinking?body.thinking:THINKING.includes(suffix)?suffix:'';if(thinking&&!THINKING.includes(thinking))throw error('Invalid thinking level.');
  return {selector:THINKING.includes(suffix)?raw.slice(0,-suffix.length-1):raw,thinking};
 }
 // A dashboard or phone acted on the session (not an automatic resume or a tool call): its activeAt, which orders the
 // session lists, moves to now. Called by the HTTP routes before the command runs; a session created there starts with it.
 const ACTIVE_TYPES=new Set(['prompt','steer','follow_up','send_follow_up','interrupt','bash','answer','plan_review','plan_approve','edit_last','regenerate']);
 function noteActive(s,type){if(!ACTIVE_TYPES.has(type))return;s.activeAt=now();scheduleSave(s);}
 return {command,sendQueued,providerUsage,modelChoice,noteActive,releaseDialogs};
}

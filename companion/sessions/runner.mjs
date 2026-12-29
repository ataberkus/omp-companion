// Live sessions: starting OMP for a session, its event stream, settling turns, refreshing state, entry IDs from
// the session file, and the per-session lock.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { now, error, contentText, samePath, clip, antigravityFailure } from '../core/util.mjs';
import { toolImages, cardImages, promptImages } from '../media/images.mjs';
import { splitPdfRefs, attachedText } from '../media/pdfs.mjs';
import { startWork, finishWork, askQuestion, parseAdvisorStatus, btwView, subagentView, goalView, loopView, EDITOR_MAX } from './session-views.mjs';
import { advisorMessage, tanMessage, biliMessage, collabPrompt, liveMessage, thinkingText, toolRecord, editFiles, toolSummary, readOmpEntries, activeOmpPath, usageTokens, importMessages, entryMessages, entryPrompt, capMessages, hasPrompt, readSessionHead, lastContext, cleanTitle, resolveSessionContinuation } from './transcript.mjs';
import { launchArgs, agySessionArgs } from './launch.mjs';
import { engines, engineFor } from '../engines/index.mjs';
import { isCopy, copyPrompt } from '../workspaces/folder-copy.mjs';
// What a session resumed after a restart is told: its interrupted turn is in OMP's session file, so it carries on from there.
const RESTART_PROMPT='Continue where you left off; the companion was restarted.';
// ...and, when OMP restored subagents the restart cut off, that they run again under their old ids (so it does not spawn them anew).
const restoredPrompt=ids=>`${RESTART_PROMPT} Your interrupted subagents (${ids.join(', ')}) were restored and go on with their tasks; their results arrive as before.`;
export function createRunner(ctx){
 const {append,place,notice,commands,locks,dataDir,activity,persist,scheduleSave,runners,launches,subagentThoughts,stashImages,attention,slashList,rateLimitHint,connectionHint,scheduleResume,cancelResume,dropSteers}=ctx;
 // Defined by modules created after this one: called through ctx once they exist.
 const hosts=new Map(Object.values(engines).map(engine=>[engine,engine.host(ctx)]));
 const sendQueued=(...args)=>ctx.sendQueued(...args);
 const checkAutoShutdown=(...args)=>ctx.checkAutoShutdown(...args);
 const command=(...args)=>ctx.command(...args);
 // A restart (Restart companion, or the automatic one after an OMP update) ended the turns of the sessions that were
 // working: OMP is relaunched on each one's session file and asked to carry on. Queued at once, so the reloaded panel
 // shows them working while OMP starts; a session that cannot resume stays paused with a note. Its subagents the restart
 // parked mid-turn go on first, as `omp --restore` has them (registered before the prompt, so a turn waiting on them
 // finds them); a restore that fails only costs those subagents, with a warning.
 function resumeAfterRestart(s){
  const stopping=()=>ctx.closing||(ctx.pausing&&!ctx.handingOver);
  if(ctx.budget.blocked()){notice(s,'warning','Automatic resume paused by the spending limit.');scheduleSave(s);return Promise.resolve();}
  s.status='queued';s.error=undefined;append(s,'system','Companion restarted; resuming this session.');
  return lock(s.id,async()=>{
   if(stopping()||s.status!=='queued')return;
   try{
    const runner=await start(s);if(stopping())return;
    let restored;try{restored=await runner.restore();}catch(e){notice(s,'warning',`Subagents could not be restored: ${e.message}`);}
    if(stopping())return;
    // OMP already goes on with the session's own turn (agent_start marks it running).
    if(restored?.turn)return;
    // command() reports a failed send as the session's error instead of throwing.
    const ids=Array.isArray(restored?.subagents)?restored.subagents:[];
    const r=await command(s,{type:'prompt',message:ids.length?restoredPrompt(ids):RESTART_PROMPT,resume:true});
    if(r?.status==='error')throw new Error(r.error||'OMP did not accept the prompt.');
   }catch(e){if(stopping())return;finishWork(s);s.status='error';s.error=`Automatic resume failed: ${e.message}`;notice(s,'error',s.error);attention(s,'error',s.error);await persist(s);}
  });
 }
 function settle(s,promptId=s._promptId,run=s._run){
  void lock(s.id,async()=>{
   if(s.status!=='running'||s._promptId!==promptId||s._run!==run||s._settled||s._interrupt||s.uiRequests?.length)return;
   // Completion and idle polling can report the same run before a queued prompt starts.
   s._settled=true;dropSteers(s);
   await ctx.finishTurn(s);
   if(s._planReview||s.planMode?.reviewPending){s.status='review';finishWork(s);scheduleSave(s);attention(s,'review','Plan ready for review');return;}
   ctx.crossEngine?.onSettle(s);
   if(s.queuedMessages?.length)await sendQueued(s);
   else{s.status='review';activity(s,`${s.title} is ready for review`,'review');attention(s,'review');}
   if(s.status!=='running')finishWork(s);
   scheduleSave(s);
  }).catch(e=>{s.status='error';finishWork(s);s.error=`Could not send queued message: ${e.message}`;attention(s,'error',s.error);void persist(s);}).finally(checkAutoShutdown);
 }
 // Late frames of a run whose retries ended (retriesStopped) leave its error as it is, until the next run starts.
 const retryStopped=s=>!!s._retryStopped&&s.status==='error';
 // The first report of a run's error (s.error): its transcript card, the activity feed and the attention ping, once.
 function failed(s){ctx.crossEngine?.onFailure(s);const m=append(s,'system',s.error);if(m)m.level='error';activity(s,`${s.title}: ${s.error}`,'error');attention(s,'error',s.error);}
 // A retry saga that ended without a successful turn (OMP gave up, or the retry was stopped: Stop retrying, or an abort of
 // the retried run the companion did not start) leaves the session in error with the error OMP was retrying, reported
 // once with OMP's note. A session the user stopped (■) or completed keeps its status. A lost connection OMP already
 // retried is not resent by the companion as well (scheduleResume).
 function retriesStopped(s,attempt,finalError,retry=s._retry){
  delete s._retry;delete s._connectionLost;
  if(retryStopped(s))return;
  append(s,'system',`Retries stopped after attempt ${attempt}${finalError?`: ${finalError}`:'.'}`);
  if(s.status==='paused'||s.status==='done')return;
  const shown=s.status==='error';
  s.status='error';s.error=s.error||retry?.error||finalError||'OMP stopped retrying.';s._retryStopped=true;
  if(!shown){ctx.crossEngine?.onFailure(s);activity(s,`${s.title}: ${s.error}`,'error');attention(s,'error',s.error);}
 }
 // Transcript-neutral frames (see the end of event()).
 // agent_pause (OMP 18.22): an intermediate loop end inside one run; its messages already arrived as message events.
 const NEUTRAL=new Set(['subagent_event','subagent_progress','subagent_lifecycle','turn_start','turn_end','agent_pause']),NEUTRAL_UI=new Set(['setStatus','setWidget','custom','cancel']);
 // A streamed thought or reply grows its own message, the last one bar unread steers: looked up from the end, since deltas
 // are most of OMP's event stream and a 600-message transcript scanned from the front cost three scans per delta. Exact:
 // the id is a fresh randomUUID, so it appears once. The copy keeps backfillEntries' identity check.
 function streamDelta(s,role,key,delta){
  const id=s[key]??=randomUUID(),list=s.messages;let m;
  for(let i=list.length-1;i>=0;i--)if(list[i].id===id){m=list[i];break;}
  const value=(m?.text||'')+delta;
  if(!m||!value){append(s,role,value,id);return;}
  m.text=value.slice(-100000);s.messages=list.slice();
 }
  // Frames only Claude Code sessions send (claude-runner.mjs): its session id, model and permission mode, context, quota
 // windows, a turn's cost and tokens, and tools the user always allowed.
 function claudeFrame(s,f){
  s.updatedAt=now();
  if(f.type==='claude_init'){
   if(f.cleared){delete s.claudeSessionId;delete s.contextTokens;delete s.contextPercent;}
   else{if(f.sessionId)s.claudeSessionId=f.sessionId;if(f.model){s.model=f.model;s.provider='anthropic';}if(f.permissionMode)s._claudeMode=f.permissionMode;if(Array.isArray(f.mcpServers))s._claudeMcp=f.mcpServers;if(f.version)s._claudeVersion=f.version;}
   scheduleSave(s,true);return;
  }
  // Claude reported a folder other than the session's (claude-runner.mjs): said once per folder, as Changes and the
  // branch shown stay on s.cwd.
  if(f.type==='claude_cwd'){const at=String(f.cwd||'').slice(0,1000);if(at&&s._claudeCwdWarned!==at){s._claudeCwdWarned=at;append(s,'system',`Claude Code reported working in ${at}, not in this session’s folder ${s.cwd}. Changes, Commits and the branch shown here follow ${s.cwd} only.`);scheduleSave(s);}return;}
  if(f.type==='claude_context'){if(f.tokens>0){s.contextTokens=f.tokens;if(s.contextWindow>0)s.contextPercent=Math.min(100,f.tokens/s.contextWindow*100);}return;}
  if(f.type==='claude_rate'){const info=f.info||{};s.claudeRate={status:String(info.status||''),type:String(info.rateLimitType||''),utilization:typeof info.utilization==='number'?info.utilization:undefined,resetsAt:typeof info.resetsAt==='number'?info.resetsAt*1000:undefined,windows:info.unifiedWindows&&typeof info.unifiedWindows==='object'?info.unifiedWindows:undefined,at:now()};
   if(info.status==='rejected'&&!s._claudeRateWarned){s._claudeRateWarned=true;notice(s,'warning',`Claude Code rate limit reached${s.claudeRate.resetsAt?`; it resets ${new Date(s.claudeRate.resetsAt).toLocaleString()}`:''}.`);}
   else if(info.status!=='rejected')delete s._claudeRateWarned;
   // Saved with the session (claudeRate, not _claudeRate): the Usage panel shows the last windows after a restart.
   scheduleSave(s);return;
  }
  if(f.type==='claude_result'){
   // The panel has the transcript up to here: a later terminal turn is what syncClaudeSession adds.
   s.claudeSyncedAt=now();
   const u=f.usage||{},tokens=(u.input||0)+(u.output||0)+(u.cacheRead||0)+(u.cacheWrite||0),cost=Number(f.cost)||0;
   s.tokens=(s.tokens||0)+tokens;s.cost=(s.cost||0)+cost;ctx.budget.charge(s,f.cost);
   if(f.contextWindow>0)s.contextWindow=f.contextWindow;if(f.contextTokens>0)s.contextTokens=f.contextTokens;
   s.contextPercent=s.contextWindow>0&&s.contextTokens>0?Math.min(100,s.contextTokens/s.contextWindow*100):undefined;
   if(f.sessionId)s.claudeSessionId=f.sessionId;
   // The turn's cost on its last reply, and in the Spend ledger under Claude Code: each model's share (claude-runner.mjs
   // charges), or the whole turn on the session's model when Claude reported no per-model totals.
   const last=[...s.messages].reverse().find(m=>m.role==='assistant'||m.role==='user');
   if(last?.role==='assistant')last.turn={cost,tokens,ms:typeof f.durationMs==='number'?f.durationMs:undefined};
   s._turnCost=cost;
   for(const c of Array.isArray(f.charges)&&f.charges.length?f.charges:[{model:f.model||s.model,cost,usage:u}])ctx.recordClaudeSpend?.(c.model,c.cost,c.usage);
   if(f.costState?.sessionId)s.claudeCost=f.costState;
   scheduleSave(s);return;
  }
  // A message Claude Code took no turn for (claude-runner.mjs #undelivered): marked not delivered, as a steer the turn
  // never read is, so the user sees which message to send again. The last of the user's own with that text.
  if(f.type==='claude_undelivered'){
   const said=String(f.text||'').trim(),list=s.messages;
   for(let i=list.length-1;i>=0;i--){const m=list[i];if(m.role!=='user'||m.from)continue;
    if(m.text.trim()===said||(!said&&((m.hasImage&&m.text==='Image attached')||(m.pdfs?.length&&m.text==='PDF attached')))){m.steer='dropped';break;}}
   scheduleSave(s);return;
  }
  if(f.type==='claude_allow'&&Array.isArray(f.tools)&&f.tools.length){
   s.launch={...(s.launch||{}),tools:[...new Set([...(s.launch?.tools||[]),...f.tools])].slice(0,80)};
   append(s,'system',`Always allowed in this session: ${f.tools.join(', ')}.`);void persist(s);
  }
 }
 function agyFrame(s,f){
  if(f.type==='agy_session'){
   if(f.sessionId)s.agySessionId=f.sessionId;
   if(f.model){s.agyModel=f.model;s.model=f.model;s.provider='antigravity-cli';}
   if(f.thinking){s.thinking=f.thinking;}
   if(f.permissionMode)s.agyPermission=f.permissionMode;
   if(Array.isArray(f.commands))commands.set(s.id,slashList(f.commands.map(c=>({...c,source:'agy'}))).filter(c=>c.name!=='btw'));
   scheduleSave(s);
   return;
  }
  // agy's plan (agy-runner.mjs _plan). agyTodosSeen: the last plan agy wrote, which agy-live.mjs compares a terminal's
  // conversation with, so only a newer plan from there replaces the list (and with it a panel edit).
  if(f.type==='agy_todos'&&Array.isArray(f.phases)){s.todos=f.phases;s.agyTodosSeen=JSON.stringify(f.phases);scheduleSave(s);return;}
  if(f.type==='agy_commands'&&Array.isArray(f.commands)){commands.set(s.id,slashList(f.commands.map(c=>({...c,source:'agy'}))).filter(c=>c.name!=='btw'));return;}
  if(f.type==='agy_title'&&f.title&&!s.renamed){s.title=f.title.slice(0,120);delete s.autoTitle;scheduleSave(s);return;}
  // A steer Antigravity CLI never took (agy-runner.mjs _undelivered): marked not delivered, the last unread one with that
  // text, so the user sees which to send again; a refusal says why.
  if(f.type==='agy_undelivered'){
   const said=String(f.text||'').trim(),list=s.messages;
   for(let i=list.length-1;i>=0;i--){const m=list[i];if(m.role!=='user'||m.from||(m.steer!=='pending'&&m.steer!=='received'))continue;
    if(m.text.trim()===said||(!said&&((m.hasImage&&m.text==='Image attached')||(m.pdfs?.length&&m.text==='PDF attached')))){m.steer='dropped';break;}}
   if(f.reason)notice(s,'warning',f.reason);
   scheduleSave(s);return;
  }
  if(f.type==='agy_result'){
   if(typeof f.contextTokens==='number')s.contextTokens=f.contextTokens;
   if(typeof f.contextWindow==='number'&&f.contextWindow>0)s.contextWindow=f.contextWindow;
   if(s.contextWindow&&typeof s.contextTokens==='number')s.contextPercent=Math.min(100,Math.round(s.contextTokens/s.contextWindow*1000)/10);
   // The cost agy reported for the turn (agy-runner.mjs; none when it reports none), its tokens already counted by the
   // turn's message_end: on the session, as the last turn's, and in the Spend ledger under Antigravity CLI.
   const cost=Number(f.cost)>0?Number(f.cost):0,u=f.usage||{};
   s.cost=(s.cost||0)+cost;s._turnCost=cost;ctx.budget.charge(s,f.cost);
   if(f.costState?.sessionId)s.agyCost=f.costState;
   ctx.recordAgySpend?.(f.model||s.model,cost,{input:u.inputTokens,output:u.outputTokens,cacheRead:u.cachedReadTokens,cacheWrite:u.cachedWriteTokens});
   scheduleSave(s);
   return;
  }
 }
 // Codex CLI frames (codex-runner.mjs).
 function codexFrame(s,f){
  if(f.type==='codex_session'){
   if(f.threadId)s.codexThreadId=f.threadId;
   if(f.rollout)s.codexRollout=f.rollout;
   if(f.model){s.codexModel=f.model;s.model=f.model;}
   s.provider='codex-cli';
   if(f.effort)s.thinking=f.effort;
   if(f.permissionMode)s.codexPermission=f.permissionMode;
   if(f.version)s._codexVersion=f.version;
   if(Array.isArray(f.commands))commands.set(s.id,slashList(f.commands.map(c=>({...c,source:'codex'}))));
   scheduleSave(s);return;
  }
  // Codex's plan (update_plan). codexTodosSeen: the last plan Codex wrote, which codex-live.mjs compares a terminal's
  // thread with, so only a newer plan from there replaces the list (and with it a panel edit).
  if(f.type==='codex_todos'&&Array.isArray(f.phases)){s.todos=f.phases;s.codexTodosSeen=JSON.stringify(f.phases);delete s.codexTodoReminder;scheduleSave(s);return;}
  if(f.type==='codex_title'&&f.title&&!s.renamed){s.title=String(f.title).slice(0,120);delete s.autoTitle;scheduleSave(s);return;}
  if(f.type==='codex_mode'&&f.permissionMode){s.codexPermission=f.permissionMode;scheduleSave(s);return;}
  // Codex's startup diagnostics (codex-runner.mjs): the header's "Codex config" indicator and its details; none clears it.
  if(f.type==='codex_diag'){if(f.count>0)s._codexDiag={count:f.count,groups:Array.isArray(f.groups)?f.groups:[],config:String(f.config||''),summary:String(f.summary||''),at:now()};else delete s._codexDiag;return;}
  if(f.type==='codex_context'){if(f.tokens>0)s.contextTokens=f.tokens;if(f.window>0)s.contextWindow=f.window;if(s.contextWindow>0&&s.contextTokens>0)s.contextPercent=Math.min(100,s.contextTokens/s.contextWindow*100);return;}
  // The 5-hour and weekly windows (codex-cli.mjs codexUsageReport): the Usage panel, and a warning once a window runs low.
  if(f.type==='codex_rate'&&f.report){
   s.codexRate={...f.report,at:now()};
   const ws=(f.report.accounts||[]).flatMap(a=>a.windows||[]),low=ws.find(w=>w.status==='exhausted')||ws.find(w=>w.status==='warning');
   const key=low?low.id+':'+low.status:'';
   if(low&&s._codexRateWarned!==key){s._codexRateWarned=key;const left=Math.round(low.amount?.remaining??0);
    notice(s,'warning',low.status==='exhausted'?`Codex CLI ${low.label} limit reached${low.resetsAt?`; it resets ${new Date(low.resetsAt).toLocaleString()}`:''}.`:`Codex CLI ${low.label} limit: ${left}% left${low.resetsAt?` until ${new Date(low.resetsAt).toLocaleString()}`:''}.`);}
   else if(!low)delete s._codexRateWarned;
   scheduleSave(s);return;
  }
  if(f.type==='codex_undelivered'){
   const said=String(f.text||'').trim(),list=s.messages;
   for(let i=list.length-1;i>=0;i--){const m=list[i];if(m.role!=='user'||m.from)continue;
    if(m.text.trim()===said||(!said&&((m.hasImage&&m.text==='Image attached')||(m.pdfs?.length&&m.text==='PDF attached')))){m.steer='dropped';break;}}
   if(f.reason)notice(s,'warning',f.reason);
   scheduleSave(s);return;
  }
  if(f.type==='codex_result'){
   // The panel has the transcript up to here: a later terminal turn is what syncCodexSession adds.
   s.codexSyncedAt=now();
   if(f.threadId)s.codexThreadId=f.threadId;
   const u=f.usage||{},tokens=Number(f.tokens)||0,cost=Number(f.cost)||0;
   s.tokens=(s.tokens||0)+tokens;s.cost=(s.cost||0)+cost;ctx.budget.charge(s,f.cost);
   if(typeof f.costMicros==='number')s.codexCostMicros=f.costMicros;
   if(f.contextWindow>0)s.contextWindow=f.contextWindow;if(f.contextTokens>0)s.contextTokens=f.contextTokens;
   s.contextPercent=s.contextWindow>0&&s.contextTokens>0?Math.min(100,s.contextTokens/s.contextWindow*100):undefined;
   // The turn's cost and tokens on its last reply, and in the Spend ledger under Codex CLI.
   const last=[...s.messages].reverse().find(m=>m.role==='assistant'||m.role==='user');
   if(last?.role==='assistant')last.turn={cost,tokens,ms:typeof f.durationMs==='number'?f.durationMs:undefined};
   s._turnCost=cost;
   ctx.recordCodexSpend?.(f.model||s.model,cost,u);
   scheduleSave(s);return;
  }
 }
// What OMP reports wrong with its own configuration (its TUI's header lines): kept on the session for every client while
// OMP runs, and announced once per companion run. Left out of the chat: it is not part of the conversation.
const warned=new WeakMap();
function configWarnings(s,list){
 const all=[...new Set((Array.isArray(list)?list:[]).filter(w=>typeof w==='string'&&w.trim()).map(w=>w.trim().slice(0,1000)))].slice(0,50);
 if(all.length)s._configWarnings=all;else delete s._configWarnings;
 const seen=warned.get(s)||new Set(),fresh=all.filter(w=>!seen.has(w));for(const w of fresh)seen.add(w);warned.set(s,seen);
 if(fresh.length)notice(s,'warning',fresh.length===1?`OMP config: ${fresh[0]}`:`OMP config: ${fresh.length} warnings. ${fresh[0]}`,{chat:false,kind:'omp-config'});
}
function event(s,f){
  // Meter samples update only the ephemeral widget, never the session's activity clock or disk writes.
  if(f.type==='live_levels'){
   if(s._live){s._live.input=s._live.muted?0:f.input;s._live.output=f.output;}
   return;
  }
  if(f.type==='live_transcript'){
   const turn=append(s,`live-${f.role}`,f.text,f.id);
   if(f.before&&turn){
    const index=s.messages.findIndex(m=>m.id===f.before);
    if(index>=0){s.messages.splice(s.messages.indexOf(turn),1);s.messages.splice(index,0,turn);}
   }
  }
  // /btw side questions stream outside the transcript: kept on the session for the dashboard only (not persisted).
  if(f.type==='btw_record'&&f.record?.id){const r=btwView(f.record);s._btw=[r,...(s._btw||[]).filter(x=>x.id!==r.id)].slice(0,20);return;}
  if(typeof f.type==='string'&&f.type.startsWith('claude_')){claudeFrame(s,f);return;}
  if(typeof f.type==='string'&&f.type.startsWith('agy_')){agyFrame(s,f);return;}
  if(typeof f.type==='string'&&f.type.startsWith('codex_')){codexFrame(s,f);return;}
  if(f.type==='btw_delta'){const r=s._btw?.find(x=>x.id===f.recordId);if(r&&typeof f.delta==='string'){const t=r.followUps.at(-1)||r;t.answer=(t.answer+f.delta).slice(-100000);}return;}
  s.updatedAt=now();
  const status=s.status;
  // Advisor toggles print command_output, which is not progress on the turn itself.
  if(f.type!=='command_output')s.lastActivityAt=now();
  // A run whose last message never ended (abort, crash) must not stream the next thought or reply into the old one.
  if(f.type==='agent_start'){s._run=(s._run||0)+1;delete s._settled;delete s._interrupt;delete s._titling;delete s._thinkId;delete s._streamId;delete s._retryStopped;delete s._loginNeeded;cancelResume(s);startWork(s);s.status='running';s.error=undefined;}
  if(f.type==='auto_compaction_start')s._compacting=true;
  if(f.type==='auto_compaction_end'){
   s._compacting=!!f.willRetry;
   if(!f.willRetry)append(s,'system',f.aborted?'Context compaction stopped.':f.skipped?'Context compaction skipped.':f.errorMessage?`Context compaction failed: ${f.errorMessage}`:'Context compacted.');
  }
  // A compaction asked for (/compact, an extension, a plan approved with a compacted context). The companion's own Compact
  // (session-command.mjs) and the typed commands report their outcome themselves; any other is shown and noted here.
  if(f.type==='manual_compaction_start'){s._compacting=true;if(!s._task){s._task='Compacting context…';s._eventTask=true;}}
  if(f.type==='manual_compaction_end'){
   s._compacting=false;
   if(s._eventTask){delete s._task;delete s._eventTask;
    if(!['compact','handoff'].includes(s._slashing))append(s,'system',f.aborted?'Context compaction stopped.':f.skipped?`Context compaction skipped${f.errorMessage?`: ${f.errorMessage}`:'.'}`:f.errorMessage?`Context compaction failed: ${f.errorMessage}`:'Context compacted.');}
  }
  if(f.type==='config_warnings_changed')configWarnings(s,f.warnings);
  if(f.type==='message_update'&&f.assistantMessageEvent?.type==='thinking_delta'){
   streamDelta(s,'thinking','_thinkId',f.assistantMessageEvent.delta);
  }
  if(f.type==='message_update'&&f.assistantMessageEvent?.type==='text_delta'){
   streamDelta(s,'assistant','_streamId',f.assistantMessageEvent.delta);
  }
  if(f.type==='message_start'&&f.message?.role==='user'&&f.mirrored){
   // A collab host's own prompt, mirrored into a guest's session: shown as it arrives. Its timestamp binds it to the
   // replica's entry (bindEntries), as a local prompt's does.
   const own=splitPdfRefs(contentText(f.message.content).trim()),said=own.text.trim(),hasImage=Array.isArray(f.message.content)&&f.message.content.some(c=>c?.type==='image');
   if((said||hasImage||own.pdfs.length)&&!(f.message.synthetic&&f.message.attribution==='agent')){const msg=append(s,'user',attachedText(said,hasImage,own.pdfs));if(msg){if(hasImage){msg.hasImage=true;const refs=promptImages(f.message.content,stashImages);if(refs.length)msg.images=refs;}if(own.pdfs.length)msg.pdfs=own.pdfs;if(typeof f.message.timestamp==='number')msg.ompAt=f.message.timestamp;}}
  }
  else if(f.type==='message_start'&&f.message?.role==='user'){
   // Steers wait for a tool/turn boundary; OMP echoes them when read, so place them where the agent actually saw them.
   // A steer's PDFs come back as its "Attached PDF:" lines; the transcript holds them apart (msg.pdfs).
   const said=splitPdfRefs(contentText(f.message.content).trim()).text.trim(),i=s.messages.findIndex(m=>m.steer&&(m.text.trim()===said||(!said&&((m.hasImage&&m.text==='Image attached')||(m.pdfs?.length&&m.text==='PDF attached')))));
   if(i>=0){const [m]=s.messages.splice(i,1);delete m.steer;m.at=now();if(typeof f.message.timestamp==='number')m.ompAt=f.message.timestamp;place(s,m);}
   // Otherwise the first user message of a prompt's run is that prompt. OMP stores this exact message, timestamp included,
   // as its session entry; bindEntries turns the timestamp into the entry ID that branching from this message needs.
   else if(s._promptMsg&&!(f.message.synthetic&&f.message.attribution==='agent')){const m=s.messages.find(m=>m.id===s._promptMsg);if(m&&typeof f.message.timestamp==='number')m.ompAt=f.message.timestamp;delete s._promptMsg;}
  }
  // Titles are asked for by the prompt dispatch (titleSession), never from an assistant message here: a message_start can
  // belong to an imported/restored turn, a collab mirror or a helper, and no model request may follow one without the user.
  // The user's own message landing in OMP's conversation releases the title its prompt asked for (titleSession).
  if(f.type==='message_end'){
   const m=f.message||{};
   if(m.role==='user'&&!f.mirrored&&!(m.synthetic&&m.attribution==='agent')){s._promptLanded=s._promptId;if(s._titleWanted!==undefined&&s._titleWanted===s._promptId)titleSession(s,runners.get(s.id));}
   if(m.role==='assistant'){const ct=usageTokens(m.usage);if(ct)s.contextTokens=ct;s._rateLimit=m.stopReason==='error'?rateLimitHint(m.errorMessage):undefined;s._connectionLost=m.stopReason==='error'?connectionHint(m.errorMessage):undefined;
    // The provider answered: automatic resends after lost connections count from zero again.
    if(m.stopReason!=='error'&&m.stopReason!=='aborted')delete s._connectionAttempt;
    // A provider error, or an Antigravity CLI failure relayed as reply text (antigravityFailure). OMP may end such a reply in
    // error itself (its loop detector reads the CLI's repeated attempt lines as a loop): the CLI's reason is the real one.
    // An aborted reply is the user's Stop, which pauses.
    const relayed=m.stopReason!=='aborted'?antigravityFailure(m):undefined;
    const failure=m.stopReason==='error'?relayed||m.errorMessage||'OMP provider failed.':relayed;
    // A failed attempt inside OMP's retry saga is shown by the retry indicator; the saga's end reports it (retriesStopped).
    if(failure&&s.status!=='paused'&&s.status!=='done'&&!retryStopped(s)){s.status='error';s.error=failure;if(!s._retry)failed(s);}
    // An abort of the retried run ends the saga in its error; the user's Stop (abort drops _retry first) pauses.
    else if(m.stopReason==='aborted'&&!s._interrupt){if(s._retry)retriesStopped(s,s._retry.attempt,'Retry cancelled');else if(!retryStopped(s))s.status='paused';}
    if(m.stopReason==='error')offerLogin(s,m.errorMessage,m.provider);
    const th=thinkingText(m.content);if(th)append(s,'thinking',th.slice(-40000),s._thinkId||randomUUID());const v=contentText(m.content);if(v){const msg=append(s,'assistant',v,s._streamId||randomUUID());if(msg&&m.provider&&m.model)msg.model=`${m.provider}/${m.model}`;}if(m.provider&&m.model){s.provider=m.provider;s.model=m.model;}delete s._streamId;delete s._thinkId;if(m.usage&&!f.mirrored){s.tokens+=(m.usage.totalTokens||((m.usage.input||0)+(m.usage.output||0)));s.cost+=m.usage.cost?.total||0;if(engineFor(s).capabilities.transcriptEntries)ctx.budget.charge(s,m.usage.cost?.total);}}
   // A collab guest's prompt (collab-prompt): on the host, and in guests' sessions mirrored from it. A guest's own prompt,
   // already shown when sent (and forwarded, never run here), is the one it echoes: it takes the author, nothing is added.
   const prompt=m.role==='custom'&&collabPrompt(m,randomUUID(),now());
   if(prompt){const own=f.mirrored&&[...s.messages].reverse().find(x=>x.role==='user'&&!x.from&&!x.entryId&&!x.ompAt&&x.text.trim()===prompt.text.trim());
    if(own){own.from=prompt.from;if(own.steer){s.messages.splice(s.messages.indexOf(own),1);delete own.steer;own.at=now();place(s,own);}}
    else{const msg=append(s,'user',prompt.text,prompt.id);if(msg){msg.from=prompt.from;if(prompt.hasImage)msg.hasImage=true;if(prompt.pdfs)msg.pdfs=prompt.pdfs;}}}
   else if(m.role==='custom'){
    const id=randomUUID(),at=now(),card=liveMessage(m,id,at)||advisorMessage(m,id,at)||tanMessage(m,id,at)||biliMessage(m,id,at);
    if(card){const saved=append(s,card.role,card.text,card.id);if(card.notes)saved.notes=card.notes;}
   }
  }
  if(f.type==='tool_execution_start'){const tool=toolRecord(f.toolName,f.args,f.intent);const msg=append(s,'tool',toolSummary(tool),'tool-'+(f.toolCallId||randomUUID()));if(msg){msg.tool=tool;msg.startedAt=now();}}
  if(f.type==='tool_execution_end'){let msg=s.messages.find(m=>m.id==='tool-'+f.toolCallId);if(!msg){msg=append(s,'tool','tool','tool-'+(f.toolCallId||randomUUID()));msg.tool=toolRecord(f.toolName,{},'');}
   msg.tool.status=f.isError?'error':'done';msg.tool.result=clip(contentText(f.result?.content),8000);cardImages(msg.tool,f.result?.content,stashImages,s.cwd);const files=editFiles(f.result?.details);if(files)msg.tool.files=files;msg.tool.ms=msg.startedAt?Date.now()-new Date(msg.startedAt).getTime():undefined;msg.text=toolSummary(msg.tool);}
  if(f.type==='command_output'){const text=typeof f.text==='string'?f.text:contentText(f.content);
   if(s._capture){s._capture.push(text);return;}
   // Our own background /rename reports back in chat text (titleSession set _titleChat): success also arrives as
   // session_info_update, so keep the chatter out of the transcript, and report a failure as a notice that names the work
   // instead of letting the title model's error read as a reply the session wrote.
   if(s._titleChat>Date.now()&&/^(Session renamed to |Session name not changed|Could not generate a session title|Rename failed:)/.test(text)){delete s._titleChat;delete s._titling;if(/^(Could not generate a session title|Rename failed:)/.test(text))notice(s,'warning',`Automatic title: ${text.replace(/^Rename failed:\s*/,'')}`);return;}
   const adv=parseAdvisorStatus(text);if(adv)s.advisor={enabled:adv.enabled??s.advisor?.enabled??adv.state==='running',...adv,at:now()};if(!(adv&&s._silentAdvisorUntil>Date.now()))append(s,adv?'system':'assistant',text);}
  if(f.type==='session_info_update'&&typeof f.title==='string'&&f.title.trim()){s.title=f.title.trim().slice(0,120);delete s.autoTitle;}
  // Correlated by command id: an aborted run's result can land after the next prompt started, and must not pause it.
  if(f.type==='prompt_result'&&f.agentInvoked!==false&&!(f.id&&f.id!==s._promptId)&&!(s._interrupt&&f.id!==s._interrupt)){
   if(f.id&&f.id===s._interrupt)delete s._interrupt;
   // A terminal prompt_result follows the run's last agent_end, so OMP has stopped retrying by now. Its error is the
   // run's own; one message_end already reported stays as shown (an Antigravity CLI failure OMP ended under another reason).
   if(f.status==='error'){const shown=s.status==='error'&&s.error;s.status='error';s.error=shown||f.error?.message||'OMP reported an error.';if(!shown)failed(s);offerLogin(s,s.error,s.provider);scheduleResume(s);}
   else if(f.status==='aborted'){if(s._retry)retriesStopped(s,s._retry.attempt,'Retry cancelled');else if(!retryStopped(s)){s.status='paused';if(!ctx.pausing){activity(s,`Stopped ${s.title}`,'paused');ctx.push?.notify({sessionId:s.id,kind:'stopped',workStartedAt:s.workStartedAt});}}}
   else if(f.status==='completed'&&f.sessionSettled===true)settle(s);
   if(f.status==='error'||f.status==='aborted'){finishWork(s);void ctx.finishTurn(s);}
   dropSteers(s);
  }
  if(f.type==='prompt_result'&&f.agentInvoked===false&&f.status==='error')notice(s,'error',f.error?.message||'OMP command failed.');
  if(f.type==='session_settled'){dropSteers(s);if(s.status==='running')settle(s);else if(!s.uiRequests?.length)finishWork(s);}
  if(f.type==='subagent_progress'||f.type==='subagent_lifecycle'){const p=f.payload||f;const id=p.progress?.id||p.id||p.subagentId;
   // OMP's frames carry no lastUpdate (its registry snapshots do), so the previous entry's must not stand in for it.
   if(id){s.subagentList??=[];const prev=s.subagentList.find(x=>x.id===id);const next=subagentView({...prev,...p,id,lastUpdate:p.lastUpdate||Date.now(),progress:p.progress||prev?.progress,status:p.status||p.progress?.status||p.phase||prev?.status});if(prev)Object.assign(prev,next);else s.subagentList.push(next);s.subagentList=s.subagentList.slice(-50);
    ctx.refreshSubagentCost?.(s);
    const key=s.id+':'+id;let thought=subagentThoughts.get(key);
    if(!thought||p.status==='started'||(thought.file&&next.sessionFile&&!samePath(thought.file,next.sessionFile))){thought={parentId:s.id,text:'',at:now(),streaming:false};subagentThoughts.set(key,thought);if(subagentThoughts.size>256)subagentThoughts.delete(subagentThoughts.keys().next().value);}
    thought.file=next.sessionFile||thought.file;thought.active=/run|pend|start|queue/i.test(next.status);if(!thought.active)thought.streaming=false;
   }}
  if(f.type==='subagent_event'){const p=f.payload||{},e=p.event;const thought=subagentThoughts.get(s.id+':'+p.id);
   if(thought&&e?.message?.role==='assistant'&&['message_start','message_update','message_end'].includes(e.type)){
    if(e.type==='message_start'||!thought.id)thought.id='sub-think-'+randomUUID();
    thought.text=thinkingText(e.message.content).slice(-40000);thought.at=now();thought.sourceTimestamp=e.message.timestamp;thought.streaming=e.type!=='message_end';
   }}
  if(f.type==='extension_ui_request'&&f.id){
   if(f.method==='cancel')s.uiRequests=(s.uiRequests||[]).filter(q=>q.id!==f.targetId);
   // A component shown through ctx.ui.custom (an extension's panel, the bash tool's `pty: true` terminal): repainted under one id until withdrawn.
   else if(f.method==='custom'){const lines=Array.isArray(f.lines)?f.lines.slice(-80).map(l=>String(l).slice(0,4000)):[];const prev=s.uiRequests?.find(q=>q.id===f.id);if(prev)prev.lines=lines;else{const q={id:f.id,method:'custom',title:'Interactive panel',lines};(s.uiRequests??=[]).push(q);attention(s,'question',q.title);}}
   else if(f.method==='ask'){
    const questions=Array.isArray(f.questions)?f.questions.map(askQuestion):[];
    if(questions.length&&!questions.includes(null)){const q={id:f.id,method:'ask',title:questions.length>1?`${questions.length} questions`:questions[0].question,questions};(s.uiRequests??=[]).push(q);attention(s,'question',q.title);}
    else{try{runners.get(s.id)?.answer(f.id,{cancelled:true});}catch{}}
   }else if(['select','confirm','input','editor'].includes(f.method)){
    const approval=approvalPrompt(f);
    if(approval&&s.autoApprove)void autoApprove(s,runners.get(s.id),f.id,approval).catch(e=>notice(s,'error',`Auto-approve failed: ${e.message}`));
    else{
     const q={id:f.id,method:f.method,title:String(f.title||'Question').slice(0,500)};
     if(f.method==='select'){q.options=Array.isArray(f.options)?f.options.filter(x=>typeof x==='string').slice(0,100):[];q.optionDetails=Array.isArray(f.optionDetails)?f.optionDetails.slice(0,q.options.length).map(x=>({description:String(x?.description||'').slice(0,500)})):[];q.checked=Array.isArray(f.checkedIndices)?f.checkedIndices.filter(i=>Number.isInteger(i)&&i>=0&&i<q.options.length):[];
      // Options listed but not choosable (/login's unavailable providers).
      const off=Array.isArray(f.disabledIndices)?f.disabledIndices.filter(i=>Number.isInteger(i)&&i>=0&&i<q.options.length):[];if(off.length)q.disabled=off;}
     if(f.method==='confirm')q.message=String(f.message||'').slice(0,2000);
     if(f.method==='input'){q.placeholder=String(f.placeholder||'').slice(0,500);if(f.secret===true)q.secret=true;}
     // Cut short, the text would be saved cut short: a longer one is not shown at all.
     if(f.method==='editor'){q.prefill=String(f.prefill||'');if(q.prefill.length>EDITOR_MAX){try{runners.get(s.id)?.answer(f.id,{cancelled:true});}catch{}notice(s,'error',`“${q.title}” holds over ${EDITOR_MAX.toLocaleString('en-US')} characters, too much to edit here; it was left unchanged.`);return;}}
     // Kept so turning auto-approve on later can answer it; decided here from the untruncated title.
     if(approval)q._approval=approval;
     (s.uiRequests??=[]).push(q);attention(s,'question',q.title);
    }
   }else if(f.method==='notify')notice(s,f.notifyType,f.message);
   else if(f.method==='setStatus'){s._status??={};const key=String(f.statusKey||'').slice(0,80);if(f.statusText)s._status[key]=String(f.statusText).slice(0,300);else delete s._status[key];}
   // collab-qr (collab-host.mjs) is a QR code: cut short it would not scan, and the largest one (version 40) needs 94 lines.
   else if(f.method==='setWidget'){
    s._widgets??={};const key=String(f.widgetKey||'').slice(0,80);
    if(Array.isArray(f.widgetLines)&&f.widgetLines.length)s._widgets[key]=f.widgetLines.slice(0,key==='collab-qr'?100:40).map(l=>String(l).slice(0,500));else delete s._widgets[key];
    if(key==='live'){
     if(!s._widgets.live)delete s._live;
     else if(f.widgetLive){
      const {id,phase,muted,microphone,speaker,remote,ready}=f.widgetLive,prev=s._live?.id===id?s._live:undefined;
      s._live={id,phase,muted,microphone,speaker,remote,ready,input:muted?0:prev?.input??0,output:prev?.output??0};
      if(s._loginNeeded?.live)delete s._loginNeeded;
     }
    }
   }
   else if(f.method==='set_editor_text')s._editorText={id:f.id,text:String(f.text??'').slice(0,200000)};
   // Login flows: the browser can't be opened for the user without a click, so the dashboard shows the link.
   else if(f.method==='open_url'){const url=[f.launchUrl,f.url].find(u=>typeof u==='string'&&/^https?:\/\//i.test(u));if(url)s._openUrl={id:f.id,url:url.slice(0,4000),instructions:String(f.instructions||'').slice(0,1000)};}
   else if(f.method!=='setTitle'){try{runners.get(s.id)?.answer(f.id,{cancelled:true});}catch{}}
  }
  // A task tool repeats the same progress line while its subagents work: an update that changed nothing is neutral (below).
  let neutral=false;
  if(f.type==='tool_execution_update'){const msg=s.messages.find(m=>m.id==='tool-'+f.toolCallId);const out=contentText(f.partialResult?.content);neutral=true;if(msg?.tool?.status==='running'){if(out){const r=out.length>8000?'…'+out.slice(-8000):out;if(r!==msg.tool.result){msg.tool.result=r;neutral=false;}}const images=toolImages(f.partialResult?.content);if(images.length){msg.tool.images=stashImages(images);neutral=false;}}}
  if(f.type==='extension_error')notice(s,'error',`Extension ${path.basename(String(f.extensionPath||'extension'))} failed${f.event?` in ${f.event}`:''}: ${f.error}`);
  if(f.type==='notice'&&f.kind==='live-login'&&!s._loginNeeded)s._loginNeeded={provider:'openai-codex',name:'OpenAI Codex',live:true};
  if(f.type==='notice')notice(s,f.level,f.source?`${f.source}: ${f.message}`:f.message,{chat:f.chat!==false,kind:f.kind});
  // A hosted command replaced the transcript outside a command (a collab room ended or resynced): show it as OMP has it.
  if(f.type==='session_replaced')void lock(s.id,async()=>{const runner=runners.get(s.id);if(!runner?.alive)return;await reload(s,runner);if(f.note)append(s,'system',String(f.note).slice(0,2000));scheduleSave(s);}).catch(e=>notice(s,'error',`Could not reload the session: ${e.message}`));
  if(f.type==='loop_state'){const v=loopView(f.loop);if(v)s._loop=v;else delete s._loop;}
  // Prompts waiting for their time (/schedule, schedule.mjs); one OMP sends starts its turn with a message of the user's.
  if(f.type==='schedule_state')ctx.scheduleChanged(s,f.prompts);
  if(f.type==='scheduled_prompt'&&typeof f.text==='string'){delete s._streamId;delete s._thinkId;const own=splitPdfRefs(f.text),msg=append(s,'user',attachedText(own.text,false,own.pdfs));if(msg&&typeof f.timestamp==='number')msg.ompAt=f.timestamp;}
  // /move: OMP now works in another folder, with its session file in OMP's own store for it.
  if(f.type==='session_moved'&&typeof f.cwd==='string'){
   s.cwd=f.cwd;s.native=true;if(typeof f.sessionFile==='string')s.sessionFile=f.sessionFile;
   void ctx.ensureProject(f.cwd).then(p=>{if(s.cwd!==f.cwd)return;s.projectId=p.id;s.branch=p.branch;return persist(s);}).catch(e=>notice(s,'error',`The session moved, but its folder could not be added as a project: ${e.message}`));
  }
  // /loop re-sends its prompt as the next user message; loop.mode = reset first started a fresh (empty) OMP session.
  if(f.type==='loop_iteration'&&typeof f.text==='string'){
   if(f.fresh){s.messages=[];delete s.promptTrimmed;s.todos=[];s.subagentList=[];delete s.contextTokens;delete s.contextPercent;delete s._entryCursor;append(s,'system',String(f.note||'').slice(0,2000));const runner=runners.get(s.id);if(runner?.alive)void refresh(s,runner);}
   delete s._streamId;delete s._thinkId;const msg=append(s,'user',f.text);if(msg){s._promptMsg=msg.id;if(typeof f.id==='string')s._promptId=f.id;}
  }
  // A hosted command still working after its run returned (/cleanse, /omfg): the dashboard offers Stop for it.
  if(f.type==='command_run'){const key=String(f.key||'').slice(0,80);s._commandRuns??={};if(f.active)s._commandRuns[key]=String(f.label||key).slice(0,200);else delete s._commandRuns[key];}
  // /login (login-host.mjs, for the typed command and the ⋯ menu alike): its progress for every client, then its outcome.
  if(f.type==='login_state'){const v=loginView(f.login);if(v)s._login=v;else delete s._login;}
  if(f.type==='login_end'){
   delete s._login;delete s._openUrl;
   const text=String(f.text||'').slice(0,2000);if(text)notice(s,f.ok?'info':f.cancelled?'info':'error',text);
   if(f.ok){if(s._loginNeeded&&s._loginNeeded.provider===f.provider)delete s._loginNeeded;ctx.accountsChanged?.();}
  }
  if(f.type==='accounts_changed')ctx.accountsChanged?.();
  // OMP took the failure over: a lost connection it retries is not resent by the companion as well.
  if(f.type==='auto_retry_start'&&s.status!=='paused'&&s.status!=='done'&&!retryStopped(s)){s.status='running';s.error=undefined;delete s._connectionLost;s._retry={attempt:f.attempt,maxAttempts:f.maxAttempts,delayMs:f.delayMs,error:String(f.errorMessage||'').slice(0,1000),at:now()};}
  if(f.type==='auto_retry_end'){if(f.success)delete s._retry;else retriesStopped(s,f.attempt,f.finalError);}
  if(f.type==='retry_fallback_applied')append(s,'system',`Switched from ${f.from} to fallback model ${f.to}${f.reason?` (${f.reason})`:''}.`);
  if(f.type==='model_changed'){const runner=runners.get(s.id);if(runner)void refresh(s,runner);}
  if(f.type==='thinking_level_changed'&&f.thinkingLevel)s.thinking=f.thinkingLevel;
  if(f.type==='ttsr_triggered'&&Array.isArray(f.rules)&&f.rules.length)append(s,'system',`Rule applied: ${f.rules.map(r=>r?.name||r?.id||'rule').join(', ')}`);
  if(f.type==='irc_message'){const v=contentText(f.message?.content);if(v)append(s,'system',v);}
  if(f.type==='todo_auto_clear')s.todos=[];
  if(f.type==='goal_updated')s.goal=goalView(f.goal);
  if(f.type==='plan_mode_changed'){s.planMode=f.planMode;s._planSupported=true;}
  if(f.type==='plan_review')s._planReview=f.proposal;
  if(f.type==='plan_review_clear'&&s._planReview?.id===f.proposalId)delete s._planReview;
  // A Claude Code session has no /btw (an OMP side question).
  if(f.type==='available_commands_update'&&Array.isArray(f.commands))commands.set(s.id,engineFor(s).announced(slashList(f.commands)));
  // A prompt OMP accepted and then failed (say, the provider rejected it).
  if(f.type==='prompt_error'&&f.id===s._promptId){void ctx.finishTurn(s);s.error=f.error;s.status='error';ctx.crossEngine?.onFailure(s);attention(s,'error',s.error);delete s._interrupt;offerLogin(s,f.error,s.provider);}
  // Streaming deltas, tool output and the like arrive many times a second: batched lazily unless the status moved.
  // Frames that cannot change the transcript save workspace metadata only (updatedAt, lastActivityAt, subagentList; _status,
  // _widgets and uiRequests are not saved), so a parent waiting on its streaming subagents doesn't re-serialize its
  // transcript (megabytes) every 5 s to find it unchanged. A handler here that starts changing s.messages leaves the list.
  if(NEUTRAL.has(f.type)||(f.type==='message_update'&&!['thinking_delta','text_delta'].includes(f.assistantMessageEvent?.type))||(f.type==='extension_ui_request'&&NEUTRAL_UI.has(f.method)))neutral=true;
  scheduleSave(neutral?[]:s,s.status===status);
 }
 // What /login reports while it runs (login_state), kept to its known fields: a link's instructions and OMP's progress.
 function loginView(v){
  if(!v||typeof v!=='object')return undefined;
  const str=(x,n)=>typeof x==='string'&&x?x.slice(0,n):undefined;
  return Object.fromEntries(Object.entries({provider:str(v.provider,100),name:str(v.name,120),phase:str(v.phase,20),message:str(v.message,1000),instructions:str(v.instructions,1000),progress:str(v.progress,500)}).filter(([,x])=>x!==undefined));
 }
 // A turn that failed because its provider is not signed in, or its sign-in expired or was revoked: the dashboard offers
 // "Log in to <provider>", which runs /login's flow for it. Only providers OMP can sign in to (its login list) get it.
 const AUTH_FAILURE=/No API key found|not (?:logged|signed) in|(?:log|sign) ?in again|re-?(?:login|authenticate)|(?:run|use) \/login|signed out automatically|authentication (?:failed|required|error)|unauthori[sz]ed|\b401\b|invalid[_ ]grant|(?:token|credentials?|login|session) (?:has |have )?(?:expired|been revoked)|expired (?:oauth )?(?:token|credentials?)|refresh token/i;
 function offerLogin(s,message,provider){
  if(!engineFor(s).capabilities.providerLogin)return;
  const text=String(message||'');if(!AUTH_FAILURE.test(text))return;
  const named=text.match(/No API key found for "?([\w.-]+)"?/i)?.[1]||provider,runner=runners.get(s.id);
  if(!named||!runner?.alive||typeof runner.loginProviders!=='function')return;
  void Promise.resolve(runner.loginProviders()).then(r=>{
   const p=(Array.isArray(r?.providers)?r.providers:[]).find(p=>p.id===named||p.store===named);
   if(p&&p.available!==false&&s.status==='error'){s._loginNeeded={provider:String(p.id),name:String(p.name||p.id)};scheduleSave([]);}
  }).catch(()=>{});
 }
 // OMP's tool-approval dialogs: select('Allow tool: …',['Approve','Deny']) from its tool wrapper and eval preludes, and the
 // computer tool's foreground-control confirm. Prompts listing provider safety checks always go to the user: OMP lets no
 // setting bypass them. Returns the reply Approve/Yes sends and the text recorded in the chat; undefined for anything else.
 function approvalPrompt(f){
  const title=String(f.title||'');
  if(f.method==='select'&&title.startsWith('Allow tool: ')&&!title.includes('\nProvider safety checks:\n')&&Array.isArray(f.options)&&f.options.length===2&&f.options[0]==='Approve'&&f.options[1]==='Deny')return {reply:{value:'Approve'},text:title};
  if(f.method==='confirm'&&title==='Allow foreground computer control?')return {reply:{confirmed:true},text:`${title}\n${String(f.message||'')}`};
 }
 // Removed from the pending list before replying, so a concurrent answer can't reply to the same dialog twice.
 async function autoApprove(s,runner,id,approval){
  s.uiRequests=(s.uiRequests||[]).filter(q=>q.id!==id);
  await runner.answer(id,approval.reply);
  append(s,'system',`Auto-approved: ${approval.text.slice(0,4000)}`);scheduleSave(s);
 }
 // Whether OMP can resume the session file: it exists and holds at least the header OMP writes first. A new session's
// file is materialized only by its first stored turn, so an absent (or 0-byte) file means OMP has nothing to resume.
// Any other stat failure (permissions, a lock) is OMP's to report: the path is kept so the file is never abandoned here.
const resumableFile=file=>fs.stat(file).then(st=>st.isFile()&&st.size>0,e=>e.code!=='ENOENT'&&e.code!=='ENOTDIR');
// What the session shows: turns the panel imported or the user sent. A draft has none.
const hasConversation=s=>(s.messages||[]).some(m=>m.role==='user'||m.role==='assistant');
 // What the companion does with a runner's events and its end; runner(): the runner itself (a session taken over from the
 // last companion gets the same, session-handover.mjs). One left behind in an outdated host was idle and keeps its status.
 const hooks=(s,runner)=>({onEvent:f=>{if(!ctx.closing&&runners.get(s.id)===runner())event(s,f);},onExit:(e,stopping)=>{if(runners.get(s.id)!==runner())return;runners.delete(s.id);commands.delete(s.id);for(const k of ['_streamId','_thinkId','_interrupt','_compacting','_retry','_openUrl','_login','_status','_widgets','_live','_commandRuns','_editorText','_task','_bash','_planReview','_planSupported','_goalSupported','_goalAvailable','_unhosted','_thinkingLevels','_slow','_cacheWarming','_btw','_loop','_eventTask','_configWarnings','uiRequests'])delete s[k];dropSteers(s);
    // Its scheduled prompts outlive it: shown still, and the session is opened again when one is due.
    ctx.showSchedule(s);ctx.armSchedule(s,ctx.scheduleRetryMs);
    // What this OMP wrote is in the panel already: only a later change to the file (a terminal) is read again.
    if(s.sessionFile){const file=s.sessionFile;s._fileMark=fs.stat(file).then(st=>{if(!runners.get(s.id)?.alive&&s.sessionFile===file)s.fileSeen={size:st.size,mtime:st.mtimeMs};},()=>{});}
    // Its subagents ran in this OMP: none is at work any more (a restart revives the ones it parked; see resumeAfterRestart).
    for(const a of s.subagentList||[])if(/run|pend|start|queue/i.test(a.status))a.status='stopped';
    // Stopped on purpose (Remove, a restart to apply launch options): working sessions pause, a done or failed one keeps its status and error.
    // A crash the turn already reported (its error card and ping, failed()) is not reported a second time.
    if(!ctx.closing&&!ctx.pausing){void ctx.finishTurn(s);finishWork(s);const kept=stopping&&(['done','error'].includes(s.status)||runner().outdated),shown=s.status==='error'&&s.error===e.message;s.status=kept?s.status:stopping?'paused':'error';if(!kept)s.error=stopping?undefined:e.message;if(!stopping&&!shown)attention(s,'error',e.message);void persist(s);}}});
 async function start(s){
  // A deleted session's worktree or folder copy (workspaces.mjs deleteWorktree) is gone or being removed, and a deleted
  // conversation (deleteConversation) is gone or being deleted: nothing starts for either.
  if(s.worktreeRemoved)throw error('This session was deleted with its worktree or folder copy.',410);
  if(s.deleted||s._deleting)throw error('This session was deleted.',410);
  if(runners.get(s.id)?.alive)return runners.get(s.id);
  // A folder copy still being made, or one that failed, has no folder to start in (workspaces.mjs startCopy).
  if(s.copying)throw error('Wait for the folder copy to finish.',409);
  if(s.copyFailed)throw error(s.copyFailed,409);
  if(s.setup&&!['ready','skipped'].includes(s.setup.status))throw error('Finish worktree setup first.',409);
  if(launches.has(s.id))return launches.get(s.id);
  const promise=(async()=>{
   for(const [key,thought] of subagentThoughts)if(thought.parentId===s.id)subagentThoughts.delete(key);
   // OMP materializes a new session's file only when it first writes to it (its first stored turn): until then the path
   // state reports is allocated but leads nowhere. Resuming it fails with OMP's `Session "<file>" not found.`, which a
   // draft session could not recover from: every later send retried the same missing file. A runner restarted in that
   // window (an idle model, launch or advisor switch, a crash, a reopened session) starts a fresh OMP session instead, and
   // Native OMP sessions open in a terminal must not be launched a second time (OMP would fork them into a new
   // continuation file). Wait for the first live scan, follow any newer continuation copy, then refuse if held.
   const engine=engineFor(s),features=engine.capabilities;
   if(engine.id==='omp'&&s.sessionFile){
    await ctx.ompLive?.waitReady?.();
    await syncFromFile(s,{forceContinuation:true}).catch(()=>{});
    const newest=(await resolveSessionContinuation(s.sessionFile).catch(()=>null))?.file;
    if(ctx.ompLive?.terminalHolds(s.sessionFile)||(newest&&ctx.ompLive?.terminalHolds(newest)))throw error('This session is open in OMP in a terminal. Take it over to write here.',409);
   }
   if(s.sessionFile&&!await resumableFile(s.sessionFile)){
    if(hasConversation(s))notice(s,'warning','OMP no longer has this session on disk; it continues in a new one. Its earlier turns stay in this panel.');
    delete s.sessionFile;delete s.fileSeen;
   }
   const fileTitle=s.sessionFile?(await readSessionHead(s.sessionFile).catch(()=>null))?.title||'':'';
   const sessionDir=path.join(dataDir,'sessions',s.id);if(!s.native)await fs.mkdir(sessionDir,{recursive:true,mode:0o700});
   // Native sessions live in OMP's own session store, so they also appear in `omp --resume` and in the recent list.
   // The Antigravity CLI profile (launch.mjs: its own prompt and tool set) follows the model this run starts with; a model
   // switch elsewhere keeps it in step (session-command set_model), since OMP fixes prompt and tools when it starts.
   const sel=s.modelSelector||(s.provider&&s.model&&s.model!=='OMP default'?`${s.provider}/${s.model}`:'');
   const agy=agySessionArgs(sel,s.launch);s._agy=agy.length>0;
   // The session's own model goes on the command line, not only through setModel after ready: OMP would otherwise open on its
   // default (modelRoles.default, Claude in many setups), and a helper request in that window would go there. A native
   // session resumed without a selector keeps the model its file recorded.
   const model=sel&&(s.modelSelector||!s.native)?sel:'';
   const pick=[...(model?['--model',model]:[]),...(s.thinkingChoice?['--thinking',s.thinkingChoice]:[]),...launchArgs(isCopy(s)?{...s.launch,appendSystemPrompt:[copyPrompt(s),s.launch?.appendSystemPrompt].filter(Boolean).join('\n\n')}:s.launch,!hasPrompt(s)),...agy];
   const args=s.native?[...(s.sessionFile?['--resume',s.sessionFile]:[]),...pick]:['--session-dir',sessionDir,'--continue',...pick];
   // Deleted while this start read the session file.
   if(s.worktreeRemoved)throw error('This session was deleted with its worktree or folder copy.',410);
   if(s.deleted||s._deleting)throw error('This session was deleted.',410);
  // engine and features resolved above before the terminal-hold guard.
  const runner=hosts.get(engine).start({cwd:s.cwd,args,s,first:!hasPrompt(s),...hooks(s,()=>runner)});
   runners.set(s.id,runner);
   // The panel's title is given to OMP only when the file has none or the user renamed the session in the panel: a title
   // OMP gave it, or one renamed in a terminal, is the session's own (it was sent back as a user rename on every start).
  try{await runner.ready;if(ctx.budget.blocked())await runner.setBudgetBlocked?.(true);if((features.rename||features.renameOnRequest&&s.renamed)&&!s.autoTitle&&s.title&&s.title!==fileTitle&&(s.renamed||!fileTitle))await runner.setSessionName?.(s.title);
   // The advisor the user chose while no OMP ran (a quick-start or resume option): applied before the first prompt, so its
   // first review is on the model it should use. A local command: it asks no model.
   if(features.advisor&&s.advisorChoice){s._silentAdvisorUntil=Date.now()+5000;await runner.prompt({message:`/advisor ${s.advisorChoice}`}).then(()=>{delete s.advisorChoice;}).catch(e=>notice(s,'warning',`Advisor: ${e.message}`));}
   // Per-session toggles live in the OMP session, so a restarted runner gets them back.
   if(features.preferences)for(const [key,value] of Object.entries(s.prefs||{}))await runner.setPref(key,value).catch(e=>notice(s,'warning',e.message));
   await refresh(s,runner);return runner;}catch(e){runners.delete(s.id);runner.kill();
    // OMP could not open the session at all. With nothing to keep there is nothing to resume: the path is dropped so the
    // user's next send starts a fresh session instead of failing on the same one forever. A session with turns keeps it,
    // and its error, rather than silently continuing on a new thread.
    if(!hasConversation(s)){delete s.sessionFile;delete s.fileSeen;}
    throw e;}
  })();launches.set(s.id,promise);try{return await promise;}finally{launches.delete(s.id);}
 }
 // The status reply can arrive after the prompt resolves, so stay silent until it shows up (or a few seconds pass).
 async function advisorStatus(s,runner){s._silentAdvisorUntil=Date.now()+5000;try{await runner.prompt({message:'/advisor status'});}catch{s._silentAdvisorUntil=0;}}
// The session's automatic title: OMP's RPC mode never titles a session, so the companion asks with /rename once the user's
// own prompt is in OMP's conversation. Its title model is OMP's tiny/smol role (the session's model when neither is
// configured). It is never asked of an assistant message that arrived on its own (an imported or terminal turn, a collab
// mirror, a helper), and never before the user has sent anything: opening a session runs no model request.
function titleSession(s,runner){
 if(!s.autoTitle||!runner?.alive||ctx.budget.blocked())return;
 // Claude Code titles nothing over stream-json: its session is named after the user's first prompt.
 if(engineFor(s).capabilities.panelTitle){const m=s.messages?.find(x=>x.role==='user'&&x.text&&!/^\/\S/.test(x.text));const t=m&&cleanTitle(m.text).slice(0,80);if(t){s.title=t;delete s.autoTitle;}return;}
 // /rename names the conversation OMP holds, and OMP admits a prompt before its message joins that conversation (prewalk
 // and other setup run in between): asked at admission, the first prompt's /rename finds nothing to name and answers
 // "Could not generate a session title". So the request waits for the prompt's user message to land (event()).
 if(s._promptLanded!==s._promptId){s._titleWanted=s._promptId;return;}
 delete s._titleWanted;
 // A /rename still in flight answers for this prompt too (a new run's agent_start lifts the deadline first).
 if(s._titling>Date.now())return;
 // _titling is a deadline: a /rename cancelled by Stop prints nothing, so the flag must lapse on its own. _titleChat covers
 // the command text too, which can land after that deadline (see event()).
 s._titling=Date.now()+60000;s._titleChat=Date.now()+120000;
 runner.prompt({message:'/rename'}).catch(e=>{delete s._titling;notice(s,'warning',`Automatic title: ${e.message}`);});
}
 async function refresh(s,runner){const promptId=s._promptId,run=s._run;try{const state=await runner.state();
  if(state){s.tps=typeof state.tokensPerSecond==='number'?state.tokensPerSecond:undefined;s.fast={enabled:!!state.fastModeEnabled,active:!!state.fastModeActive};if(typeof state.autoCompactionEnabled==='boolean')s.autoCompaction=state.autoCompactionEnabled;s.modes={steering:state.steeringMode,...(state.followUpMode?{followUp:state.followUpMode}:{}),interrupt:state.interruptMode};}
  if(state){s._planSupported=typeof state.planMode?.enabled==='boolean';if(s._planSupported)s.planMode=state.planMode;else delete s.planMode;if(state.planReview)s._planReview=state.planReview;else delete s._planReview;}
  if(state){s._goalSupported=Object.hasOwn(state,'goalMode');s._goalAvailable=state.goalMode?.available===true;s.goal=goalView(state.goalMode?.goal);s._skillImages=state.skillImages===true;s._unhosted=Array.isArray(state.unhostedCommands)?state.unhostedCommands:[];const loop=loopView(state.loop);if(loop)s._loop=loop;else delete s._loop;}
  // The live model's reasoning levels and its /slow and cache-warming state (OMP's get_state fields).
  if(state){s._thinkingLevels=Array.isArray(state.thinkingLevels)?state.thinkingLevels.filter(l=>typeof l==='string').slice(0,20):undefined;s._slow=typeof state.slowModeSupported==='boolean'?{supported:state.slowModeSupported,enabled:!!state.slowModeEnabled,scope:state.slowModeScope||null}:undefined;s._cacheWarming=['off','streaming','idle'].includes(state.cacheWarming)?state.cacheWarming:undefined;}
  // Native quiescence is authoritative; unrelated events must not keep an idle run working.
  if(state?.isSettled===true&&state.isCompacting!==true&&s.status==='running')settle(s,promptId,run);
  // Likewise a streaming OMP is working whatever s.status says: a run reported aborted or failed can keep going
  // (e.g. Stop & send's own prompt_result reporting the interrupted run), and OMP rejects prompts while it streams.
  if(state?.isStreaming===true&&!['running','queued','done'].includes(s.status)){startWork(s);s.status='running';s.error=undefined;delete s._settled;}
  if(state?.isSettled===true&&engineFor(s).capabilities.advisor&&!s._advisorChecked&&s.status!=='running'){s._advisorChecked=true;await advisorStatus(s,runner);}if(state?.model&&typeof state.model==='object'){s.model=state.model.id;s.provider=state.model.provider;}if(state?.thinkingLevel)s.thinking=state.thinkingLevel;if(typeof state?.isCompacting==='boolean')s._compacting=state.isCompacting;if(Array.isArray(state?.todoPhases))s.todos=state.todoPhases;if(state?.sessionFile)s.sessionFile=state.sessionFile;const cu=state?.contextUsage;if(typeof cu?.percent==='number')s.contextPercent=cu.percent;if(typeof cu?.tokens==='number')s.contextTokens=cu.tokens;if(typeof cu?.contextWindow==='number')s.contextWindow=cu.contextWindow;if(typeof runner.subagents==='function'){const subs=await runner.subagents();const list=Array.isArray(subs?.subagents)?subs.subagents:[];s.subagentList=list.map(subagentView);}
  if(Array.isArray(state?.configWarnings))configWarnings(s,state.configWarnings);
  // The header's total adds what the subagents cost (history.mjs refreshSubagentCost).
  ctx.refreshSubagentCost?.(s);
  if(state?.isSettled===true&&s.messages?.some(m=>m.ompAt)){await bindEntries(s,runner);scheduleSave(s,true);}
  if(state?.isSettled===true&&engineFor(s).capabilities.transcriptEntries&&needsBackfill(s))await backfillEntries(s,async()=>{const r=await runner.entries();return {entries:r?.entries,leafId:r?.leafId};});}catch{}}
 // A prompt recorded without OMP's entry ID: sent before the companion bound prompts, or a binding that failed.
 // Slash commands and steers OMP hasn't read are not session entries; nor are collab prompts (custom entries, `from`).
 const unbound=m=>m.role==='user'&&!m.entryId&&!m.ompAt&&!m.steer&&!m.from&&!/^\/\S/.test(m.text);
 const needsBackfill=s=>!s._backfilled&&!s._promptMsg&&!['running','queued'].includes(s.status)&&!!s.messages?.some(unbound);
 // Such prompts can't be matched to OMP's entries by anything but their text, so the transcript is rebuilt from OMP's own
 // entries on its active path instead (once per companion run), which carry every prompt's entry ID. The companion's notes
 // are kept in time order. read() gives OMP's entries and leaf: from the live runner, or the session file when none runs.
async function backfillEntries(s,read){
 s._backfilled=true;const before=s.messages;
 const r=await read().catch(()=>null);
 if(adoptEntries(s,before,r)===null)s._backfilled=false;
}
// OMP's entries on its active path (read() of backfillEntries) as the transcript, the companion's notes kept in time order.
// False, changing nothing, when they hold none of OMP's prompts; null when the transcript changed meanwhile (try later).
function adoptEntries(s,before,r){
 // A message sent (or any transcript change) while reading wins. Try again later.
 if(s.messages!==before||['running','queued'].includes(s.status))return null;
 if(!r)return null;
 const path=activeOmpPath(r);
 if(path.historyIncomplete){
  if(!s.historyIncomplete){s.historyIncomplete=true;scheduleSave(s);}
  return false;
 }
 const info={},rebuilt=entryMessages(path.entries,Infinity,stashImages,info,r.cwd);
 if(!rebuilt.some(m=>m.entryId)&&!path.entries.some(e=>e.type==='reset_boundary'))return false;
 delete s.historyIncomplete;
 const ids=new Set(rebuilt.map(m=>m.id));
 const t=m=>new Date(m.at).getTime()||0;
 // The rebuild is the same conversation: a prompt cut from it (or from the old transcript) still counts.
 if(info.promptTrimmed)s.promptTrimmed=true;
 s.messages=capMessages(s,[...rebuilt,...(before||[]).filter(m=>m.role==='system'&&!ids.has(m.id))].sort((a,b)=>t(a)-t(b)));delete s._entryCursor;scheduleSave(s);
 return true;
}
// The transcript after a move inside the session tree: OMP's active path from the running OMP alone (its file's last entry
// may be on the branch left), without the branch it left or the notes that belonged to it.
async function showPath(s,runner){
 const path=activeOmpPath(await runner.entries());
 if(path.historyIncomplete){s.historyIncomplete=true;scheduleSave(s);return;}
 const info={};s.messages=entryMessages(path.entries,Infinity,stashImages,info);
 delete s.historyIncomplete;
 if(info.promptTrimmed)s.promptTrimmed=true;else delete s.promptTrimmed;
 s._backfilled=true;delete s._streamId;delete s._thinkId;delete s._promptMsg;delete s._entryCursor;
 await refresh(s,runner);
}
// Whether the file (or a newer continuationOf copy in the same folder) moved since the companion last ran or read it.
const CONT_CHECK_MS=5000;
async function fileChange(s,{forceContinuation=false}={}){
 const file=s.sessionFile;if(!file||runners.get(s.id)?.alive||['running','queued'].includes(s.status))return false;
 await s._fileMark;let st;try{st=await fs.stat(file);}catch{return false;}
 const seen=s.fileSeen,selfMoved=seen?seen.size!==st.size||seen.mtime!==st.mtimeMs:st.mtimeMs>(Date.parse(s.updatedAt)||0)+5000;
 if(!seen&&!selfMoved)s.fileSeen={size:st.size,mtime:st.mtimeMs};
 if(forceContinuation||!s._contCheckedAt||Date.now()-s._contCheckedAt>=CONT_CHECK_MS){
  const cont=await resolveSessionContinuation(file).catch(()=>null);
  if(cont?.file&&!samePath(cont.file,file)){
   const cst=await fs.stat(cont.file).catch(()=>null);
   if(cst?.isFile())return {file:cont.file,from:file,st:cst};
  }
  s._contCheckedAt=Date.now();
 }
 return selfMoved?{file,from:file,st}:false;
}
async function fileMoved(s){const change=await fileChange(s);return change?change.st:false;}
// A session whose transcript file was damaged (store.mjs) gets its messages back from OMP's own session file.
async function restoreTranscript(s){
 if(!s.sessionFile||!engineFor(s).capabilities.transcriptEntries||runners.get(s.id)?.alive)return;
 const before=s.messages;
 if(adoptEntries(s,before,await fileEntries(s.sessionFile))===true)append(s,'system',"Its messages were read again from OMP's own session file.");
}
// A session the panel holds can be continued in a terminal (`omp --resume <file>`) while the companion runs no OMP on it:
// the file (or a newer continuationOf copy created when OMP refused to mix entries from two processes) then holds turns,
// a title and a model the panel never saw. Read again whenever the file moved since the companion last ran or read it
// (s.fileSeen; for a session saved before that was kept, since its last activity). A title renamed in the panel
// (s.renamed) stays. Callers hold the session's lock or are start(), which runs under it.
async function syncFromFile(s,opts){
 const change=await fileChange(s,opts);if(!change)return false;
 const {file,from,st}=change,switched=!samePath(file,from),mark={size:st.size,mtime:st.mtimeMs};
 let head;try{head=await readSessionHead(file);}catch{return false;}
 const before=s.messages,r=await fileEntries(file).catch(()=>null);
 if(runners.get(s.id)?.alive)return false;
 const adopted=adoptEntries(s,before,r);
 if(adopted===null||(switched&&adopted!==true))return false;
 if(switched){s.sessionFile=file;append(s,'system',`Synced from ${path.basename(file)}, which has newer turns of this session than ${path.basename(from)}.`);}
 if(head.title&&!s.renamed){s.title=head.title.slice(0,120);delete s.autoTitle;}
 if(!s.modelSelector&&head.model?.includes('/')){const i=head.model.indexOf('/');s.provider=head.model.slice(0,i);s.model=head.model.slice(i+1);}
 if(!s.thinkingChoice&&head.thinking)s.thinking=head.thinking;
 const tokens=await lastContext(file).catch(()=>undefined);if(tokens!==undefined)s.contextTokens=tokens;
 const at=new Date(Date.parse(head.updatedAt)||st.mtimeMs).toISOString();if(!(s.updatedAt>=at))s.updatedAt=at;
 s.fileSeen=mark;s._contCheckedAt=Date.now();scheduleSave(s);if(switched)ctx.ompLive?.markPanel?.();return true;
}
 const fileEntries=readOmpEntries;
 // Gives prompts typed in this panel their OMP entry ID once OMP has stored them (it is settled), matched by the exact
 // timestamp OMP echoed in message_start. Reads only entries newer than the last pass; one attempt per message.
 async function bindEntries(s,runner){
  let r;try{r=await runner.entries(s._entryCursor);}
  catch{if(s._entryCursor){delete s._entryCursor;return bindEntries(s,runner);}for(const m of s.messages)delete m.ompAt;return;}
  const entries=Array.isArray(r?.entries)?r.entries:[];if(entries.length)s._entryCursor=String(entries.at(-1).id);
  const byTime=new Map();for(const e of entries){const p=entryPrompt(e),t=e.message?.timestamp;if(p&&typeof t==='number')byTime.set(t,byTime.has(t)?null:p.entryId);}
  for(const m of s.messages)if(m.ompAt){const id=byTime.get(m.ompAt);if(id)m.entryId=id;delete m.ompAt;}
 }
 // branch moves OMP to a new session file, and a handoff compacts the transcript; show the session's current transcript
 // instead of the old one. The file comes from
 // get_state directly: refresh() swallows errors, and re-importing the old file would keep the replaced thread on screen.
 async function reload(s,runner){
  const file=(await runner.state().catch(e=>{throw error(`OMP switched sessions but could not report its new session file: ${e.message}`);}))?.sessionFile;
  if(!file)throw error('OMP switched sessions but did not report its new session file.');
  s.sessionFile=file;await refresh(s,runner);
  // OMP writes a new session's file lazily (after its first reply): none yet is an empty transcript. The new
  // transcript replaces the old one, so whether a prompt was trimmed comes from this import alone.
  const info={};
  s.messages=await importMessages(file,Infinity,stashImages,info).catch(e=>{if(e.code==='ENOENT')return [];throw error(`Could not read OMP's new session file: ${e.message}`);});
  if(info.promptTrimmed)s.promptTrimmed=true;else delete s.promptTrimmed;
  if(info.historyIncomplete)s.historyIncomplete=true;else delete s.historyIncomplete;
  delete s._streamId;delete s._thinkId;delete s._promptMsg;delete s._entryCursor;}
 const lock=async(id,fn)=>{const previous=locks.get(id)||Promise.resolve();const next=previous.catch(()=>{}).then(fn);locks.set(id,next);try{return await next;}finally{if(locks.get(id)===next)locks.delete(id);}};
 return {start,hooks,lock,refresh,autoApprove,reload,showPath,advisorStatus,titleSession,needsBackfill,backfillEntries,fileEntries,resumeAfterRestart,restoreTranscript,syncFromFile,fileMoved,retriesStopped,offerLogin};
}

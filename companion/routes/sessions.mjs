// HTTP routes for sessions: dashboard state polls, drafts, starting, resuming, pinning and archiving sessions,
// provider usage, slash commands, and session commands.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { exists, now, error, text, samePath, resolveDir } from '../util.mjs';
import { chatImages } from '../images.mjs';
import { chatPdfs } from '../pdfs.mjs';
import { readSessionHead, lastContext, importMessages, cleanTitle } from '../transcript.mjs';
import { launchOptions, CLAUDE_MODEL_RE, AGY_MODEL_RE, CODEX_MODEL_RE } from '../launch.mjs';
import { CLAUDE_COMMANDS } from '../claude-runner.mjs';
import { AGY_COMMANDS } from '../agy-runner.mjs';
import { CODEX_COMMANDS } from '../codex-runner.mjs';
import { CODEX_EFFORTS } from '../codex-cli.mjs';
import { THINKING } from '../transcript.mjs';
// A terminal OMP has this session file open: the panel must not write to it as well.
export const OMP_TERMINAL_HOLDS='This session is open in OMP in a terminal. Take it over to write here.';
// Opens an OMP session file in the panel: the panel's visible session on that file first (a hidden one, removed from the
// panel, is brought back), with the turns a terminal OMP added since read in (syncFromFile); otherwise a new panel
// session imported from the file. takeover: {pid, cut} after a terminal OMP was closed for it (omp-live.mjs): tool calls
// still running there are marked failed and a note says so.
export async function openOmpInPanel(ctx,file,{model,thinking,advisor,launch:rawLaunch,takeover}={}){
 const {store,lock,command,persist,runners,syncFromFile,ensureProject,createSession,modelChoice,stashImages}=ctx;
 const note=takeover?`Taken over from OMP in a terminal${takeover.pid?` (PID ${takeover.pid})`:''}.${takeover.cut?' A tool call that was still running there was cut off.':''}`:'';
 // A deleted conversation is never brought back, nor a session deleted with its worktree or folder copy (its folder is
 // gone or being removed).
 ctx.refuseDeleted?.({file});
 const onFile=store.sessions.filter(s=>s.sessionFile&&!s.worktreeRemoved&&!s.deleted&&samePath(s.sessionFile,file)),existing=onFile.find(s=>!s.hidden)||onFile[0];
 if(existing){
  existing.hidden=false;
  await lock(existing.id,()=>syncFromFile(existing)).catch(()=>{});
  if(model||thinking)await lock(existing.id,()=>command(existing,{type:'set_model',model,thinking}));
  if(typeof advisor==='boolean'){const choice=advisor?'on':'off';existing.advisor={...existing.advisor,enabled:advisor};if(runners.get(existing.id)?.alive)await lock(existing.id,()=>command(existing,{type:'advisor',action:choice}));else existing.advisorChoice=choice;}
  if(takeover)for(const m of existing.messages||[])if(m.role==='tool'&&m.tool?.status==='running')m.tool={...m.tool,status:'error'};
  if(note)ctx.append(existing,'system',note);
  await persist(existing);return {s:existing,created:false};
 }
 let head;try{head=await readSessionHead(file);}catch{throw error('Session file not found.',404);}
 if(!head.cwd||!await exists(head.cwd))throw error(`The session's working directory no longer exists: ${head.cwd||'unknown'}`);
 const p=await ensureProject(await resolveDir(head.cwd));const title=(head.title||cleanTitle(head.preview)||'Resumed session').slice(0,120);
 // The file as imported: a later change (a terminal OMP) is read again when the session is viewed or started.
 const seen=await fs.stat(file).then(st=>({size:st.size,mtime:st.mtimeMs}),()=>undefined);
 const imported={};let messages=await importMessages(file,Infinity,stashImages,imported).catch(()=>[]);const contextTokens=await lastContext(file).catch(()=>undefined);
 if(takeover)messages=messages.map(m=>m.role==='tool'&&m.tool?.status==='running'?{...m,tool:{...m.tool,status:'error'}}:m);
 messages.push({id:randomUUID(),role:'system',text:note||'Resumed from OMP session history. Avoid prompting it here while the same session is open in a terminal.',at:now()});
 const {selector,thinking:choice}=modelChoice({model,thinking});const launch=await launchOptions(rawLaunch);const s=await createSession(p,{title,native:true,sessionFile:file,messages,selector,thinking:choice,launch});s.contextTokens=contextTokens;if(imported.promptTrimmed)s.promptTrimmed=true;if(seen)s.fileSeen=seen;
 if(!head.title&&!launch?.noTitle)s.autoTitle=true;
 // OMP resumes with the model saved in the transcript; show it until the runner reports its own state.
 if(!selector&&head.model?.includes('/')){const i=head.model.indexOf('/');s.provider=head.model.slice(0,i);s.model=head.model.slice(i+1);}if(!choice&&head.thinking)s.thinking=head.thinking;
 // Applied by the session's first OMP start (runner.mjs), before its first prompt: a resume with no message starts no
 // model work, and the advisor option alone must not start OMP either.
 if(typeof advisor==='boolean'){s.advisorChoice=advisor?'on':'off';s.advisor={...s.advisor,enabled:advisor};}
 await persist(s);
 return {s,created:true};
}
export function sessionRoutes(ctx){
 const {command,start,lock,store,commands,refresh,persist,scheduleSave,runners,autoShutdownView,autoRestartView,instance,canRestart,canAppUpdate,appVersion,stashImages,unread,readTranscript,discoverCommands,needsBackfill,backfillEntries,fileEntries,syncFromFile,fileMoved,providerUsage,modelChoice,sessionFileParam,ensureProject,refreshBranches,createSession,markOverlaps,transcriptDelta,storeDelta,readDraft,saveDraft}=ctx;
// A new session's engine (body.engine: 'omp', the default, 'claude', 'agy' or 'codex').
const engineParam=body=>{const e=body.engine===undefined||body.engine===null||body.engine===''?'omp':body.engine;if(!['omp','claude','agy','codex'].includes(e))throw error('Engine must be omp, claude, agy or codex.');return e;};
const claudeModelParam=body=>{const d=ctx.claudeDefaults?.()||{};const raw=typeof body.model==='string'?body.model.trim().replace(/^anthropic\//,'').replace(/:(off|minimal|low|medium|high|xhigh|max)$/,''):'';if(raw&&!CLAUDE_MODEL_RE.test(raw))throw error('Invalid Claude model: use opus, sonnet, haiku or a full model id.');return raw||d.model||'sonnet';};
const agyModelParam=body=>{const d=ctx.agyDefaults?.()||{};const raw=typeof body.model==='string'?body.model.trim().replace(/^antigravity-cli\//,'').replace(/:(off|minimal|low|medium|high|xhigh|max)$/,''):'';if(raw&&!AGY_MODEL_RE.test(raw))throw error('Invalid Antigravity model.');return raw||d.model||'gemini-4-carbon';};
// '' = Codex's own default model (config.toml, else the account's), which the runner reports once it starts.
const codexModelParam=body=>{const d=ctx.codexDefaults?.()||{};const raw=typeof body.model==='string'?body.model.trim().replace(/^(codex-cli|codex|openai)\//,'').replace(/:(none|off|minimal|low|medium|high|xhigh|max|ultra|persistent)$/,''):'';if(raw&&!CODEX_MODEL_RE.test(raw))throw error('Invalid Codex model.');return raw||d.model||'';};
// Codex's efforts (none … ultra) and the panel's levels (off … max) are both understood (codex-runner.mjs codexEffort).
const codexEffortParam=body=>{const t=typeof body.thinking==='string'?body.thinking.trim():'';if(t&&!CODEX_EFFORTS.includes(t)&&!THINKING.includes(t))throw error('Invalid effort.');return t;};
function useCodex(s,model,thinking){
 const d=ctx.codexDefaults?.()||{};
 s.engine='codex';s.codexModel=model;s.model=model;s.provider='codex-cli';delete s.modelSelector;
 const effort=thinking||d.effort||'';
 if(effort){s.thinkingChoice=effort;s.thinking=effort;}
 if(d.permissionMode&&!s.launch?.approvalMode&&!s.launch?.planYolo)s.codexPermission=d.permissionMode;
 delete s.advisorChoice;
}
function useClaude(s,model,thinking){
 const d=ctx.claudeDefaults?.()||{};
 s.engine='claude';s.claudeModel=model;s.model=model;s.provider='anthropic';delete s.modelSelector;
 if(thinking){s.thinkingChoice=thinking;s.thinking=thinking;}
 if(d.permissionMode&&!s.launch?.approvalMode)s.claudePermission=d.permissionMode;
 delete s.advisorChoice;
}
function useAgy(s,model,thinking){
 const d=ctx.agyDefaults?.()||{};
 s.engine='agy';s.agyModel=model;s.model=model;s.provider='antigravity-cli';delete s.modelSelector;
 const effort=thinking||d.effort||'';
 if(effort){s.thinkingChoice=effort;s.thinking=effort;}
 if(d.permissionMode&&!s.launch?.approvalMode)s.agyPermission=d.permissionMode;
 delete s.advisorChoice;
}
 const archiveOrPin=async({url,body,json})=>{
    const field=url.pathname==='/api/pin'?'pinned':'archived',other=field==='pinned'?'archived':'pinned',on=body[field]!==false;
    const key=typeof body.key==='string'?body.key:'';if(!/^[sf]:./.test(key)||key.length>4096)throw error('Invalid session key.');
    if(key.startsWith('s:')){const s=store.sessions.find(s=>s.id===key.slice(2));if(!s||s.deleted)throw error('Session not found.',404);
     if(field==='archived'&&on&&['running','queued'].includes(s.status))throw error('Stop the session before archiving it.');
     // Archiving a session that is ready for review completes it and stops its OMP process.
     if(field==='archived'&&on&&s.status==='review'){await lock(s.id,()=>command(s,{type:'complete'}));runners.get(s.id)?.kill();}}
    // Pinning and archiving exclude each other: setting one clears the other.
    const set=new Set(store[field]);if(on){set.add(key);store[other]=store[other].filter(k=>k!==key);}else set.delete(key);store[field]=[...set];await persist([]);json({archived:store.archived,pinned:store.pinned});return;
   };
 return {
   // The activity log alone, for clients that show it without the whole store (polls leave it out, and /api/state
   // without ?session also carries every transcript).
   'GET /api/activity':async({json})=>{json({activity:store.activity||[]});return;},
   'GET /api/sessions/:id/messages':async({url,json})=>{
    const id=decodeURIComponent(url.pathname.split('/')[3]),s=store.sessions.find(s=>s.id===id&&!s.deleted);
    if(!s)throw error('Session not found.',404);
    json(ctx.page(s,url.searchParams.get('before'),Math.max(1,Math.min(200,Number(url.searchParams.get('limit'))||80))));
   },
   'GET /api/state':async({req,res,url,send,json,tagged})=>{
    markOverlaps();refreshBranches();
    // Draft texts can be large: polls carry only their timestamps, and the dashboard fetches a changed draft by key.
    const drafts=Object.fromEntries(Object.entries(store.drafts).map(([k,v])=>[k,v.at]));
    // Without ?session: the whole store, every transcript included (read for this reply only when nothing has read it yet).
    if(!url.searchParams.has('session')){json({...store,deletedSessions:undefined,drafts,instance,canRestart,canAppUpdate,appVersion,autoShutdown:autoShutdownView(),autoRestart:autoRestartView(),sessionHost:ctx.sessionHostView(),sessions:store.sessions.map(s=>unread(s)?{...s,messages:readTranscript(s)}:s)});return;}
    // ?session=<id> (the dashboard's polls): messages and /btw answers only for that session, no activity log; ETag so unchanged polls send nothing.
    // A viewed session with no OMP process running gets what a terminal OMP added to its file since (syncFromFile), and its
    // prompts' entry IDs from the session file (live ones from refresh).
    {const s=store.sessions.find(x=>x.id===url.searchParams.get('session'));if(s?.sessionFile&&!runners.get(s.id)?.alive)void(async()=>{const moved=await fileMoved(s);if(!moved&&!needsBackfill(s))return;await lock(s.id,async()=>{if(runners.get(s.id)?.alive)return;if(moved)await syncFromFile(s);if(needsBackfill(s))await backfillEntries(s,()=>fileEntries(s.sessionFile));});})().catch(()=>{});
    // A Claude Code or Antigravity CLI session gets the turns a terminal added to its transcript since.
    if(s?.engine==='claude'&&s.claudeSessionId&&!runners.get(s.id)?.alive&&ctx.syncClaudeSession)void lock(s.id,async()=>{if(runners.get(s.id)?.alive)return;if(await ctx.syncClaudeSession(s))scheduleSave(s);}).catch(()=>{});
    if(s?.engine==='agy'&&s.agySessionId&&!runners.get(s.id)?.alive&&ctx.syncAgySession)void lock(s.id,async()=>{if(runners.get(s.id)?.alive)return;if(await ctx.syncAgySession(s))scheduleSave(s);}).catch(()=>{});
    if(s?.engine==='codex'&&s.codexThreadId&&!runners.get(s.id)?.alive&&ctx.syncCodexSession)void lock(s.id,async()=>{if(runners.get(s.id)?.alive)return;if(await ctx.syncCodexSession(s))scheduleSave(s);}).catch(()=>{});
    // Its subagents' cost for the header's total, also with no OMP process running (one in a terminal can add subagents).
    if(s&&!runners.get(s.id)?.alive)ctx.refreshSubagentCost?.(s);
    // Image reads saved before their cards showed images get them now (images.mjs backfillImages).
    if(s&&(!url.searchParams.has('limit')||!unread(s))&&ctx.backfillImages?.(s))scheduleSave(s);}
    const id=url.searchParams.get('session'),since=url.searchParams.get('since'),od=url.searchParams.get('od')==='1',viewed=store.sessions.find(s=>s.id===id);
    const top={...store,migration:ctx.migration.total?ctx.migration:undefined,deletedSessions:undefined,drafts,instance,canRestart,canAppUpdate,appVersion,autoShutdown:autoShutdownView(),autoRestart:autoRestartView(),sessionHost:ctx.sessionHostView(),activity:undefined};
    // store=<epoch>.<rev>, or empty while it holds none: the session list and the rest of the store as changes (storeDelta),
    // the viewed transcript as changes after since=<epoch>.<rev> (transcriptDelta; with od=1, a changed order as an edit of
    // the one held) or whole in tx.messages, its /btw answers in btw.
    const sx=url.searchParams.has('store')?storeDelta({...top,sessions:undefined},url.searchParams.get('store')):null;
    let body;
    if(sx!==null){
     const limit=Math.min(200,Math.max(0,Number(url.searchParams.get('limit'))||0));
     const window=limit&&viewed?ctx.page(viewed,null,limit):null;
     const tx=viewed&&transcriptDelta(window?{id:viewed.id,messages:window.messages}:viewed,since??'',od,limit);
     const t=viewed&&(tx?.delta?tx.tx:{...(tx?.tx||{session:viewed.id}),messages:window?.messages||viewed.messages});
     if(t&&window)Object.assign(t,{hasMore:window.hasMore,historyIncomplete:window.historyIncomplete,hasPrompt:ctx.pageHasPrompt(viewed)});
     body=`{"sx":${sx}${t?`,"tx":${JSON.stringify(t)}`:''}${viewed?._btw?`,"btw":${JSON.stringify(viewed._btw)}`:''}}`;}
    // Without store (a page loaded from an older companion): the whole list. With since, the viewed transcript as deltas.
    else{const tx=since!==null&&viewed?transcriptDelta(viewed,since,od):null;
     body=JSON.stringify({...top,...(tx?{tx:tx.tx}:{}),sessions:store.sessions.map(s=>s.id===id?(tx?.delta?{...s,messages:undefined}:{...s,messages:s.messages}):{...s,messages:undefined,_btw:undefined})});}
    tagged(body);return;
   },
   // A view's draft with its images' data and previews; images named in ?have= (the dashboard has them) come without.
   'GET /api/draft':async({url,json})=>{json(await readDraft(url.searchParams.get('key'),new Set(url.searchParams.getAll('have'))));return;},
   'GET /api/usage':async({url,json})=>{
    // A Claude Code history row has no panel session: the account's last Claude windows, then OMP's anthropic report.
    if(!url.searchParams.has('session')&&url.searchParams.get('engine')==='claude'){const m=String(url.searchParams.get('model')||'').replace(/^anthropic\//,'');json({...await providerUsage({engine:'claude',model:CLAUDE_MODEL_RE.test(m)?m:ctx.claudeDefaults?.()?.model||'sonnet'}),updatedAt:now()});return;}
    if(!url.searchParams.has('session')&&url.searchParams.get('engine')==='codex'){const m=String(url.searchParams.get('model')||'').replace(/^(codex-cli|codex)\//,'');json({...await providerUsage({engine:'codex',model:CODEX_MODEL_RE.test(m)?m:ctx.codexDefaults?.()?.model||''}),updatedAt:now()});return;}
    if(!url.searchParams.has('session')&&url.searchParams.get('engine')==='agy'){const m=String(url.searchParams.get('model')||'').replace(/^antigravity-cli\//,'');json({...await providerUsage({engine:'agy',model:AGY_MODEL_RE.test(m)?m:ctx.agyDefaults?.()?.model||'gemini-4-carbon'}),updatedAt:now()});return;}
    const s=store.sessions.find(s=>s.id===url.searchParams.get('session'));if(!s)throw error('Session not found.',404);
    // Sessions on "OMP default" have no provider until OMP reports its model, as /usage resolves it.
    if((!s.provider||!s.model)&&s.engine!=='codex')await lock(s.id,async()=>{const runner=await start(s);await refresh(s,runner);await persist(s);});
    json({...await providerUsage(s),updatedAt:now()});return;
   },
   'GET /api/commands':async({url,json})=>{
    // New session with Claude Code picked: Claude's own commands, without starting either engine.
    if(url.searchParams.has('path')&&url.searchParams.get('engine')==='claude'){json({commands:ctx.slashList(CLAUDE_COMMANDS.map(c=>({...c,source:'claude'}))).filter(c=>c.name!=='btw')});return;}
    if(url.searchParams.has('path')&&url.searchParams.get('engine')==='codex'){json({commands:ctx.slashList(CODEX_COMMANDS.map(c=>({...c,source:'codex'})))});return;}
    if(url.searchParams.has('path')&&url.searchParams.get('engine')==='agy'){json({commands:ctx.slashList(AGY_COMMANDS.map(c=>({...c,source:'agy'}))).filter(c=>c.name!=='btw')});return;}
    if(url.searchParams.has('path')){json({commands:await discoverCommands(await resolveDir(url.searchParams.get('path')))});return;}
    const s=store.sessions.find(s=>s.id===url.searchParams.get('session'));if(!s)throw error('Session not found.',404);
    await lock(s.id,async()=>{await start(s);await persist(s);});json({commands:commands.get(s.id)||[]});return;
   },
   'POST /api/sessions':async({body,json})=>{
    const p=store.projects.find(p=>p.id===body.projectId);if(!p)throw error('Project not found.');const title=text(body.title,'Session title',120);const prompt=text(body.prompt,'Initial prompt',200000);
    const engine=engineParam(body);
    // Created without its prompt, which is sent once the session is a Claude Code one (createSession would start OMP for it).
    // A session of either engine gets the companion's worktree or folder copy only when asked (isolate:true, as on
    // quick-start, the New session screen's route): a missing, false or non-boolean isolate (an older client) makes none,
    // and the session works in the project folder on its current branch. Neither engine makes a branch or worktree of
    // its own there (claude-runner.mjs CLAUDE_BLOCKED_TOOLS, omp-git-guard.js).
    if(engine==='claude'){const model=claudeModelParam(body),{thinking}=modelChoice({thinking:body.thinking});const s=await createSession(p,{title,isolate:body.isolate===true});useClaude(s,model,thinking);await persist(s);json(prompt?await lock(s.id,()=>command(s,{type:'prompt',message:prompt})):s,201);return;}
    if(engine==='codex'){const model=codexModelParam(body),thinking=codexEffortParam(body);const s=await createSession(p,{title,isolate:body.isolate===true});useCodex(s,model,thinking);await persist(s);json(prompt?await lock(s.id,()=>command(s,{type:'prompt',message:prompt})):s,201);return;}
    if(engine==='agy'){const model=agyModelParam(body),{thinking}=modelChoice({thinking:body.thinking});const s=await createSession(p,{title,isolate:body.isolate===true});useAgy(s,model,thinking);await persist(s);json(prompt?await lock(s.id,()=>command(s,{type:'prompt',message:prompt})):s,201);return;}
    json(await createSession(p,{title,prompt,isolate:body.isolate===true,model:body.model,provider:body.provider}),201);return;
   },
   // Composer drafts (debounced from every device), with their images (see drafts.mjs).
   'POST /api/draft':async({body,json})=>{json(await saveDraft(body));return;},
   // One step: pick a folder, optionally type a prompt, go. The project is registered automatically.
   'POST /api/quick-start':async({body,json})=>{
    const dir=await resolveDir(body.path);const images=chatImages(body);chatPdfs(body);const raw=typeof body.prompt==='string'?body.prompt.trim().slice(0,200000):'';const p=await ensureProject(dir);
    const title=(typeof body.title==='string'&&body.title.trim().slice(0,120))||raw.split('\n')[0].slice(0,70)||`New session · ${p.name}`;
   const engine=engineParam(body),claudeModel=engine==='claude'?claudeModelParam(body):'',agyModel=engine==='agy'?agyModelParam(body):'',codexModel=engine==='codex'?codexModelParam(body):'',codexEffort=engine==='codex'?codexEffortParam(body):'';
   const {selector,thinking}=engine==='codex'?{selector:'',thinking:''}:engine==='claude'||engine==='agy'?modelChoice({thinking:body.thinking}):modelChoice(body);const launch=await launchOptions(body.launch,{engine});
   if(body.autoApprove!==undefined&&typeof body.autoApprove!=='boolean')throw error('Auto-approve must be true or false.');
   const s=await createSession(p,{title,prompt:'',isolate:body.isolate===true,native:true,selector,thinking,launch,draft:body.draft===true});
   // A title cut from the prompt is a placeholder: OMP's RPC mode never auto-titles, so the first prompt asks it to
   // (session-command.mjs -> titleSession). Nothing is asked of a model before that prompt.
   if(!(typeof body.title==='string'&&body.title.trim())&&!launch?.noTitle)s.autoTitle=true;
   // Advisor and fast mode are applied by the session's first OMP start (runner.mjs), before its first prompt: opening a
   // session runs no model work, so neither option may start OMP here.
   if(typeof body.advisor==='boolean'){s.advisorChoice=body.advisor?'on':'off';s.advisor={...s.advisor,enabled:body.advisor};}
   if(body.fast===true&&engine!=='claude'&&engine!=='agy'&&engine!=='codex')(s.prefs??={}).fast=true;
   if(engine==='claude')useClaude(s,claudeModel,thinking);
   if(engine==='agy')useAgy(s,agyModel,thinking);
   if(engine==='codex')useCodex(s,codexModel,codexEffort);
    if(body.autoApprove===true)await lock(s.id,()=>command(s,{type:'auto_approve',enabled:true}));
    await persist(s);
    json(images.length||body.pdfs?.length||raw?await lock(s.id,()=>command(s,{type:'prompt',message:raw,images,pdfs:body.pdfs,preview:body.preview},images)):s,201);return;
   },
   'POST /api/omp-sessions/resume':async({body,json})=>{
    const file=sessionFileParam(body.file);const images=chatImages(body);chatPdfs(body);const message=typeof body.message==='string'?body.message.trim().slice(0,200000):'';
    const submitted=!!message||body.images!==undefined||body.pdfs!==undefined;
    // A terminal OMP writing this file now: a prompt from here would fork the transcript (Take over closes it first).
    if(submitted&&ctx.ompLive?.terminalHolds(file))throw error(OMP_TERMINAL_HOLDS,409);
    const gone=k=>k!=='f:'+file&&k!=='f:'+body.file;store.archived=store.archived.filter(gone);store.pinned=store.pinned.filter(gone);
    const {s,created}=await openOmpInPanel(ctx,file,{model:body.model,thinking:body.thinking,advisor:body.advisor,launch:body.launch});
    if(submitted)ctx.noteActive(s,'prompt');
    json(submitted?await lock(s.id,()=>command(s,{type:created||s.status!=='running'?'prompt':'follow_up',message,images,pdfs:body.pdfs,preview:body.preview},images)):s,created?201:200);return;
   },
   'POST /api/archive':archiveOrPin,'POST /api/pin':archiveOrPin,
   // Delete conversation, the one path the dashboard and the iOS app use (workspaces.mjs deleteConversation). {id,
   // preview: true} answers what it would remove and keep, for the confirmation, and changes nothing; {id} deletes.
   'POST /api/sessions/delete':async({body,json})=>{
    const s=typeof body.id==='string'&&store.sessions.find(s=>s.id===body.id);if(!s)throw error('Session not found.',404);
    json(body.preview===true?await ctx.deletePlan(s):await ctx.deleteConversation(s));return;
   },
   'POST /api/sessions/:id/command':async({url,body,json})=>{
   const match=url.pathname.match(/^\/api\/sessions\/([^/]+)\/command$/);
   // Answers, auto-approve, ghost text, side questions, subagent controls and read-only git views must get through while a command holds the lock.
   const unlocked=['answer','auto_approve','stop_commands','predict_word','predict_word_feedback','btw','btw_cancel','btw_history','subagent_cancel','subagent_steer','subagent_message','changes_worktree','git_log','git_commit','worktree_status','copy_cancel','editor_text_applied'];
   // A phone's beats and end for the call it hosts must not wait either; starting one takes the lock.
   const free=unlocked.includes(body.type)||(body.type==='live_audio'&&body.op!=='start');
   // Commands answer with the session; one whose transcript nothing has read yet gets it read for the reply only (deferTranscript).
   // ?lean=1 (the dashboard, whose polls carry the transcript) leaves out the transcript and /btw answers and reads nothing:
   // every prompt sent got the whole transcript back (600 messages: ~0.7-0.9 MB gzipped) before the dashboard polled.
   if(match){const s=store.sessions.find(s=>s.id===match[1]);if(!s||s.worktreeRemoved||s.deleted)throw error('Session not found.',404);ctx.noteActive(s,body.type);ctx.releaseDialogs(s,body.type);const r=await(free?command(s,body):lock(s.id,()=>command(s,body)));
    json(r!==s?r:url.searchParams.get('lean')==='1'?{...s,messages:undefined,_btw:undefined}:unread(s)?{...s,messages:readTranscript(s)}:r);return;}
   },
 };
}

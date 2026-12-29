// HTTP routes for sessions: dashboard state polls, drafts, starting, resuming, pinning and archiving sessions,
// provider usage, slash commands, and session commands.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { exists, now, error, text, samePath, resolveDir } from '../core/util.mjs';
import { chatImages } from '../media/images.mjs';
import { chatPdfs } from '../media/pdfs.mjs';
import { readSessionHead, lastContext, importMessages, cleanTitle } from '../sessions/transcript.mjs';
import { launchOptions } from '../sessions/launch.mjs';
import { engineFailure } from '../http/http-errors.mjs';
import { engineFor, requestedEngine, engineInfo } from '../engines/index.mjs';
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
 const {selector,thinking:choice}=modelChoice({model,thinking});const launch=await launchOptions(rawLaunch);const s=await createSession(p,{title,native:true,sessionFile:file,messages,selector,thinking:choice,launch});s.contextTokens=contextTokens;if(imported.promptTrimmed)s.promptTrimmed=true;if(imported.historyIncomplete)s.historyIncomplete=true;if(seen)s.fileSeen=seen;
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
 const {command,start,lock,store,commands,refresh,persist,scheduleSave,runners,autoShutdownView,autoRestartView,instance,canRestart,canAppUpdate,appVersion,stashImages,unread,readTranscript,providerUsage,sessionFileParam,ensureProject,refreshBranches,createSession,markOverlaps,transcriptDelta,storeDelta,readDraft,saveDraft}=ctx;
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
    const p=url.searchParams,limit=Math.max(1,Math.min(200,Math.floor(Number(p.get('limit')))||80));
    json(ctx.page(s,p.get('before'),limit,{around:p.get('around'),after:p.get('after')}));
   },
   'GET /api/state':async({req,res,url,send,json,tagged})=>{
    markOverlaps();refreshBranches();
    // Draft texts can be large: polls carry only their timestamps, and the dashboard fetches a changed draft by key.
    const drafts=Object.fromEntries(Object.entries(store.drafts).map(([k,v])=>[k,v.at]));
    // Without ?session: the whole store, every transcript included (read for this reply only when nothing has read it yet).
    if(!url.searchParams.has('session')){json({...store,budget:ctx.budget.state(),engines:engineInfo,deletedSessions:undefined,drafts,instance,canRestart,canAppUpdate,appVersion,autoShutdown:autoShutdownView(),autoRestart:autoRestartView(),sessionHost:ctx.sessionHostView(),sessions:store.sessions.map(s=>unread(s)?{...s,messages:readTranscript(s)}:s)});return;}
    // ?session=<id> (the dashboard's polls): messages and /btw answers only for that session, no activity log; ETag so unchanged polls send nothing.
    // A viewed session with no OMP process running gets what a terminal OMP added to its file since (syncFromFile), and its
    // prompts' entry IDs from the session file (live ones from refresh).
    {const s=store.sessions.find(x=>x.id===url.searchParams.get('session')),engine=engineFor(s);
    if(s?.[engine.sessionKey]&&!runners.get(s.id)?.alive)void(async()=>{
     if(engine.needsSync&&!await engine.needsSync(ctx,s))return;
     await lock(s.id,async()=>{
      if(!runners.get(s.id)?.alive&&engineFor(s)===engine&&await engine.sync(ctx,s))scheduleSave(s);
     });
    })().catch(()=>{});
    // Its subagents' cost for the header's total, also with no OMP process running (one in a terminal can add subagents).
    if(s&&!runners.get(s.id)?.alive)ctx.refreshSubagentCost?.(s);
    // Image reads saved before their cards showed images get them now (images.mjs backfillImages).
    if(s&&(!url.searchParams.has('limit')||!unread(s))&&ctx.backfillImages?.(s))scheduleSave(s);}
    const id=url.searchParams.get('session'),since=url.searchParams.get('since'),od=url.searchParams.get('od')==='1',viewed=store.sessions.find(s=>s.id===id);
    const top={...store,budget:ctx.budget.state(),engines:engineInfo,migration:ctx.migration.total?ctx.migration:undefined,deletedSessions:undefined,drafts,instance,canRestart,canAppUpdate,appVersion,autoShutdown:autoShutdownView(),autoRestart:autoRestartView(),sessionHost:ctx.sessionHostView(),activity:undefined};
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
    if(!url.searchParams.has('session')){
     const engine=requestedEngine({engine:url.searchParams.get('engine')});
     if(engine.capabilities.historyUsage){
      const model=engine.historyModel(ctx,url.searchParams.get('model'));
      json({...await providerUsage({engine:engine.id,model}),updatedAt:now()});return;
     }
    }
    const s=store.sessions.find(s=>s.id===url.searchParams.get('session'));if(!s)throw error('Session not found.',404);
    // Sessions on "OMP default" have no provider until OMP reports its model, as /usage resolves it.
    if((!s.provider||!s.model)&&!engineFor(s).capabilities.accountUsage)await lock(s.id,async()=>{const runner=await start(s);await refresh(s,runner);await persist(s);}).catch(e=>{throw engineFailure(e);});
    json({...await providerUsage(s),updatedAt:now()});return;
   },
   'GET /api/commands':async({url,json})=>{
    if(url.searchParams.has('path')){
     const engine=requestedEngine({engine:url.searchParams.get('engine')});
     json({commands:await engine.commands(ctx,url.searchParams.get('path'))});return;
    }
    const s=store.sessions.find(s=>s.id===url.searchParams.get('session'));if(!s)throw error('Session not found.',404);
    await lock(s.id,async()=>{await start(s);await persist(s);}).catch(e=>{throw engineFailure(e);});json({commands:commands.get(s.id)||[]});return;
   },
   'POST /api/sessions':async({body,json})=>{
    const p=store.projects.find(p=>p.id===body.projectId);if(!p)throw error('Project not found.');const title=text(body.title,'Session title',120);const prompt=text(body.prompt,'Initial prompt',200000);
    const engine=requestedEngine(body);
    // A CLI session must have its engine and model set before its first prompt.
    if(engine.capabilities.deferPrompt){
     const choice=engine.choice(ctx,body);
     const s=await createSession(p,{title,isolate:body.isolate===true});
     engine.configure(ctx,s,choice);await persist(s);
     json(prompt?await lock(s.id,()=>command(s,{type:'prompt',message:prompt})):s,201);return;
    }
    json(await createSession(p,{title,prompt,isolate:body.isolate===true,model:body.model,provider:body.provider}),201);return;
   },
   // Composer drafts (debounced from every device), with their images (see drafts.mjs).
   'POST /api/draft':async({body,json})=>{json(await saveDraft(body));return;},
   // One step: pick a folder, optionally type a prompt, go. The project is registered automatically.
   'POST /api/quick-start':async({body,json})=>{
    const dir=await resolveDir(body.path);const images=chatImages(body);chatPdfs(body);const raw=typeof body.prompt==='string'?body.prompt.trim().slice(0,200000):'';const p=await ensureProject(dir);
    const title=(typeof body.title==='string'&&body.title.trim().slice(0,120))||raw.split('\n')[0].slice(0,70)||`New session · ${p.name}`;
   const engine=requestedEngine(body),choice=engine.choice(ctx,body);
   const {selector,thinking}=choice,launch=await launchOptions(body.launch,{engine:engine.id});
   if(body.autoApprove!==undefined&&typeof body.autoApprove!=='boolean')throw error('Auto-approve must be true or false.');
   const s=await createSession(p,{title,prompt:'',isolate:body.isolate===true,native:true,selector,thinking,launch,draft:body.draft===true});
   // A title cut from the prompt is a placeholder: OMP's RPC mode never auto-titles, so the first prompt asks it to
   // (session-command.mjs -> titleSession). Nothing is asked of a model before that prompt.
   if(!(typeof body.title==='string'&&body.title.trim())&&!launch?.noTitle)s.autoTitle=true;
   // Advisor and fast mode are applied by the session's first OMP start (runner.mjs), before its first prompt: opening a
   // session runs no model work, so neither option may start OMP here.
   if(typeof body.advisor==='boolean'){s.advisorChoice=body.advisor?'on':'off';s.advisor={...s.advisor,enabled:body.advisor};}
   if(body.fast===true&&engine.capabilities.fast)(s.prefs??={}).fast=true;
   engine.configure(ctx,s,choice);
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

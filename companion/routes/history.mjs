// HTTP routes for OMP's session history: listing and previewing session files, background jobs, subagent
// transcripts, job logs and tool-result images.
import { sidebarRows } from '../sessions/message-search.mjs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { error, text, samePath } from '../core/util.mjs';
import { IMAGE_EXT } from '../media/images.mjs';
import { attachmentDir, pdfName } from '../media/pdfs.mjs';
import { readSessionHead, lastContext, importMessages } from '../sessions/transcript.mjs';
import { claudeSubagentMessages, claudeSubagentsOnDisk } from '../claude/claude-history.mjs';
export function historyRoutes(ctx){
 const {background,store,runners,subagentThoughts,toolImageDir,imageWrites,stashImages,ompBlob,sessionFileParam,ompSessionsDir,insideSessions,dataDir}=ctx;
 // Replies the dashboard polls with its last ETag (the session list every 20 s, a live session's background every 3 s, a
 // subagent's transcript every 4 s): one that has not changed is a 304 without a body.
 const tagged=({tagged},value)=>tagged(JSON.stringify(value));
 // The takeover routes' file: {file} (a history row) or {sessionId} (a panel session on an OMP session file).
 const ompTakeoverFile=body=>{
  if(body.file!=null)return sessionFileParam(body.file);
  const s=typeof body.sessionId==='string'&&store.sessions.find(s=>s.id===body.sessionId);
  if(!s)throw error('file or sessionId is required.',s===false?400:404);
 if(s.engine==='claude'||s.engine==='agy'||s.engine==='codex'||!s.sessionFile)throw error('This session has no OMP session file.');
  return sessionFileParam(s.sessionFile);
 };
 return {
  // OMP's session files, then Claude Code's, Antigravity CLI's and Codex CLI's own: a folder that cannot be read leaves them out.
  // A deleted conversation (workspaces.mjs deleteConversation) is never listed, also when its engine wrote it again.
  'GET /api/omp-sessions':async r=>{
   const sessions=await sidebarRows(ctx);
   ctx.messageSearch?.historyRows(sessions);
   tagged(r,{dir:ompSessionsDir,claudeDir:ctx.claudeProjectsDir?.(),codexDir:ctx.codexHomeDir?.()||'',sessions});
  },
   // ETag: the file's size and time and its terminal state (omp-live.mjs), so a live preview polls it cheaply (an unchanged
   // one is a 304 without a body).
   'GET /api/omp-sessions/preview':async({req,res,url,send})=>{const file=sessionFileParam(url.searchParams.get('file'));
    const st=await fs.stat(file).catch(()=>null);if(!st)throw error('Session file not found.',404);
    const live=ctx.ompLive?.liveOf(file),tag=`"op-${st.size}-${Math.floor(st.mtimeMs)}-${live?live.status+(live.pendingTool?'p':'')+(live.takeover||''):'off'}"`;
    if(req.headers['if-none-match']===tag){res.writeHead(304,{ETag:tag,'Cache-Control':'no-store'});res.end();return;}
    let head;try{head=await readSessionHead(file);}catch{throw error('Session file not found.',404);}
    send(200,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',ETag:tag},JSON.stringify({...head,file,...(live?{live}:{}),contextTokens:await lastContext(file).catch(()=>undefined),messages:await importMessages(file,150,stashImages)}));return;},
   // OMP session files an omp outside the panel has open (omp-live.mjs), by file: polled every 2 s.
   'GET /api/omp-live':async r=>{tagged(r,ctx.ompLive?.all()||{rev:0,sessions:{},taken:{}});return;},
   // {file} (a history row) or {sessionId} (a panel session on a file), when: 'now' (default) or 'idle' (once the terminal's
   // turn ends); pid confirms the terminal process when the match is uncertain. Answers the panel session, or (202) the
   // takeover queued for the end of the turn.
   'POST /api/omp-sessions/takeover':async({body,json})=>{
    if(!ctx.ompLive)throw error('Live OMP watching is off in this companion.',503);
    const r=await ctx.ompLive.takeover(ompTakeoverFile(body),body.when===undefined?'now':body.when,{pid:body.pid});
    json(r.pending?r:r.session,r.pending?202:200);return;},
   'POST /api/omp-sessions/takeover/cancel':async({body,json})=>{
    if(!ctx.ompLive)throw error('Live OMP watching is off in this companion.',503);
    json(await ctx.ompLive.cancelTakeover(ompTakeoverFile(body)));return;},
   // A tool-result image by the ID its message carries (see stashImages); content-addressed, so it never changes. One pruned
   // from tool-images is still served from OMP's blob store while OMP keeps it.
   'GET /api/tool-image':async({res,url})=>{const id=url.searchParams.get('id')||'';const m=/^([0-9a-f]{64})\.(png|jpg|webp|gif)$/.exec(id);if(!m)throw error('Invalid image ID.');
    const type=Object.keys(IMAGE_EXT).find(k=>IMAGE_EXT[k]===m[2]);
    await imageWrites.get(id);let data;try{data=await fs.readFile(path.join(toolImageDir,id));}catch{data=await ompBlob(m[1],type).catch(()=>null);}
    if(!data)throw error('This image is no longer stored.',404);
    res.writeHead(200,{'Content-Type':type,'Content-Length':data.length,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'"});res.end(data);return;},
   // A PDF sent from the dashboard (attachments/<id>.pdf, see pdfs.mjs) by its content ID, shown inline by the browser's
   // own viewer, named for a save as ?name=. The router also lets this route through on the dashboard's cookie, set just
   // before it opens the file in a new tab, which carries no Authorization header. No CSP: Chromium's viewer refuses
   // to render under one.
   'GET /api/attachment':async({res,url})=>{const id=url.searchParams.get('id')||'';if(!/^[0-9a-f]{64}$/.test(id))throw error('Invalid attachment ID.');
    // Opened as a page, so a missing file answers in words rather than JSON.
    let data;try{data=await fs.readFile(path.join(attachmentDir(dataDir),id+'.pdf'));}catch{res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end('This PDF is no longer stored: it was cleared from Tools › Disk space.');return;}
    const name=pdfName(url.searchParams.get('name')||'').slice(0,300)||'attachment.pdf';
    res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':data.length,'Content-Disposition':`inline; filename="${name.replace(/[^\x20-\x7e]|"/g,'_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});res.end(data);return;},
   // Also a session's current file outside OMP's sessions folder: a collab guest's replica of the host's transcript.
   // ?session=<id>: a Claude Code or Codex CLI session, which has no OMP session file: its subagents (subagentList, kept by
   // claude-runner.mjs / codex-runner.mjs) with their live reasoning, model, level and estimated cost, in the reply's usual shape.
   'GET /api/background':async r=>{const {url}=r;
    if(url.searchParams.has('session')){const id=text(url.searchParams.get('session'),'Session',200),s=store.sessions.find(x=>x.id===id&&(x.engine==='claude'||x.engine==='codex'));if(!s)throw error('Not a Claude Code or Codex CLI session.',404);
     const agents=(s.subagentList||[]).map(a=>{const p=a.progress||{};return {...a,thinking:subagentThoughts.get(s.id+':'+a.id)?.text||'',model:p.model||'',thinkingLevel:p.effort||'',cost:Number(p.cost)||0,result:p.summary||'',startedAt:p.startedAt||'',...(Number(p.durationMs)?{durationMs:Number(p.durationMs)}:{})};});
     tagged(r,{dir:'',tasks:[],agents,subagents:[],logs:[],live:runners.has(s.id),engine:s.engine});return;}
    // A Codex CLI rollout opened from history: Codex keeps its subagents as threads of their own, listed in the panel only
    // while a session runs them.
    if(ctx.isCodexFile?.(url.searchParams.get('file'))){tagged(r,{dir:'',tasks:[],agents:[],subagents:[],logs:[],live:false,engine:'codex'});return;}
    // A Claude Code session file opened from history: the subagents its folder (or, for older ones, the file) keeps.
    if(ctx.isClaudeFile?.(url.searchParams.get('file'))){const file=path.resolve(url.searchParams.get('file'));
     const agents=(await claudeSubagentsOnDisk(file)).map(a=>({id:a.id,agent:a.agent,description:a.description,status:a.stopped?'stopped':'completed',sessionFile:a.file,parentToolCallId:a.id,steerable:false,model:a.model,startedAt:a.startedAt,progress:{model:a.model,startedAt:a.startedAt}}));
     tagged(r,{dir:'',tasks:[],agents,subagents:[],logs:[],live:false,engine:'claude'});return;}
    const asked=path.resolve(text(url.searchParams.get('file'),'File',4000));const file=store.sessions.some(s=>runners.has(s.id)&&s.sessionFile&&samePath(s.sessionFile,asked)&&asked.endsWith('.jsonl'))?asked:insideSessions(asked,['.jsonl']);const owned=store.sessions.filter(s=>s.sessionFile&&samePath(s.sessionFile,file));const runner=owned.map(s=>runners.get(s.id)).find(Boolean);const live=!!runner;
    // A terminal omp with the file open ran none of the jobs from before it started (a restart or --restore lost them).
    const own=owned[0],terminalSince=runner?NaN:Date.parse(ctx.ompLive?.liveOf(file)?.startedAt);
    const liveSince=runner?runner.startedAt:terminalSince||(owned.length?Infinity:undefined);
    const bg=await background(file,liveSince,(own?.subagentList||[]).map(a=>({...a,thinking:subagentThoughts.get(own.id+':'+a.id)?.text||''})));tagged(r,{...bg,live});return;},
   'GET /api/transcript':async r=>{const {url}=r;
    // A Claude Code session's subagent (subagents/agent-<id>.jsonl beside its transcript, or inside it for older Claude
    // Code): from its runner while it runs (what the stream gave it may be ahead of the file), else from the file.
    const claudeAsked=url.searchParams.get('file');
    const claudeOwner=ctx.isClaudeFile?.(claudeAsked)&&store.sessions.find(s=>s.engine==='claude'&&s.subagentList?.some(a=>a.sessionFile&&samePath(a.sessionFile,path.resolve(claudeAsked))));
    if(!claudeOwner&&ctx.isClaudeFile?.(claudeAsked)&&/[\\/]subagents[\\/]agent-[\w-]+\.jsonl$/.test(claudeAsked)){const file=path.resolve(claudeAsked);let d;try{d=await claudeSubagentMessages(file,undefined,600,stashImages);}catch(e){throw error(e.message||'Transcript not found.',404);}
     tagged(r,{engine:'claude',steerable:false,title:d.title,agent:d.agent,cwd:'',model:d.model,thinking:'',file,result:'',active:false,updatedAt:d.updatedAt,messages:d.messages});return;}
    if(claudeOwner){const file=path.resolve(claudeAsked),entry=claudeOwner.subagentList.find(a=>a.sessionFile&&samePath(a.sessionFile,file)),runner=runners.get(claudeOwner.id);
     let d=null;try{d=runner?.subagentTranscript&&!runner.remote?await runner.subagentTranscript(file,stashImages):null;}catch{}
     if(!d){try{d=await claudeSubagentMessages(file,entry?.id,600,stashImages);}catch(e){throw error(e.message||'Transcript not found.',404);}}
     const p=entry?.progress||{},active=d.active??(!!runner&&/run|start/.test(entry?.status||''));
     tagged(r,{engine:'claude',steerable:false,title:d.title||entry?.description||'',agent:d.agent||entry?.agent||'',cwd:claudeOwner.cwd,model:d.model||p.model||'',thinking:d.effort||p.effort||'',cost:d.cost??(Number(p.cost)||undefined),file,result:d.result||'',active,updatedAt:d.updatedAt,messages:d.messages});return;}
    // A Codex CLI subagent: its own thread's rollout, read the way the history reads one.
    if(ctx.isCodexFile?.(claudeAsked)){const file=path.resolve(claudeAsked);
     const owner=store.sessions.find(s=>s.engine==='codex'&&s.subagentList?.some(a=>a.sessionFile&&samePath(a.sessionFile,file))),entry=owner?.subagentList.find(a=>a.sessionFile&&samePath(a.sessionFile,file));
     let d;try{d=await ctx.codexTranscript(file,600);}catch(e){throw error(e.message||'Transcript not found.',404);}
     const p=entry?.progress||{},active=!!owner&&runners.has(owner.id)&&/run|start|pend/.test(entry?.status||'');
     tagged(r,{engine:'codex',steerable:false,title:entry?.description||d.title,agent:entry?.agent||'subagent',cwd:d.cwd||owner?.cwd||'',model:p.model||d.model||'',thinking:p.effort||d.effort||'',file,result:p.summary||'',active,updatedAt:d.updatedAt,messages:d.messages});return;}
    // A transcript in OMP's sessions folder, or one a running session's subagent roster keeps elsewhere (a collab guest's
    // copy of the host's), brought up to date first.
    let file;try{file=insideSessions(url.searchParams.get('file'),['.jsonl']);}catch(e){const asked=path.resolve(text(url.searchParams.get('file'),'File',4000));
     const owner=asked.endsWith('.jsonl')&&store.sessions.find(s=>runners.has(s.id)&&s.subagentList?.some(a=>a.sessionFile&&samePath(a.sessionFile,asked)));if(!owner)throw e;
     let kept;try{kept=await runners.get(owner.id).subagentTranscript(asked);}catch(x){throw error(x.message,404);}if(!kept)throw e;file=asked;}
    let head;try{head=await readSessionHead(file);}catch{throw error('Transcript not found.',404);}let result='';try{result=(await fs.readFile(file.replace(/\.jsonl$/,'.md'),'utf8')).slice(0,20000);}catch{}
    const st=await fs.stat(file),messages=await importMessages(file,600,stashImages);
    const thought=[...subagentThoughts.values()].find(t=>t.file&&samePath(t.file,file));
    const active=thought?runners.has(thought.parentId)&&thought.active:undefined;
    if(active&&thought.streaming&&thought.text&&!messages.some(m=>m.role==='thinking'&&m.sourceTimestamp!==undefined&&m.sourceTimestamp===thought.sourceTimestamp))messages.push({id:thought.id,role:'thinking',text:thought.text,at:thought.at,sourceTimestamp:thought.sourceTimestamp});
    // `thinking` is the level it ran with, like the Activity panel's: the spawn suffix and request effort count, not only a level change.
    tagged(r,{...head,thinking:head.reasoning||head.thinking,file,result,active,updatedAt:new Date(Math.max(Date.parse(head.updatedAt)||st.mtimeMs,active?new Date(thought.at).getTime():0)).toISOString(),messages});return;
   },
   'GET /api/log':async({url,json})=>{const file=insideSessions(url.searchParams.get('file'),['.log']);const fh=await fs.open(file,'r').catch(()=>{throw error('Log not found.',404);});try{const {size}=await fh.stat();const n=Math.min(size,128*1024);const buf=Buffer.alloc(n);await fh.read(buf,0,n,size-n);json({file,size,text:buf.toString('utf8')});}finally{await fh.close();}return;},
 };
}

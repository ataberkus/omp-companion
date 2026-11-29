// HTTP routes for Claude Code: the CLI's status and Re-check, the Settings › Claude Code defaults, the MCP servers a Claude
// Code session loads, Claude Code's own session history (preview, resume, import into OMP), and moving a panel session
// between the engines (Continue in OMP, Continue in Claude Code).
import { execFile } from 'node:child_process';
import { now, error, exists, resolveDir, clip } from '../util.mjs';
import { claudeStatus, recheck, findClaude } from '../claude-cli.mjs';
import { CLAUDE_MODEL_RE, CLAUDE_PERMISSION_MODES } from '../launch.mjs';
import { cleanTitle } from '../transcript.mjs';
import { chatImages } from '../images.mjs';
import { chatPdfs } from '../pdfs.mjs';
// `claude mcp list` lines: "<name>: <command or URL> - <status>".
export function parseMcpList(out){
 const servers=[];
 for(const line of String(out||'').split(/\r?\n/)){const m=/^(.+?): (.+) - (.+)$/.exec(line.trim());if(m)servers.push({name:m[1],target:m[2],status:m[3].replace(/^[^\w]+\s*/,'').trim(),ok:/✓|connected/i.test(m[3])});}
 return servers;
}
// The text a Claude Code session starts from when an OMP session continues there: what was asked, answered and done.
export function handoffSummary(s){
 const lines=['This conversation continues an OMP session (title: '+(s.title||'untitled')+') in the same folder ('+s.cwd+').',
  'Here is what happened there so far. Treat it as context: do not redo finished work, and carry on from the last request.',''];
 const todos=(s.todos||[]).filter(t=>t?.content);
 if(todos.length)lines.push('Todo list:',...todos.slice(0,40).map(t=>'- ['+(t.status==='completed'?'x':' ')+'] '+clip(String(t.content),200)),'');
 const turns=[];
 for(const m of s.messages||[]){
  if(m.role==='user'&&m.text)turns.push('User: '+clip(m.text,1500));
  else if(m.role==='assistant'&&m.text)turns.push('Assistant: '+clip(m.text,1500));
  else if(m.role==='tool'&&m.tool?.name)turns.push('Tool '+m.tool.name+(m.tool.status==='error'?' (failed)':'')+': '+clip(String(m.tool.args||m.text||'').replace(/\s+/g,' '),200));
 }
 let body=turns.join('\n\n');if(body.length>30000)body='…(earlier turns left out)\n\n'+body.slice(-30000);
 lines.push(body||'(no messages yet)');
 return lines.join('\n');
}
export function claudeRoutes(ctx){
 const {store,persist,lock,command,ensureProject,createSession}=ctx;
 const prefs=()=>store.claude;
 // The MCP servers the last Claude Code session started with (its init frame), or none yet.
 const sessionMcp=()=>{const s=store.sessions.filter(s=>s.engine==='claude'&&Array.isArray(s._claudeMcp)).sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];return s?{session:s.id,title:s.title,servers:s._claudeMcp.map(m=>({name:String(m?.name||''),status:String(m?.status||'')}))}:null;};
 const findSession=id=>{const s=store.sessions.find(s=>s.id===id);if(!s)throw error('Session not found.',404);return s;};
 const idle=s=>{if(['running','queued'].includes(s.status)||s.queuedMessages?.length)throw error('Stop the session and clear its queue first.',409);};
 return {
   'GET /api/claude':async({json})=>{json({...await claudeStatus(),prefs:prefs(),mcp:sessionMcp()});return;},
   'POST /api/claude/recheck':async({json})=>{recheck();json({...await claudeStatus(),prefs:prefs(),mcp:sessionMcp()});return;},
   'POST /api/claude/prefs':async({body,json})=>{
    const p={...prefs()};
    if(body.defaultEngine!==undefined){if(!['omp','claude'].includes(body.defaultEngine))throw error('Default engine must be omp or claude.');p.defaultEngine=body.defaultEngine;}
    if(body.model!==undefined){const m=String(body.model||'').trim().replace(/^anthropic\//,'');if(!CLAUDE_MODEL_RE.test(m))throw error('Invalid Claude model: use opus, sonnet, haiku or a full model id.');p.model=m;}
    if(body.permissionMode!==undefined){if(body.permissionMode!==''&&!CLAUDE_PERMISSION_MODES.includes(body.permissionMode))throw error('Unknown permission mode.');p.permissionMode=body.permissionMode;}
    store.claude=p;await persist([]);json(p);return;},
   // What `claude mcp list` reports (it health-checks each server, so it can take a while).
   'GET /api/claude/mcp':async({json})=>{
    const c=findClaude();if(!c)throw error('Claude Code CLI not found. Install it, then press Re-check.',503);
    const out=await new Promise((resolve,reject)=>execFile(c.command,[...c.prefix,'mcp','list'],{timeout:90000,maxBuffer:4*1024*1024,windowsHide:true,env:(({CLAUDECODE,CLAUDE_CODE_ENTRYPOINT,...e})=>({...e,NO_COLOR:'1'}))(process.env)},(e,stdout,stderr)=>e&&!stdout?reject(error('claude mcp list failed: '+String(stderr||e.message).trim().slice(0,500),502)):resolve(stdout)));
    json({servers:parseMcpList(out),session:sessionMcp()});return;},
   'GET /api/claude-sessions/preview':async({url,json})=>{json(await ctx.claudePreview(ctx.claudeFileParam(url.searchParams.get('file'))));return;},
   // Opens a Claude Code transcript as a Claude Code session in the panel (claude --resume), or the panel's own one on it.
   'POST /api/claude-sessions/resume':async({body,json})=>{
    const file=ctx.claudeFileParam(body.file);const row=await ctx.claudePreview(file);
    const message=typeof body.message==='string'?body.message.trim().slice(0,200000):'';const images=chatImages(body);chatPdfs(body);
    const submitted=!!message||images.length>0||!!body.pdfs?.length;
    const send=s=>lock(s.id,()=>command(s,{type:s.status==='running'?'follow_up':'prompt',message,images,pdfs:body.pdfs,preview:body.preview},images));
    const existing=store.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===row.id&&!s.hidden)||store.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===row.id);
    if(existing){existing.hidden=false;json(submitted?await send(existing):(await persist(existing),existing));return;}
    if(!row.cwd||!await exists(row.cwd))throw error('The session’s folder no longer exists: '+(row.cwd||'unknown'));
    const p=await ensureProject(await resolveDir(row.cwd));
    const messages=[...row.messages,{id:'claude-resumed-'+Date.now(),role:'system',text:'Resumed from Claude Code history. Avoid prompting it here while the same session is open in a terminal.',at:now()}];
    const s=await createSession(p,{title:(row.named?row.title:cleanTitle(row.title)).slice(0,120)||'Claude Code session',messages});
    const d=prefs(),model=typeof body.model==='string'&&CLAUDE_MODEL_RE.test(body.model.replace(/^anthropic\//,''))?body.model.replace(/^anthropic\//,''):row.model&&CLAUDE_MODEL_RE.test(row.model)?row.model:d.model||'sonnet';
    Object.assign(s,{engine:'claude',claudeSessionId:row.id,claudeModel:model,model,provider:'anthropic'});
    if(d.permissionMode)s.claudePermission=d.permissionMode;
    await persist(s);
    json(submitted?await send(s):s,201);return;},
   // Imports a Claude Code transcript into OMP's own session history; the dashboard opens the new OMP file.
   'POST /api/claude-sessions/import':async({body,json})=>{json({file:await ctx.importClaude(ctx.claudeFileParam(body.file))},201);return;},
   // Continue in OMP: the Claude Code session's transcript is imported into OMP, and the panel session switches to OMP on it.
   'POST /api/sessions/continue-omp':async({body,json})=>{
    const s=findSession(body.id);if(s.engine!=='claude')throw error('This is already an OMP session.');idle(s);
    const src=await ctx.claudeFileFor(s.claudeSessionId);if(!src)throw error('This session has no Claude Code transcript yet: send it a message first.');
    const file=await ctx.importClaude(src);
    json(await lock(s.id,async()=>{await command(s,{type:'engine',engine:'omp'});s.sessionFile=file;s.native=true;delete s.claudeSessionId;await persist(s);return s;}));return;},
   // Continue in Claude Code: an OMP session on an Anthropic model moves to Claude Code, which starts from a summary of it.
   'POST /api/sessions/continue-claude':async({body,json})=>{
    const s=findSession(body.id);if(s.engine==='claude')throw error('This is already a Claude Code session.');idle(s);
    if(s.provider!=='anthropic')throw error('Continue in Claude Code needs a session on an Anthropic model.');
    if(!findClaude())throw error('Claude Code CLI not found. Install it, then press Re-check.',503);
    const model=String(s.model||'').replace(/^anthropic\//,''),summary=handoffSummary(s);
    json(await lock(s.id,async()=>{await command(s,{type:'engine',engine:'claude'});
     if(CLAUDE_MODEL_RE.test(model)){s.claudeModel=model;s.model=model;}
     s.claudeHandoff=summary;delete s.sessionFile;s.native=false;delete s.claudeSessionId;await persist(s);return s;}));return;},
 };
}

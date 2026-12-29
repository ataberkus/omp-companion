// HTTP routes for Claude Code: the CLI's status and Re-check, the Settings › Claude Code defaults, the MCP servers a Claude
// Code session loads, Claude Code's own session history (preview, resume, import into OMP), and moving a panel session
// between the engines (Continue in OMP, Continue in Claude Code).
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { claudeConfigDir } from '../claude/claude-history.mjs';
import { now, error, exists, resolveDir, clip, syncFile } from '../core/util.mjs';
import { claudeStatus, recheck, findClaude } from '../claude/claude-cli.mjs';
import { CLAUDE_MODEL_RE, CLAUDE_PERMISSION_MODES } from '../sessions/launch.mjs';
import { cleanTitle } from '../sessions/transcript.mjs';
import { CLAUDE_EFFORTS } from '../claude/claude-launch.mjs';
import { chatImages } from '../media/images.mjs';
import { chatPdfs } from '../media/pdfs.mjs';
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
// Claude Code's own user settings (<config dir>/settings.json), shared with Claude Code in a terminal and the desktop app.
// The form sets a few well-known keys and keeps every other key as it was; the raw editor replaces the whole file. Each
// write names the version it was edited from (base), so a change Claude Code made meanwhile (say /model) is not lost.
// The values Claude Code's settings schema (bundled with its CLI) allows, for the form's selects.
const WORKFLOW_SIZES=['unrestricted','small','medium','large'],LOGIN_METHODS=['claudeai','console','gateway'],UPDATE_CHANNELS=['latest','stable','rc'];
const bool=label=>v=>{if(typeof v!=='boolean')throw error(label+' must be on or off.');return v;};
const oneOf=(label,list)=>v=>{if(!list.includes(v))throw error(label+': one of '+list.join(', ')+'.');return v;};
const CLAUDE_SETTING_KEYS={
 model:v=>{if(typeof v!=='string'||!CLAUDE_MODEL_RE.test(v.trim().replace(/^anthropic\//,'')))throw error('Model: use opus, sonnet, haiku or a full model id.');return v.trim().replace(/^anthropic\//,'');},
 'permissions.defaultMode':v=>{if(!CLAUDE_PERMISSION_MODES.includes(v))throw error('Unknown permission mode.');return v;},
 alwaysThinkingEnabled:bool('Thinking'),
 autoCompactEnabled:bool('Auto-compact'),
 cleanupPeriodDays:v=>{const n=Number(v);if(!Number.isInteger(n)||n<1||n>36500)throw error('Keep transcripts for 1 to 36500 days.');return n;},
 outputStyle:v=>{if(typeof v!=='string'||!/^[\w .-]{1,60}$/.test(v.trim()))throw error('Output style: a style name such as Explanatory.');return v.trim();},
 ...Object.fromEntries(['allow','ask','deny','additionalDirectories'].map(k=>['permissions.'+k,v=>{if(!Array.isArray(v)||v.length>500||v.some(x=>typeof x!=='string'||!x.trim()||x.length>1000))throw error('Permission rules: one rule per line.');return [...new Set(v.map(x=>x.trim()))];}])),
 // Dynamic workflows: /config writes enableWorkflows and clears the older disableWorkflows, which wins while it is true.
 enableWorkflows:bool('Dynamic workflows'),
 disableWorkflows:bool('Disable workflows'),
 workflowSizeGuideline:oneOf('Dynamic workflow size',WORKFLOW_SIZES),
 workflowKeywordTriggerEnabled:bool('Ultracode keyword'),
 language:v=>{if(typeof v!=='string'||!/^[\p{L}][\p{L} ()-]{0,39}$/u.test(v.trim()))throw error('Language: a language name such as japanese, up to 40 letters.');return v.trim();},
 spinnerTipsEnabled:bool('Tips'),
 prefersReducedMotion:bool('Reduce motion'),
 'statusLine.command':v=>{if(typeof v!=='string'||!v.trim()||v.length>2000||/[\r\n]/.test(v))throw error('Status line: one command line, up to 2000 characters.');return v.trim();},
 includeGitInstructions:bool('Git instructions'),
 respectGitignore:bool('Respect .gitignore'),
 enableAllProjectMcpServers:bool('Project MCP servers'),
 forceLoginMethod:oneOf('Login method',LOGIN_METHODS),
 autoUpdatesChannel:oneOf('Update channel',UPDATE_CHANNELS),
};
const settingsFile=()=>path.join(claudeConfigDir(),'settings.json');
const digest=t=>createHash('sha256').update(t).digest('hex').slice(0,16);
async function readSettings(){
 const file=settingsFile();let text='';
 try{text=await fs.readFile(file,'utf8');}catch(e){if(e.code!=='ENOENT')throw error('Could not read '+file+': '+e.message,500);}
 let settings=null,invalid='';
 if(text.trim()){try{settings=JSON.parse(text);if(!settings||typeof settings!=='object'||Array.isArray(settings)){settings=null;invalid='settings.json is not a JSON object.';}}catch(e){invalid='settings.json is not valid JSON: '+e.message;}}
 else settings={};
 return {file,exists:!!text,text,base:digest(text),settings,invalid,keys:Object.keys(CLAUDE_SETTING_KEYS)};
}
async function writeSettings(base,next){
 const cur=await readSettings();
 if(base!==cur.base)throw error('Claude Code changed settings.json since you opened it. Reload Settings and try again.',409);
 await fs.mkdir(path.dirname(cur.file),{recursive:true});
 if(cur.exists)await fs.writeFile(cur.file+'.omp-backup',cur.text,{mode:0o600}).catch(()=>{});
 await syncFile(cur.file,next);
 return readSettings();
}
// Opens a Claude Code transcript as a Claude Code session in the panel (claude --resume), or brings back the panel's own
// session on it, which first gets what a terminal added to the transcript. Shared by Resume and by taking a session over
// from a terminal claude (claude-live.mjs; takeover: {pid, cut}, cut when its turn was still working). Resolves
// {s, created}. model/thinking: the history row's picks; none keeps the transcript's model or the Settings default.
export async function openClaudeInPanel(ctx,file,{model:asked,thinking='',takeover}={}){
 const {store,lock,persist,ensureProject,createSession}=ctx;
 ctx.refuseDeleted?.({file});
 const row=await ctx.claudePreview(file);
 ctx.refuseDeleted?.({claude:row.id});
 const note=takeover?`Taken over from Claude Code in a terminal${takeover.pid?` (PID ${takeover.pid})`:''}.${takeover.cut?' A tool call that was still running there was cut off.':''}`:'';
 // A session deleted with its worktree or folder copy is never brought back (its folder is gone or being removed).
 const existing=store.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===row.id&&!s.hidden&&!s.deleted)||store.sessions.find(s=>s.engine==='claude'&&s.claudeSessionId===row.id&&!s.worktreeRemoved&&!s.deleted);
 if(existing){
  existing.hidden=false;
  if(!ctx.runners?.get(existing.id)?.alive)await lock(existing.id,()=>ctx.syncClaudeSession?.(existing)).catch(()=>{});
  if(thinking&&thinking!==existing.thinkingChoice){existing.thinkingChoice=thinking;existing.thinking=thinking;await ctx.runners?.get(existing.id)?.setThinking?.(thinking);}
  if(takeover)for(const m of existing.messages||[])if(m.role==='tool'&&m.tool?.status==='running')m.tool={...m.tool,status:'error'};
  if(note)ctx.append(existing,'system',note);
  await persist(existing);return {s:existing,created:false};
 }
 if(!row.cwd||!await exists(row.cwd))throw error('The session’s folder no longer exists: '+(row.cwd||'unknown'));
 const p=await ensureProject(await resolveDir(row.cwd));
 const messages=[...(takeover?row.messages.map(m=>m.role==='tool'&&m.tool?.status==='running'?{...m,tool:{...m.tool,status:'error'}}:m):row.messages),{id:(takeover?'claude-takeover-':'claude-resumed-')+Date.now(),role:'system',text:(note||'Resumed from Claude Code history.')+(row.claudeWorktree?` It was recorded in Claude Code’s own worktree ${row.claudeWorktree}; it continues in ${p.path} on its current branch (panel sessions do not use Claude Code’s worktrees).`:''),at:now()}];
 const s=await createSession(p,{title:(row.named?row.title:cleanTitle(row.title)).slice(0,120)||'Claude Code session',messages});
 const d=store.claude||{},model=typeof asked==='string'&&CLAUDE_MODEL_RE.test(asked.replace(/^anthropic\//,''))?asked.replace(/^anthropic\//,''):row.model&&CLAUDE_MODEL_RE.test(row.model)?row.model:d.model||'sonnet';
 Object.assign(s,{engine:'claude',claudeSessionId:row.id,claudeModel:model,model,provider:'anthropic',claudeSyncedAt:row.messages.at(-1)?.at||row.updatedAt});
 if(thinking){s.thinkingChoice=thinking;s.thinking=thinking;}
 if(d.permissionMode)s.claudePermission=d.permissionMode;
 await persist(s);return {s,created:true};
}
// A terminal claude has this session open: the panel must not write to it as well.
const TERMINAL_HOLDS='This session is open in Claude Code in a terminal. Take it over to write here.';
// The takeover routes' session: {file} (a history row) or {claudeSessionId} (a panel session, whose transcript is looked up).
async function takeoverFileOf(ctx,body){
 if(body.file!=null)return ctx.claudeFileParam(body.file);
 const id=typeof body.claudeSessionId==='string'?body.claudeSessionId.trim():'';
 if(!/^[0-9a-f-]{8,64}$/i.test(id))throw error('file or claudeSessionId is required.');
 const file=await ctx.claudeFileFor(id);if(!file)throw error('No Claude Code transcript for this session yet.',404);
 return file;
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
   if(body.defaultEngine!==undefined){if(!['omp','claude','agy','codex'].includes(body.defaultEngine))throw error('Default engine must be omp, claude, agy or codex.');p.defaultEngine=body.defaultEngine;}
    if(body.model!==undefined){const m=String(body.model||'').trim().replace(/^anthropic\//,'');if(!CLAUDE_MODEL_RE.test(m))throw error('Invalid Claude model: use opus, sonnet, haiku or a full model id.');p.model=m;}
    if(body.permissionMode!==undefined){if(body.permissionMode!==''&&!CLAUDE_PERMISSION_MODES.includes(body.permissionMode))throw error('Unknown permission mode.');p.permissionMode=body.permissionMode;}
    if(body.effort!==undefined){if(body.effort!==''&&!CLAUDE_EFFORTS.includes(body.effort))throw error('Effort must be low, medium, high, xhigh or max.');p.effort=body.effort;}
    if(body.codeMode!==undefined){if(typeof body.codeMode!=='boolean')throw error('Code mode must be on or off.');p.codeMode=body.codeMode;}
    if(body.listing!==undefined){if(!['cli','claude-desktop','sdk-cli'].includes(body.listing))throw error('Unknown session listing.');p.listing=body.listing;}
    const relaunch=p.codeMode!==prefs().codeMode||p.listing!==prefs().listing||p.effort!==prefs().effort;
    store.claude=p;await persist([]);
    if(relaunch)for(const r of ctx.runners?.values?.()||[])r.prefsChanged?.();
    json(p);return;},
   'GET /api/claude/settings':async({json})=>{json(await readSettings());return;},
   // {base, set:{key:value|null}}: the form (null removes the key); {base, text}: the whole file from the raw editor.
   'POST /api/claude/settings':async({body,json})=>{
    const base=String(body.base||'');
    if(typeof body.text==='string'){
     if(body.text.length>1024*1024)throw error('settings.json is too large.');
     let v;try{v=JSON.parse(body.text);}catch(e){throw error('Not valid JSON: '+e.message);}
     if(!v||typeof v!=='object'||Array.isArray(v))throw error('settings.json must be a JSON object.');
     json(await writeSettings(base,body.text.endsWith('\n')?body.text:body.text+'\n'));return;}
    const set=body.set;if(!set||typeof set!=='object'||Array.isArray(set))throw error('Nothing to save.');
    const cur=await readSettings();if(cur.invalid)throw error(cur.invalid+' Fix it in the raw editor first.');
    const s=structuredClone(cur.settings);
    for(const [k,v] of Object.entries(set)){
     const check=CLAUDE_SETTING_KEYS[k];if(!check)throw error('Unknown setting: '+k);
     const [a,b]=k.split('.');
     // statusLine is {type:'command', command, …}: without its command the rest is invalid, so it goes as a whole.
     if(v===null||v===''||(Array.isArray(v)&&!v.length)){if(k==='statusLine.command')delete s.statusLine;else if(b){if(s[a]&&typeof s[a]==='object'){delete s[a][b];if(!Object.keys(s[a]).length)delete s[a];}}else delete s[a];continue;}
     const val=check(v);
     if(b){if(!s[a]||typeof s[a]!=='object'||Array.isArray(s[a]))s[a]={};s[a][b]=val;}else s[a]=val;
     if(k==='statusLine.command')s.statusLine.type='command';
    }
    json(await writeSettings(base,JSON.stringify(s,null,2)+'\n'));return;},
   // What `claude mcp list` reports (it health-checks each server, so it can take a while).
   'GET /api/claude/mcp':async({json})=>{
    const c=findClaude();if(!c)throw error('Claude Code CLI not found. Install it, then press Re-check.',503);
    const out=await new Promise((resolve,reject)=>execFile(c.command,[...c.prefix,'mcp','list'],{timeout:90000,maxBuffer:4*1024*1024,windowsHide:true,env:(({CLAUDECODE,CLAUDE_CODE_ENTRYPOINT,...e})=>({...e,NO_COLOR:'1'}))(process.env)},(e,stdout,stderr)=>e&&!stdout?reject(error('claude mcp list failed: '+String(stderr||e.message).trim().slice(0,500),502)):resolve(stdout)));
    json({servers:parseMcpList(out),session:sessionMcp()});return;},
   // ETag: the file's size and time and its terminal state, so a live view polls it cheaply (an unchanged one is a 304).
   'GET /api/claude-sessions/preview':async({req,res,url,send})=>{
    const file=ctx.claudeFileParam(url.searchParams.get('file')),known=await ctx.claudePreviewTag(file);
    if(known&&req.headers['if-none-match']===known){res.writeHead(304,{ETag:known,'Cache-Control':'no-store'});res.end();return;}
    const pv=await ctx.claudePreview(file);
    send(200,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',ETag:pv.tag},JSON.stringify(pv));return;},
   // Claude Code sessions a claude outside the panel has open (claude-live.mjs), by session id: polled every 2 s.
   'GET /api/claude-live':async({tagged})=>{tagged(JSON.stringify(ctx.claudeLive?.all()||{rev:0,sessions:{},taken:{}}));return;},
   // {file, when:'now'|'idle'}: closes the terminal claude and continues the session in the panel, now or once its turn
   // ends. Answers the panel session, or {pending:true, live} while it waits for the turn.
   'POST /api/claude-sessions/takeover':async({body,json})=>{
    if(!ctx.claudeLive)throw error('Claude Code sessions are not watched here.',503);
    const r=await ctx.claudeLive.takeover(await takeoverFileOf(ctx,body),body.when===undefined?'now':body.when);
    json(r.pending?r:r.session,r.pending?202:200);return;},
   'POST /api/claude-sessions/takeover/cancel':async({body,json})=>{
    if(!ctx.claudeLive)throw error('Claude Code sessions are not watched here.',503);
    json(await ctx.claudeLive.cancelTakeover(await takeoverFileOf(ctx,body)));return;},
   // Opens a Claude Code transcript as a Claude Code session in the panel (claude --resume), or the panel's own one on it.
   'POST /api/claude-sessions/resume':async({body,json})=>{
    const file=ctx.claudeFileParam(body.file);
    const message=typeof body.message==='string'?body.message.trim().slice(0,200000):'';const images=chatImages(body);chatPdfs(body);
    // The effort picked on the history row (Claude's --effort); none leaves the session on the default.
    const thinking=typeof body.thinking==='string'&&body.thinking?body.thinking:'';if(thinking&&!CLAUDE_EFFORTS.includes(thinking))throw error('Effort must be low, medium, high, xhigh or max.');
    const submitted=!!message||images.length>0||!!body.pdfs?.length;
    // Open in a terminal claude: adding it to the panel is fine (it is only read), sending to it is not.
    if(submitted&&ctx.claudeLive?.terminalHolds(path.basename(file,'.jsonl')))throw error(TERMINAL_HOLDS,409);
    const send=s=>{ctx.noteActive(s,'prompt');return lock(s.id,()=>command(s,{type:s.status==='running'?'follow_up':'prompt',message,images,pdfs:body.pdfs,preview:body.preview},images));};
    const {s,created}=await openClaudeInPanel(ctx,file,{model:body.model,thinking});
    json(submitted?await send(s):s,created?201:200);return;},
   // Imports a Claude Code transcript into OMP's own session history; the dashboard opens the new OMP file.
   'POST /api/claude-sessions/import':async({body,json})=>{const file=ctx.claudeFileParam(body.file);ctx.refuseDeleted?.({file,claude:path.basename(file,'.jsonl')});json({file:await ctx.importClaude(file)},201);return;},
   // Continue in OMP: the Claude Code (or Codex CLI) session's transcript is imported into OMP, and the panel session switches to OMP on it.
   'POST /api/sessions/continue-omp':async({body,json})=>{
   const s=findSession(body.id);if(!['claude','agy','codex'].includes(s.engine))throw error('This is already an OMP session.');idle(s);
   // Codex CLI: its thread goes through OMP's own --from-codex importer, like a Claude Code transcript.
   if(s.engine==='codex'){const src=s.codexThreadId?(s.codexRollout&&ctx.isCodexFile?.(s.codexRollout)?s.codexRollout:await ctx.codexFileFor?.(s.codexThreadId)):'';
    if(!src||!ctx.importCodex)throw error('This session has no Codex CLI thread yet: send it a message first.');
    const file=await ctx.importCodex(src);
    json(await lock(s.id,async()=>{await command(s,{type:'engine',engine:'omp'});s.sessionFile=file;s.native=true;delete s.codexThreadId;delete s.codexRollout;await persist(s);return s;}));return;}
   if(s.engine==='agy'){json(await lock(s.id,async()=>{await command(s,{type:'engine',engine:'omp'});delete s.agySessionId;await persist(s);return s;}));return;}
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

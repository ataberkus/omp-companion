// Enhance prompt: model choice, argv and stdin for the one-shot read-only `omp -p` (or `claude -p` for a Claude Code
// session), output cleanup, and the per-companion jobs the dashboard polls.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { exists, now, error, text, contentText, resolveDir, antigravityFailure } from './util.mjs';
import { IMAGE_EXT, chatImages } from './images.mjs';
import { ENHANCE_MODES, ENHANCE_LOOKUP_ENV, enhanceMode } from './enhance-prompts.mjs';
import { findClaude, claudeEnv } from './claude-cli.mjs';
import { findAgy, agyEnv } from './agy-cli.mjs';
import { AGY_EFFORT_MAP } from './agy-runner.mjs';
import { EFFORT, hookCommand, withRuntimePath } from './claude-runner.mjs';
// One deadline for an enhance run, owned by the server's watchdog (it names the timeout). A slow model at a high
// reasoning level plus a dozen lookups spends minutes, so OMP's own --max-time sits above the watchdog and only covers a
// companion whose event loop never runs the timer: that path ends with exit 1 and empty stderr, `OMP exited (1)`.
export const ENHANCE_TIMEOUT_MS=600000;
const ENHANCE_MAX_TIME_S=Math.ceil(ENHANCE_TIMEOUT_MS/1000)+30;
// Enhance prompt: a one-shot read-only `omp -p` that rewrites a composer draft.
// An `enhance` role (model[:thinking] in OMP's config.yml modelRoles) wins unless the cached model list shows its model is not
// available (OMP would fail the run with `Model "@enhance" not found`); otherwise the enhancer runs on the composer's model at
// the composer's reasoning level (none: OMP's default).
// shortcut: only an exact provider/id role is checked, against the model list already cached (no `omp models` wait); patterns
// and aliases go to OMP as-is.
export function enhanceModel(roles,selector,thinking='',available){
 const sel=roles?.enhance?.replace(/:(?:off|minimal|low|medium|high|xhigh|max|auto|inherit)$/,'');
 if(roles?.enhance&&!(available&&/^[^/,\s]+\/[^,\s]+$/.test(sel)&&!available.includes(sel)))return {model:'@enhance',thinking:null,label:roles.enhance};
 if(selector)return {model:selector,thinking:thinking||null,label:selector};
 return {model:null,thinking:thinking||null,label:roles?.default||'OMP default'};
}
// A Claude Code session keeps Claude Code's model names (opus, sonnet, haiku, opus[1m], or a full id), so its selector reads
// anthropic/opus, which OMP does not know ("Model not found"). Resolve it to the newest model of that family in OMP's list
// (any provider serving claude-<family>; on a tie the anthropic provider, then the undated id); no family or no list: null
// (OMP's default model) rather than a run that fails.
export function claudeEnhanceSelector(selector,available){
 const list=(available||[]).filter(Boolean);
 if(list.includes(selector))return selector;
 const name=String(selector||'').replace(/^anthropic\//,'').replace(/\[[^\]]*\]$/,'').toLowerCase();
 const exact=list.filter(sel=>sel.split('/').pop().toLowerCase().startsWith(name)&&/^claude-/.test(name));
 const family=name.match(/opus|sonnet|haiku|fable/)?.[0];
 const pool=exact.length?exact:family?list.filter(sel=>new RegExp(`(^|[/-])claude-(?:[\\d.-]+-)?${family}\\b`,'i').test(sel)):[];
 if(!pool.length)return null;
 const version=sel=>(sel.split('/').pop().match(/\d+/g)||[]).filter(n=>n.length<8).map(Number);
 const rank=(a,b)=>{const va=version(a),vb=version(b);for(let i=0;i<Math.max(va.length,vb.length);i++){const d=(vb[i]??-1)-(va[i]??-1);if(d)return d;}
  return (b.startsWith('anthropic/')-a.startsWith('anthropic/'))||a.length-b.length;};
 return pool.sort(rank)[0];
}
// The draft never goes in argv (stdin only): no quoting hazards and no Windows 32K command-line limit.
// --system-prompt replaces OMP's coding-agent prompt; the guard extension (-e loads even under --no-extensions) confines
// lookups to the repository and the lookup budget.
export function enhanceArgs({model,thinking,overlay,system,guard,images}){
 return ['-p','--mode','json','--no-session','--no-title','--no-skills','--no-extensions','--no-rules','--no-lsp','--tools=read,grep,glob','--approval-mode=always-ask',`--max-time=${ENHANCE_MAX_TIME_S}`,
  `--config=${overlay}`,`-e`,guard,...(model?[`--model=${model}`]:[]),...(thinking?[`--thinking=${thinking}`]:[]),`--system-prompt=${system}`,...images.map(f=>'@'+f)];
}
// A Claude Code session's enhance runs on Claude Code itself (its login, its model and effort): a one-shot `claude -p` with
// only Read, Grep and Glob, --restricted (no user or project settings, hooks or plugins; file tools kept inside the
// repository), no MCP servers, skills or saved session. The guard hook (ENHANCE_CLAUDE_GUARD) holds the lookup budget.
export function claudeEnhanceArgs({model,effort,system,guard}){
 return ['-p','--input-format=stream-json','--output-format=stream-json','--verbose','--restricted','--tools=Read,Grep,Glob','--allowedTools=Read,Grep,Glob',
  '--permission-mode=dontAsk','--strict-mcp-config','--disable-slash-commands','--no-session-persistence',...(model?['--model='+model]:[]),...(effort?['--effort='+effort]:[]),
  '--system-prompt-file='+system,'--settings='+JSON.stringify({hooks:{PreToolUse:[{matcher:'.*',hooks:[{type:'command',command:hookCommand(guard),timeout:15}]}]}})];
}
// Antigravity CLI's `-p` / `--print` takes a mandatory prompt value (so `-p --output-format ...` consumes `--output-format`
// as the prompt). Passing `--input-format stream-json --output-format stream-json ... -p ""` keeps the prompt on stdin as
// NDJSON (`{"event":"user","message":{"content":...}}`), avoiding Windows 32K command-line limits and quoting hazards.
export function agyEnhanceArgs({model,effort}){
 return ['--input-format','stream-json','--output-format','stream-json','--mode','plan',...(model?['--model',model]:[]),...(effort?['--effort',effort]:[]),'-p',''];
}
function killEnhanceChild(child){
 if(!child)return;
 try{child.stdin?.end();}catch{}
 if(process.platform==='win32'&&child.pid){
  try{
   const tk=spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
   tk.on('error',()=>{try{child.kill();}catch{}});
   tk.unref?.();
   return;
  }catch{}
 }
 try{child.kill();}catch{}
 if(child.pid)setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},2000).unref();
}
function agyStepLabel(name,params,cwd){
 const raw=String(name||'').toLowerCase(),p=params&&typeof params==='object'?params:{};
 if(raw==='read_file'||raw==='view_file'||raw==='read')return stepLabel('read',{path:p.Path??p.AbsolutePath??p.file_path??p.path},cwd);
 if(raw==='grep_search'||raw==='grep')return stepLabel('grep',{pattern:p.Query??p.Pattern??p.pattern??''},cwd);
 if(raw==='find_by_name'||raw==='glob'||raw==='list_dir')return stepLabel('glob',{pattern:p.Pattern??p.pattern??p.DirectoryPath??p.SearchDirectory??'files'},cwd);
 return stepLabel(raw,{path:p.Path??p.file_path??p.path,pattern:p.Pattern??p.pattern,query:p.Query??p.query},cwd);
}
// The last 6 turns, each run of assistant messages reduced to its last (the reply the user saw). Clips keep both ends: the
// start holds the ask or context, the end of a reply its options and question; the latest reply gets the most room.
// Tag lookalikes inside messages are defused so quoted text cannot close <conversation> or open a <draft>.
// An image-only draft: the images are the request.
const ENHANCE_IMAGE_ONLY='(No text: the attached images are the whole draft. Write the prompt they ask for.)';
export function enhanceInput(draft,messages){
 const chat=messages.filter(m=>m.role==='user'||m.role==='assistant'),tail=chat.filter((m,i)=>m.role==='user'||chat[i+1]?.role!=='assistant').slice(-6);
 const latest=tail.findLastIndex(m=>m.role==='assistant'),clip=(t,n)=>t.length>n?`${t.slice(0,n/2)}\n[…]\n${t.slice(-n/2)}`:t;
 const defuse=t=>t.replace(/<(\/?)(conversation|draft)>/gi,'‹$1$2›');
 const lines=tail.map((m,i)=>`${m.role==='user'?'User':'Assistant'}: ${defuse(clip(String(m.text||''),i===latest?6000:1500))}`);
 return (lines.length?`<conversation>\n${lines.join('\n')}\n</conversation>\n`:'')+`<draft>\n${draft?defuse(String(draft)):ENHANCE_IMAGE_ONLY}\n</draft>`;
}
export function stepLabel(toolName,args,cwd){
 const a=args||{};let s;
 if(toolName==='read')s='reading '+(a.path?path.relative(cwd,path.resolve(cwd,String(a.path))).replace(/\\/g,'/'):'a file');
 else if(toolName==='grep')s=`searching "${a.pattern??''}"`;
 else if(toolName==='glob')s='listing '+(a.pattern??'files');
 else if(toolName==='find')s=`finding "${a.query??a.pattern??''}"`;
 else s=String(toolName||'working');
 return s.length>80?s.slice(0,79)+'…':s;
}
// Unwraps a prompt the model fenced as a whole (```markdown … ```), not one that merely starts with a code block.
export function cleanEnhanced(text){
 const t=String(text||'').trim(),lines=t.split('\n'),open=lines[0].match(/^(`{3,}|~{3,})\s*([^`]*)$/);
 if(!open)return t;
 const closes=l=>new RegExp(`^\\${open[1][0]}{${open[1].length},}\\s*$`).test(l.trim()),end=lines.findIndex((l,i)=>i>0&&closes(l));
 const wraps=end===-1||end===lines.length-1||/^(markdown|md)$/i.test(open[2].trim())&&closes(lines.at(-1));
 return wraps?lines.slice(1,end===-1?undefined:-1).join('\n').trim():t;
}
// modelRoles and defaultThinkingLevel straight from config.yml: cheap, so enhance needs no `omp models` call.
export async function modelRoles(){
 const roles={};let defaultThinking='';
 try{const cfg=await fs.readFile(path.join(process.env.PI_CODING_AGENT_DIR||path.join(os.homedir(),'.omp','agent'),'config.yml'),'utf8');let inRoles=false;
  for(const line of cfg.split(/\r?\n/)){if(/^modelRoles:\s*$/.test(line)){inRoles=true;continue;}if(inRoles){const m=line.match(/^\s+([\w-]+):\s*(\S+)/);if(m){roles[m[1]]=m[2].replace(/^["']|["']$/g,'');continue;}if(/^\S/.test(line))inRoles=false;}
   const t=line.match(/^defaultThinkingLevel:\s*(\w+)/);if(t)defaultThinking=t[1];}}catch{}
 return {roles,defaultThinking};
}
export function createEnhance(ctx){
 const {options,store,dataDir,ompExecutable,ompPrefix,enhanceOverlay,enhanceSystemFile,enhanceGuard,modelChoice}=ctx;
 // Enhance jobs: one read-only `omp -p` per click; the dashboard polls GET /api/enhance until it settles.
 const enhanceJobs=new Map();
 async function startEnhance(body){
 // A draft may be only images (as a prompt may): no text, at least one image; chatImages validates them below.
 const imageOnly=typeof body.text==='string'&&!body.text.trim()&&Array.isArray(body.images)&&body.images.length>0;
 const draft=imageOnly?'':text(body.text,'Draft',200000);
  // mode: fast | full | max (ENHANCE_MODES; the old `notest` is `full`); tests, smoke: booleans. Each falls back to its
  // setting in Settings › Enhance.
  const mode=enhanceMode(body.mode??store.enhanceMode);
  if(!Object.hasOwn(ENHANCE_MODES,mode))throw error('Unknown enhance mode.');
  for(const k of ['tests','smoke'])if(body[k]!=null&&typeof body[k]!=='boolean')throw error(`${k} must be true or false.`);
  const checks={tests:body.tests??store.enhanceTests,smoke:body.smoke??store.enhanceSmoke};
  if(!!body.session===!!body.path)throw error('Choose a session or a folder to enhance in.');
  const s=body.session?store.sessions.find(x=>x.id===body.session):null;
  if(body.session&&!s)throw error('Session not found.',404);
  // Node reports a missing cwd as `spawn omp ENOENT`, which reads like OMP itself is missing.
  if(s&&(!s.cwd||!await exists(s.cwd)))throw error(`The session's working directory no longer exists: ${s.cwd||'unknown'}`);
  const cwd=s?s.cwd:await resolveDir(body.path);
  const images=chatImages(body);
  if([...enhanceJobs.values()].filter(j=>j.status==='running').length>=3)throw error('Wait for the running enhance to finish.',409);
  if(s?.engine==='claude')return startClaudeEnhance({s,cwd,draft,images,mode,checks});
  if(s?.engine==='agy'||(!s&&body.engine==='agy'))return startAgyEnhance({s,cwd,draft,images,mode,checks,body});
  const choice=s?null:modelChoice(body);
  let selector=s?(s.modelSelector||(s.provider&&s.model&&s.model!=='OMP default'?`${s.provider}/${s.model}`:'')):choice.selector;
  if(/^anthropic\/(?!claude-)/.test(selector||'')){
   const models=await (ctx.listModels?.()??Promise.resolve(ctx.modelCache?.data)).catch(()=>ctx.modelCache?.data);
   selector=claudeEnhanceSelector(selector,models?.models?.map(m=>m.selector))||'';
  }
  const pick=enhanceModel((await modelRoles()).roles,selector,s?(s.thinking||s.thinkingChoice||''):choice.thinking,ctx.modelCache?.data.models.map(m=>m.selector));
  const id=randomUUID(),dir=path.join(dataDir,'enhance',id);
  const files=[];
  if(images.length){await fs.mkdir(dir,{recursive:true,mode:0o700});for(const [i,img] of images.entries()){const f=path.join(dir,`image-${i+1}.${IMAGE_EXT[img.mimeType]||'png'}`);await fs.writeFile(f,Buffer.from(img.data,'base64'),{mode:0o600});files.push(f);}}
  const job={id,sessionId:s?.id||null,status:'running',step:'',model:pick.label,mode,text:'',error:'',dir};
  const child=spawn(ompExecutable,[...ompPrefix,...(options.enhancePrefix||[]),...enhanceArgs({model:pick.model,thinking:pick.thinking,overlay:enhanceOverlay,system:enhanceSystemFile(mode,checks),guard:enhanceGuard,images:files})],{cwd,stdio:['pipe','pipe','pipe'],windowsHide:true,env:{...process.env,NO_COLOR:'1',FORCE_COLOR:'0',[ENHANCE_LOOKUP_ENV]:String(ENHANCE_MODES[mode].lookups)}});
  job.child=child;enhanceJobs.set(id,job);
  let stderr='',answer='',failure='',relayed='';
  child.stdin.on('error',()=>{});child.stdin.end(enhanceInput(draft,s?.messages??[]),'utf8');
  child.stderr.on('data',b=>{stderr=(stderr+b).slice(-8000);});
  createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{let f;try{f=JSON.parse(line);}catch{return;}
   // A failed turn's reason lives only in the frames (`turn_end` with stopReason error, the auto-retries before it, and
   // `agent_end` after it); OMP writes nothing to stderr then, so keep the latest one for finish.
   const why=String(f.message?.errorMessage||f.errorMessage||(f.type==='agent_end'?f.messages?.at(-1)?.errorMessage:'')||'').trim();
   if(why)failure=why;
   if(f.type==='tool_execution_start')job.step=stepLabel(f.toolName,f.args,cwd);
   // An Antigravity CLI failure relayed as reply text is the run's error, never the enhanced prompt; the latest reply decides.
   else if(f.type==='message_end'&&f.message?.role==='assistant'){relayed=antigravityFailure(f.message)||'';answer=relayed?'':contentText(f.message.content);}});
  const timer=setTimeout(()=>{job.timedOut=true;child.kill();},ENHANCE_TIMEOUT_MS);timer.unref();
  job.closed=new Promise(resolve=>{let done=false;const finish=async(code,err)=>{if(done)return;done=true;clearTimeout(timer);
   const out=cleanEnhanced(answer);
   if(job.timedOut)Object.assign(job,{status:'error',error:'Enhance timed out.'});
   else if(job.stopped)job.status='cancelled';
   else if(code===0&&!err&&out)Object.assign(job,{status:'done',text:out});
   else if(code===0&&!err)Object.assign(job,{status:'error',error:relayed||failure||'The enhancer returned no text.'});
   // OMP prints the error first and a "Run `omp …`" hint after it; skip warnings (e.g. MCP connect failures). A run that
   // died with nothing on stderr (a provider that never answered) reports the reason its frames carried, not the code.
   else Object.assign(job,{status:'error',error:err?.message||relayed||stderr.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').split(/\r?\n/).map(l=>l.trim()).find(l=>l&&!/^warning:/i.test(l))||failure||`OMP exited (${code}).`});
   delete job.child;job.finishedAt=now();
   await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
   setTimeout(()=>{if(enhanceJobs.get(id)===job)enhanceJobs.delete(id);},5*60000).unref();
   resolve();};
   child.on('error',e=>finish(null,e));child.on('close',code=>finish(code));});
  return {id,model:job.model,mode};
 }
 // Claude Code session: `claude -p` in stream-json, the draft (and its images, as image blocks) in one user message on stdin.
 async function startClaudeEnhance({s,cwd,draft,images,mode,checks}){
  const bin=ctx.options.claudeBin||findClaude();
  if(!bin)throw error('Claude Code CLI not found. Install it, then press Re-check in Settings › Claude Code.');
  const model=s.claudeModel||s.model||'sonnet',effort=EFFORT[s.thinkingChoice]||'';
  const id=randomUUID(),dir=path.join(dataDir,'enhance',id);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const job={id,sessionId:s.id,status:'running',step:'',model:`Claude Code · ${model}`,mode,text:'',error:'',dir};
  const env=withRuntimePath(claudeEnv({[ENHANCE_LOOKUP_ENV]:String(ENHANCE_MODES[mode].lookups),OMP_ENHANCE_LOOKUP_FILE:path.join(dir,'lookups')}));  const child=spawn(bin.command,[...(bin.prefix||[]),...claudeEnhanceArgs({model,effort,system:enhanceSystemFile(mode,checks),guard:ctx.enhanceClaudeGuard})],{cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  job.child=child;enhanceJobs.set(id,job);
  let stderr='',answer='',failure='';
  const content=[{type:'text',text:enhanceInput(draft,s.messages??[])},...images.map(img=>({type:'image',source:{type:'base64',media_type:img.mimeType,data:img.data}}))];
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({type:'user',message:{role:'user',content}})+'\n','utf8');
  child.stderr.on('data',b=>{stderr=(stderr+b).slice(-8000);});
  createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{let f;try{f=JSON.parse(line);}catch{return;}
   if(f.type==='assistant')for(const b of f.message?.content||[]){if(b?.type==='tool_use'){const i=b.input||{};job.step=stepLabel(String(b.name||'').toLowerCase(),{path:i.file_path??i.path,pattern:i.pattern},cwd);}}
   else if(f.type==='result'){if(f.subtype==='success'&&!f.is_error)answer=String(f.result||'');else failure=String(f.result||f.errors?.join?.('; ')||f.subtype||'').trim();}});
  const timer=setTimeout(()=>{job.timedOut=true;child.kill();},ENHANCE_TIMEOUT_MS);timer.unref();
  job.closed=new Promise(resolve=>{let done=false;const finish=async(code,err)=>{if(done)return;done=true;clearTimeout(timer);
   const out=cleanEnhanced(answer);
   if(job.timedOut)Object.assign(job,{status:'error',error:'Enhance timed out.'});
   else if(job.stopped)job.status='cancelled';
   else if(code===0&&!err&&out)Object.assign(job,{status:'done',text:out});
   else Object.assign(job,{status:'error',error:(err?.code==='ENOENT'?'Claude Code CLI not found.':err?.message)||failure||stderr.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').split(/\r?\n/).map(l=>l.trim()).find(Boolean)||(code===0?'The enhancer returned no text.':`Claude Code exited (${code}).`)});
   delete job.child;job.finishedAt=now();
   await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
   setTimeout(()=>{if(enhanceJobs.get(id)===job)enhanceJobs.delete(id);},5*60000).unref();
   resolve();};
   child.on('error',e=>finish(null,e));child.on('close',code=>finish(code));});
  return {id,model:job.model,mode};
 }
 // Antigravity CLI session: one-shot `agy --input-format stream-json --output-format stream-json --mode plan ... -p ""`,
 // sending the prompt over stdin as NDJSON so it never hits Windows command-line limits or `-p` flag-consumption errors.
 async function startAgyEnhance({s,cwd,draft,mode,checks,body}){
  const bin=ctx.options.agyBin||findAgy();
  if(!bin)throw error('Antigravity CLI (`agy`) not found. Install it, then press Re-check in Settings.');
  const rawModel=s?(s.agyModel||s.model||'gemini-4-carbon'):(typeof body?.model==='string'&&body.model.trim()?body.model.trim().replace(/^antigravity-cli\//,''):'gemini-4-carbon');
  const effMatch=/-(low|medium|high|xhigh|max)$/i.exec(rawModel);
  const model=effMatch&&!/^gpt-oss-/i.test(rawModel)?rawModel.slice(0,-effMatch[0].length):rawModel;
  const rawThinking=s?(s.thinkingChoice||s.thinking):(body?.thinking||'');
  const effort=!/^gpt-oss-|^gemini-3\.8-flash$/i.test(model)?(AGY_EFFORT_MAP[rawThinking]||(effMatch?effMatch[1].toLowerCase():'')):'';
  const id=randomUUID(),dir=path.join(dataDir,'enhance',id);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const job={id,sessionId:s?.id||null,status:'running',step:'',model:`Antigravity CLI · ${model}`,mode,text:'',error:'',dir};
  const sysText=await fs.readFile(enhanceSystemFile(mode,checks),'utf8').catch(()=>'');
  const args=agyEnhanceArgs({model,effort});
  const child=spawn(bin.command,[...(bin.prefix||[]),...args],{cwd,env:agyEnv(),stdio:['pipe','pipe','pipe'],windowsHide:true});
  job.child=child;enhanceJobs.set(id,job);
  let stderr='',answer='',streamed='',failure='';
  const promptText=(sysText?`<instructions>\n${sysText}\n</instructions>\n\n`:'')+enhanceInput(draft,s?.messages??[]);
  child.stdin.on('error',()=>{});
  child.stdin.end(JSON.stringify({event:'user',message:{content:promptText}})+'\n','utf8');
  child.stderr.on('data',b=>{stderr=(stderr+b).slice(-8000);});
  createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
   let f;try{f=JSON.parse(line);}catch{return;}
   if(f.event==='step_update'&&f.step_update&&typeof f.step_update==='object'){
    const u=f.step_update;
    if(u.step_type==='tool'&&u.state==='ACTIVE'){
     const name=u.tool_name||u.tool_info?.name||'';
     if(name)job.step=agyStepLabel(name,u.tool_info?.parameters,cwd);
    }else if(u.step_type==='agent_response'&&typeof u.text_delta==='string'&&u.text_delta){
     streamed+=u.text_delta;
    }
   }else if(f.event==='result'&&f.result&&typeof f.result==='object'){
    const r=f.result;
    const errTxt=String(r.error||'').trim();
    const respTxt=String(r.response||'').trim();
    const rel=respTxt?antigravityFailure({provider:'antigravity-cli',content:[{type:'text',text:respTxt}]}):'';
    if(r.status==='ERROR'||r.finished_reason==='error'||errTxt||rel)failure=rel||errTxt||respTxt||'Antigravity CLI failed.';
    else if(respTxt)answer=respTxt;
   }
  });
  const timer=setTimeout(()=>{job.timedOut=true;killEnhanceChild(child);},ENHANCE_TIMEOUT_MS);timer.unref();
  let exitFallback=null;
  job.closed=new Promise(resolve=>{let done=false;const finish=async(code,err)=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(exitFallback);
   const out=cleanEnhanced(answer||streamed);
   const rel=out?antigravityFailure({provider:'antigravity-cli',content:[{type:'text',text:out}]}):'';
   if(job.timedOut)Object.assign(job,{status:'error',error:'Enhance timed out.'});
   else if(job.stopped)job.status='cancelled';
   else if(rel)Object.assign(job,{status:'error',error:rel});
   else if(code===0&&!err&&out)Object.assign(job,{status:'done',text:out});
   else Object.assign(job,{status:'error',error:(err?.code==='ENOENT'?'Antigravity CLI not found.':err?.message)||failure||stderr.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').split(/\r?\n/).map(l=>l.trim()).find(l=>l&&!/^warning:/i.test(l))||(code===0?'The enhancer returned no text.':`Antigravity CLI exited (${code}).`)});
   delete job.child;job.finishedAt=now();
   await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
   setTimeout(()=>{if(enhanceJobs.get(id)===job)enhanceJobs.delete(id);},5*60000).unref();
   resolve();};
   child.on('error',e=>finish(null,e));
   child.on('exit',code=>{if(!done)exitFallback=setTimeout(()=>{try{child.stdout?.destroy();child.stderr?.destroy();}catch{}void finish(code);},500);exitFallback.unref?.();});
   child.on('close',code=>finish(code));});
  return {id,model:job.model,mode};
 }
 // Resolves once the enhancer process has exited and its image folder is gone.
 async function stopEnhance(job){if(job.child){job.stopped=true;killEnhanceChild(job.child);}await job.closed;}
 const stopAllEnhance=()=>Promise.allSettled([...enhanceJobs.values()].map(stopEnhance));
 return {enhanceJobs,stopEnhance,startEnhance,stopAllEnhance};
}

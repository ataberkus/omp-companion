// OMP settings, models and updates: config list/set/reset, advisor model, the model list, and `omp update` runs
// from Settings.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { readCliVersion, sdkDrift, syncOmpSdk } from '../omp/omp-sdk.mjs';
import { now, error, text } from '../core/util.mjs';
import { THINKING } from '../sessions/transcript.mjs';
import { modelRoles } from '../enhance/enhance.mjs';
import { cleanUpdateOutput, updateOmp } from '../omp/update.mjs';
export function createSettings(ctx){
 const {dataDir,ompEntry,ompSource,execOmp,canRestart}=ctx;
 // Defined by modules created after this one: called through ctx once they exist.
 const restartWhenIdle=(...args)=>ctx.restartWhenIdle(...args);
 ctx.updateState={status:'idle'};
 async function runUpdate(startedAt){
  const result=await updateOmp(ompEntry,{cwd:dataDir});
  // `omp update` replaced only the CLI: install the matching SDK for sessions, which load OMP once per companion start.
  const sdk=result.status==='done'&&!ompSource?await syncOmpSdk({entry:ompEntry,dataDir}):null;
  if(sdk?.status==='installed')restartWhenIdle();
  const note=sdk?.status==='installed'?`${sdk.output} ${canRestart?'The companion restarts by itself once no session is working.':'Restart the companion to run new sessions on it.'}`:sdk?.output||'';
  ctx.updateState={...result,output:cleanUpdateOutput(result.output,note),startedAt,finishedAt:now()};
  if(result.status==='done'){modelCache=modelRun=undefined;configDefaults=undefined;configPath=undefined;}
 }
 // Matched on the last key segment's suffix, so thresholdTokens or redactSecrets are not treated as secrets.
 const SECRET=/(token|secret|password|apikey|api_key|credentials?)$/i;
 const isSecret=key=>SECRET.test(key.split('.').pop());
 // OMP settings: `omp config list --json` has values, types and descriptions; the plain listing adds groups and enum options.
 // Validating a change, the advisor and the defaults need only the first: one CLI start instead of two (fresh each time,
 // so a setting a plugin added a moment ago is known).
 const runConfig=(args,env)=>execOmp(args,{timeout:30000,maxBuffer:16*1024*1024,windowsHide:true,env:env?{...process.env,...env}:process.env});
 const configSchema=async env=>JSON.parse((await runConfig(['config','list','--json'],env)).stdout);
 async function configList(env){
  const [schema,t]=await Promise.all([configSchema(env),runConfig(['config','list'],env)]);
  const meta=new Map();let group='other';
  for(const line of t.stdout.split(/\r?\n/)){const g=line.match(/^\[(.+)\]$/);if(g){group=g[1];continue;}const m=line.match(/^\s{2}(\S+) = .* \(([^()]*)\)\s*$/);if(m&&!meta.has(m[1]))meta.set(m[1],{group,options:m[2].includes('|')?m[2].split('|'):undefined});}
  return {schema,meta};
 }
 let configDefaults;
 async function settingDefaults(){
  // Listing against an empty agent directory yields OMP's built-in defaults.
  if(!configDefaults)configDefaults=(async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'omp-web-defaults-'));try{return await configSchema({PI_CODING_AGENT_DIR:dir});}finally{await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});}})().catch(e=>{configDefaults=undefined;throw e;});
  return configDefaults;
 }
 // The settings file's path (`omp config path`) cannot change while the CLI stays the same: asked once, alongside the
 // listings, and again after a failure or an `omp update`.
 let configPath;
 const settingsFile=()=>configPath??=execOmp(['config','path'],{timeout:15000,windowsHide:true}).then(r=>r.stdout.trim()).catch(e=>{configPath=undefined;throw e;});
 async function listSettings(){
  const [{schema,meta},defaults,file]=await Promise.all([configList(),settingDefaults().catch(()=>({})),settingsFile().catch(()=>'')]);
  const choices=schema['live.voice']&&ctx.omp?.liveChoices?await ctx.omp.liveChoices().catch(()=>({})):{};
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const settings=Object.entries(schema).map(([key,e])=>{const sensitive=!!e.redacted||isSecret(key);const d=defaults[key];const m=meta.get(key)||{};
   return {key,type:e.type,group:m.group||'other',options:m.options,...(choices[key]?{choices:choices[key]}:{}),description:e.description||'',sensitive,value:sensitive?undefined:e.value,isSet:e.value!==undefined&&e.value!==''&&e.value!==null,default:sensitive?undefined:d?.value,modified:d?!same(e.value,d.value):e.value!==undefined};});
  return {file,settings};
 }
 async function changeSetting(body,reset){
  const key=text(body.key,'Setting',200);const schema=await configSchema();const e=schema[key];if(!e)throw error('Unknown OMP setting.');
  let args;
  if(reset)args=['config','reset',key];
  else{const v=body.value;let out;
   if(e.type==='boolean'){if(typeof v!=='boolean')throw error('Expected true or false.');out=String(v);}
   else if(e.type==='number'){if(typeof v!=='number'||!isFinite(v))throw error('Expected a number.');out=String(v);}
   else if(e.type==='array'){if(!Array.isArray(v))throw error('Expected a list.');out=JSON.stringify(v);}
   else if(e.type==='record'){if(!v||typeof v!=='object'||Array.isArray(v))throw error('Expected an object.');out=JSON.stringify(v);}
   else{if(typeof v!=='string'||v.length>20000)throw error('Expected text.');out=v;}
   args=['config','set',key,out];}
  try{await execOmp(args,{timeout:30000,windowsHide:true});}
  catch(err){throw error(String(err.stderr||err.stdout||err.message).replace(/^Error:\s*/,'').trim().slice(0,500)||'OMP rejected the setting.');}
  modelCache=modelRun=undefined;
  const all=await listSettings();return {...all,changed:key};
 }
 // Advisors come from WATCHDOG.yml (advisors[].model); without one OMP falls back to the 'advisor' model role.
 const agentDir=()=>process.env.PI_CODING_AGENT_DIR||path.join(os.homedir(),'.omp','agent');
 async function watchdogFile(){for(const n of ['WATCHDOG.yml','WATCHDOG.yaml']){const f=path.join(agentDir(),n);try{return {file:f,text:await fs.readFile(f,'utf8')};}catch{}}return null;}
 async function advisorConfig(){
  const w=await watchdogFile();const m=w?.text.match(/^advisors:[\s\S]*?^\s+model:\s*["']?([^"'\s#]+)/m);
  let schema={};try{schema=await configSchema();}catch{}
  const enabled=schema['advisor.enabled']?.value!==false;
  if(m)return {model:m[1],source:'WATCHDOG.yml',file:w.file,enabled};
  return {model:schema.modelRoles?.value?.advisor||'',source:'advisor role',file:w?.file,enabled};
 }
 async function setAdvisorModel(sel){
  if(!/^[\w.~@:/+-]+$/.test(sel))throw error('That does not look like a model selector.');
  const w=await watchdogFile();
  if(w&&/^advisors:[\s\S]*?^\s+model:/m.test(w.text)){
   // Only the first advisor's model line changes; comments and other advisors stay as written.
   const i=w.text.search(/^advisors:/m);const head=w.text.slice(0,i),tail=w.text.slice(i).replace(/^(\s+model:\s*)["']?[^"'\s#]+["']?/m,(_,a)=>a+sel);
   await fs.writeFile(w.file+'.tmp',head+tail);await fs.rename(w.file+'.tmp',w.file);return 'WATCHDOG.yml';
  }
  const schema=await configSchema();await changeSetting({key:'modelRoles',value:{...(schema.modelRoles?.value||{}),advisor:sel}},false);return 'advisor role';
 }
// Mirrors OMP's serviceTierFamily(); `omp models --json` omits the api field, so custom OpenAI relays read as unsupported.
function fastCapable(m){if(m.provider==='openrouter')return /^(anthropic|google|openai)\//.test(m.id);return ['anthropic','openai','openai-codex','google','google-vertex'].includes(m.provider);}
 // Concurrent misses share one `omp models --json`; clearing the cache also lets go of a run in flight, so a call after
 // a change starts its own.
 let modelCache,modelRun;
 async function listModels(){
  if(modelCache&&Date.now()-modelCache.at<10*60000)return modelCache.data;
  if(!modelRun){const run=modelRun=readModels().finally(()=>{if(modelRun===run)modelRun=undefined;});}
  return modelRun;
 }
 // `omp update` in a terminal, or a startup SDK install that timed out, leaves the CLI newer than the SDK sessions run:
 // converge the way Settings' update does (install the matching SDK, restart once no session works). The model list is
 // where the drift shows, since it is the CLI's list; a copy that fails to load is not retried (omp.mjs remembers it).
 let drift;
 async function syncDrift(cliVersion){
  if(ompSource)return;
  let sdk;try{sdk=await Promise.all([ctx.omp?.sdkVersion?.(),ctx.omp?.sdkSkippedVersion?.()]);}catch{return;}
  if(!sdkDrift(cliVersion,...sdk))return;
  drift??=syncOmpSdk({entry:ompEntry,dataDir}).then(r=>{if(r.status==='installed')restartWhenIdle();return r;}).catch(()=>{}).finally(()=>{drift=undefined;});
 }
 // `omp models --json` is the CLI's list; sessions run the SDK this process loaded, which can be older (a CLI updated since
 // the companion started). Models that SDK does not know would fail with "Model not found", so the picker leaves them out.
 async function readModels(){
  const [{stdout},known,cli]=await Promise.all([execOmp(['models','--json'],{timeout:60000,maxBuffer:64*1024*1024,windowsHide:true}),Promise.resolve(ctx.omp?.sdkModels?.()).catch(()=>null),ompSource?null:readCliVersion(ompEntry).catch(()=>null)]);
  if(cli?.version)syncDrift(cli.version);
  const sdk=Array.isArray(known)&&known.length?new Set(known):null;
  const models=(JSON.parse(stdout).models||[]).filter(m=>!m.kind||m.kind==='chat').map(m=>({selector:m.selector||`${m.provider}/${m.id}`,provider:m.provider,id:m.id,name:m.name||m.id,reasoning:!!m.reasoning,thinking:Array.isArray(m.thinking)?m.thinking:[],contextWindow:m.contextWindow,fast:fastCapable(m)})).filter(m=>!sdk||sdk.has(`${m.provider}/${m.id}`));
  const {roles,defaultThinking}=await modelRoles();
  modelCache={at:Date.now(),data:{models,roles,defaultThinking,thinkingLevels:THINKING}};return modelCache.data;
 }
 return {agentDir,setAdvisorModel,runUpdate,listSettings,changeSetting,advisorConfig,listModels,get modelCache(){return modelCache;}};
}

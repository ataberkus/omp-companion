// Run from the checkout being measured with Node 24 --expose-gc.
// No credentials, remote engines or existing workspaces are needed.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

if (!global.gc) throw new Error('Run with node --expose-gc.');
const dir = await mkdtemp(join(tmpdir(),'omp-measure-'));
const dataDir = join(dir,'state');
await mkdir(dataDir);
Object.assign(process.env, {
 HOME:dir, USERPROFILE:dir, OMP_WEB_DATA_DIR:dataDir, OMP_WEB_NO_OPEN:'1', OMP_WEB_NO_UPDATE:'1',
 OMP_WEB_PORT:'24895', OMP_SESSIONS_DIR:join(dir,'sessions'), PI_CODING_AGENT_DIR:join(dir,'agent'),
 CLAUDE_CONFIG_DIR:join(dir,'claude'), CODEX_HOME:join(dir,'codex'),
});
const {createCompanion} = await import(pathToFileURL(join(process.cwd(),'companion/server.mjs')));
const {fakeOmp} = await import(pathToFileURL(join(process.cwd(),'tests/fake-omp.mjs')));
const at = new Date().toISOString();
async function listen(app) {
 app.server.listen(0,'127.0.0.1');
 await once(app.server,'listening');
 return 'http://127.0.0.1:' + app.server.address().port;
}
async function startup() {
 const sessions=[],digests={};
 let bytes=0;
 await mkdir(join(dataDir,'transcripts'));
 for(let i=0;i<1075;i++){
  const id='s'+i;
  const text=JSON.stringify(Array.from({length:64},(_,j)=>({id:id+'m'+j,role:j%2?'assistant':'user',text:'a'.repeat(6550),at})));
  await writeFile(join(dataDir,'transcripts',id+'.json'),text);
  bytes+=Buffer.byteLength(text);
  digests[id]=createHash('sha1').update(text).digest('base64');
  sessions.push({id,projectId:'p',title:id,cwd:dir,status:'paused',createdAt:at,updatedAt:at});
 }
 await writeFile(join(dataDir,'transcript-digests.json'),JSON.stringify(digests));
 await writeFile(join(dataDir,'workspace.json'),JSON.stringify({projects:[{id:'p',name:'P',path:dir}],sessions,activity:[]}));
 console.log({sessions:sessions.length,bytes});
 for(let i=0;i<4;i++){
  global.gc();
  const t=performance.now();
  const app=await createCompanion({dataDir,omp:fakeOmp(),deferStart:true});
  try {
   const url=await listen(app), ready=performance.now();
   const res=await fetch(url+'/api/state?session=s1&since=&store=',{headers:{Authorization:'Bearer '+app.token}});
   await res.text();
   if(!res.ok) throw new Error('State request failed.');
   console.log(JSON.stringify({iteration:i,readyMs:Math.round(ready-t),stateMs:Math.round(performance.now()-t),rssMiB:Math.round(process.memoryUsage.rss()/1048576)}));
   await app.start();
   if(i===0&&app.migrate) await app.migrate();
  } finally { await app.close(); }
 }
}
async function memory() {
 if(process.platform!=='linux') throw new Error('RSS collection uses /proc on Linux.');
 const children=[];
 async function spawnHost(build) {
  const id=randomUUID();
  const child=spawn(process.execPath,['tests/session-host-fixture.mjs'],{stdio:'ignore',env:{...process.env,OMP_SESSION_HOST:JSON.stringify({id,token:randomUUID(),build,dataDir})}});
  children.push(child);
  for(let i=0;i<400;i++){
   const r=await readFile(join(dataDir,'host',id+'.json'),'utf8').then(JSON.parse,()=>null);
   if(r)return r;
   await delay(25);
  }
  child.kill();
  throw new Error('Session host did not start.');
 }
 const sessionHost=process.argv.includes('--inline')?false:{spawnHost,build:'bench'};
 const app=await createCompanion({dataDir,omp:fakeOmp({prompt(){this.emit({type:'agent_start'});return {agentInvoked:true};}}),sessionHost,restart:async()=>async()=>{}});
 const cwd=join(dir,'project');
 try {
  await mkdir(cwd);
  const url=await listen(app);
  app.store.projects.push({id:'p',name:'P',path:cwd});
  for(let i=1;i<=10;i++){
   const s={id:'s'+i,title:'test',renamed:true,engine:'omp',status:'paused',projectId:'p',cwd,messages:[],createdAt:at};
   app.store.sessions.push(s);
   const res=await fetch(url+'/api/sessions/'+s.id+'/command',{method:'POST',headers:{authorization:'Bearer '+app.token,'content-type':'application/json'},body:JSON.stringify({type:'prompt',message:'stay running'})});
   if(!res.ok) throw new Error(await res.text());
   await res.text();
   if(![1,5,10].includes(i))continue;
   await delay(500);global.gc();
   const pids=[process.pid,...children.filter(c=>c.exitCode===null).map(c=>c.pid)];
   const rss=await Promise.all(pids.map(async pid=>Number((await readFile('/proc/'+pid+'/status','utf8')).match(/VmRSS:\s+(\d+)/)[1])));
   console.log(JSON.stringify({sessions:i,hosts:pids.length-1,parentMiB:Math.round(rss[0]/1024),totalMiB:Math.round(rss.reduce((a,b)=>a+b)/1024)}));
  }
 } finally { await app.close(); }
}
try {
 if(process.argv.includes('--memory')) await memory();
 else await startup();
} finally { await rm(dir,{recursive:true,force:true}); }

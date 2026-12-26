import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';

async function fixture(t, spend=0) {
 const dataDir = await mkdtemp(join(tmpdir(),'omp-tasks-'));
 // This PC's own OMP spend (~/.omp/stats.db) is not the test's.
 for(const k of ['HOME','USERPROFILE']){const was=process.env[k];process.env[k]=dataDir;t.after(()=>{if(was===undefined)delete process.env[k];else process.env[k]=was;});}
 const prompts=[];
 let app;
 const omp=fakeOmp({
  prompt({message,id}) {
   prompts.push(message);
   this.emit({type:'prompt_result',status:'completed',id,sessionSettled:true});
   return {agentInvoked:true};
  },
 });
 if(spend) await writeFile(join(dataDir,'claude-spend.json'),JSON.stringify({v:1,rows:[{at:Date.now(),cost:spend,model:'claude-code/test'}]}));
 async function open(){
  app=await createCompanion({dataDir,deferStart:true,omp});
  app.server.listen(0,'127.0.0.1');
  await once(app.server,'listening');
 }
 t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 await open();
 app.store.projects.push({id:'p',name:'Project',path:dataDir});
 for (const engine of ['omp','codex','claude','agy']) app.store.sessions.push({id:engine,projectId:'p',title:engine,engine,cwd:dataDir,renamed:true,status:'paused',messages:[],createdAt:new Date().toISOString()});
 const call=async(path,body,status=200,token=app.token,extra={})=>{
  const r=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/'+path,{method:body?'POST':'GET',
   headers:{authorization:'Bearer '+token,'content-type':'application/json',...extra},body:body&&JSON.stringify(body)});
  const value=await r.json();
  assert.equal(r.status,status,JSON.stringify(value));return value;
 };
 const task=(sessionId='omp',opts={})=>call('automations',{action:'create',name:'Check',sessionId,prompt:'Use the saved prompt',minutes:0,...opts});
 return { call,task,prompts,restart:async()=>{await app.close();await open();await app.start();} };
}
test('hooks authorize one stored task, ignore the payload and stop immediately on revocation',async t=>{
 const {call,task,prompts}=await fixture(t);
 const saved=await task(), other=await task();
 const {key}=await call('automations',{id:saved.id,action:'rotate'});
 assert.ok(!JSON.stringify(await call('automations')).includes(key));
 await call('state',undefined,401,key);
 const path='hooks/'+saved.id, payload={prompt:'Injected text',id:other.id};
 await call(path,payload,401);
 await call('hooks/'+other.id,payload,401,key);
 await call(path,payload,202,key);
 assert.deepEqual(prompts,['Use the saved prompt']);
 await call('automations',{id:saved.id,action:'revoke'});
 await call(path,payload,401,key);
 const audit=(await call('devices')).audit;
 assert.ok(audit.some(row=>row.sessionId==='omp'&&row.action==='automation/run'));
 assert.ok(!JSON.stringify(audit).includes('Use the saved prompt'));
});
test('all engines can schedule tasks and a missed interval catches up once across restarts',async t=>{
 const {task,call,prompts,restart}=await fixture(t);
 for(const id of ['agy','claude','codex'])assert.equal((await task(id,{minutes:120})).engine,id);
 await task('omp',{minutes:60,first:Date.now()-10*3600000});
 await restart();
 for(let i=0;i<100&&!prompts.length;i++)await wait(30);
 assert.deepEqual(prompts,['Use the saved prompt']);
 assert.ok((await call('automations')).tasks.every(x=>x.due>Date.now()));
 await restart();await wait(120);
 assert.equal(prompts.length,1);
});
test('daily and monthly limits warn at 80%, stop scheduled and webhook work and require explicit manual confirmation',async t=>{
 const {task,call,prompts,restart}=await fixture(t,8);
 const warning=await call('budget',{daily:10,monthly:50});
 assert.ok(warning.warning && !warning.blocked);
 assert.ok(warning.unknown.includes('Antigravity CLI'));
 assert.ok((await call('budget',{daily:0,monthly:8})).blocked);
 const saved=await task('omp',{minutes:60,first:Date.now()-10000});
 const {key}=await call('automations',{id:saved.id,action:'rotate'});
 await restart();await wait(100);
 await call('hooks/'+saved.id,{},402,key);
 const raw={type:'prompt',message:'Manual message'};
 assert.equal((await call('sessions/omp/command',raw,402)).code,'BUDGET_LIMIT');
 assert.equal(prompts.length,0);
 await call('sessions/omp/command',raw,200,undefined,{'X-OMP-Budget':'confirm'});
 assert.deepEqual(prompts,[raw.message]);
 assert.ok((await call('state')).budget.blocked);
 await call('budget',{daily:0,monthly:0});
 assert.ok(!(await call('budget')).blocked);
});

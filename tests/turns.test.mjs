import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createCompanion } from '../companion/server.mjs';
import { openDatabase } from '../companion/storage/database.mjs';
import { createSessionCommand } from '../companion/sessions/session-command.mjs';
import { createTurns } from '../companion/sessions/turns.mjs';
import { fakeOmp } from './fake-omp.mjs';

for (const git of [false,true]) test('turns include shell writes, detect concurrent edits and support per-file redo ' + (git ? 'with Git' : 'without Git'), async t => {
 const dir = await mkdtemp(path.join(tmpdir(),'omp-turn-'));
 const cwd = path.join(dir,'project'), dataDir = path.join(dir,'data');
 await mkdir(cwd);
 const write = (name,bytes) => writeFile(path.join(cwd,name),bytes);
 const read = name => readFile(path.join(cwd,name),'utf8');
 await write('edit','one');
 await write('delete','lost');
 await write('.gitignore','secret\n');
 await write('secret','initial');
 const run = (...args) => execFileSync('git',args,{cwd,windowsHide:true});
 if (git) { run('init','-q'); run('add','edit'); }
 const index = git && await readFile(path.join(cwd,'.git','index'));
 const omp = fakeOmp({
  prompt({id}) {
   execFileSync(process.execPath,['-e',`const fs=require('node:fs');fs.writeFileSync('edit','two');fs.unlinkSync('delete');fs.writeFileSync('new','created');fs.writeFileSync('secret','ignored');`],{cwd});
   this.emit({type:'prompt_result',id,status:'completed',sessionSettled:true});
   return {agentInvoked:true};
  },
 });
 let app;
 async function open() {
  app = await createCompanion({dataDir,omp,deferStart:true});
  app.server.listen(0,'127.0.0.1');
  await once(app.server,'listening');
 }
 t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
 await open();
 app.store.projects.push({id:'project',name:'P',path:cwd});
 app.store.sessions.push({id:'s',title:'Test',renamed:true,cwd,projectId:'project',status:'paused',messages:[],createdAt:new Date().toISOString()});
 const call = async (route,body,status=200) => {
  const res = await fetch('http://127.0.0.1:'+app.server.address().port+'/api/'+route,{
   method:body?'POST':'GET',headers:{authorization:'Bearer '+app.token,'content-type':'application/json'}, body:body && JSON.stringify(body),
  });
  const json = await res.json();
  assert.equal(res.status,status,JSON.stringify(json));
  return json;
 };
 await call('sessions/s/command',{type:'prompt',message:'change files'});
 const history = await call('turns?id=s');
 const [turn] = history.turns;
 assert.ok(turn,JSON.stringify(history));
 assert.deepEqual(turn.files.map(x=>x.path).sort(),['delete','edit','new']);
 assert.deepEqual(turn.excluded,['secret']);
 const undo = {id:'s',turn:turn.id,action:'undo'};
 await write('edit','external');
 const first = await call('turns',undo);
 assert.deepEqual(first.conflicts,['edit']);
 assert.equal(await read('new'),'created');
 await write('edit','other session');
 const second = await call('turns',{...undo,force:true,confirmation:first.confirmation});
 assert.equal(second.ok,false);
 assert.equal(await read('edit'),'other session');
 await call('turns',{...undo,paths:['../outside']},409);
 await call('turns',{...undo,paths:['delete']});
 assert.equal(await read('delete'),'lost');
 assert.equal(await read('edit'),'other session');
 await app.close(); await open();
 const check = await call('turns',undo);
 assert.equal((await call('turns',{...undo,force:true,confirmation:check.confirmation})).ok,true);
 assert.equal(await read('edit'),'one');
 await assert.rejects(read('new'),{code:'ENOENT'});
 assert.equal(await read('secret'),'ignored');
 await call('turns',{...undo,action:'redo'});
 assert.equal(await read('edit'),'two');
 assert.equal(await read('new'),'created');
 await assert.rejects(read('delete'),{code:'ENOENT'});
 if (git) assert.deepEqual(await readFile(path.join(cwd,'.git','index')),index);
 if (process.platform !== 'win32') {
  await rename(path.join(cwd,'edit'),path.join(dir,'outside'));
  await symlink(path.join(dir,'outside'),path.join(cwd,'edit'));
  await call('turns',undo,409);
  assert.equal(await read('edit'),'two');
 }
});

test('turns never capture the companion workspace through a directory alias', async t => {
 const dir = await mkdtemp(path.join(tmpdir(),'omp-turn-alias-'));
 const cwd = path.join(dir,'project'), alias = path.join(dir,'linked'), dataDir = path.join(alias,'data');
 let source;
 t.after(async () => { source?.close(); await rm(dir,{recursive:true,force:true,maxRetries:3}); });
 await mkdir(cwd);
 await symlink(cwd,alias,process.platform === 'win32' ? 'junction' : 'dir');
 await mkdir(dataDir);
 await writeFile(path.join(dataDir,'connection-token'),'private');
 await writeFile(path.join(cwd,'edit'),'one');
 source = await openDatabase(dataDir);
 const turns = createTurns({...source,dataDir});
 const saved = id => JSON.parse(source.db.prepare('SELECT snapshot FROM turns WHERE session=?').get(id).snapshot);
 const project = {id:'project',cwd};
 await turns.beginTurn(project);
 assert.deepEqual(saved(project.id).before.map(([name]) => name),['edit']);
 await writeFile(path.join(cwd,'edit'),'two');
 await writeFile(path.join(dataDir,'connection-token'),'changed');
 await turns.finishTurn(project);
 assert.deepEqual(saved(project.id).files.map(f => f.path),['edit']);
 await turns.beginTurn({id:'self',cwd:dataDir});
 assert.ok(saved('self').warning);
 assert.equal(saved('self').before,undefined);
});

test('interrupting a pending snapshot never dispatches the prompt or reports a session failure', async () => {
 for (const reason of ['restart', 'quit', 'stop']) for (const resume of [false,true]) {
  const s = {id:'run', status:'queued', messages:[]};
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let sends = 0, finished = 0;
  const runner = {alive:true, async abort() {}, async state() { return {}; }, async prompt() { sends++; }};
  const ctx = {
   dataDir:tmpdir(), store:{accountChoices:{}}, runners:new Map([[s.id,runner]]), async start() { return runner; },
   async beginTurn() { started.resolve(); await release.promise; },
   finishTurn() { finished++; }, attention() { assert.fail('An interrupted snapshot is not a failure'); },
   append(s,role,text,id) { const m = {role,text,id}; s.messages.push(m); return m; },
   async persist() {}, cancelResume() {}, dropSteers() {},
  };
  const {command,releaseDialogs} = createSessionCommand(ctx);
  const pending = command(s,{type:'prompt',message:'Continue',resume});
  await Promise.race([started.promise, pending.then(() => assert.fail('A snapshot should precede the prompt'))]);
  assert.equal(s.status, 'queued');
  if (reason === 'stop') releaseDialogs(s, 'abort');
  else {
   ctx.pausing = 1;
   ctx.closing = reason === 'quit';
   runner.alive = false;
   s.status = 'paused';
  }
  release.resolve();
  if (resume) await pending;
  else await assert.rejects(pending, {status:409,message:/before the message was sent/});
  if (reason === 'stop') await command(s,{type:'abort'});
  assert.equal(sends,0);
  assert.equal(finished,1);
  assert.deepEqual(s.messages,[]);
  assert.equal(s.status, 'paused');
  assert.equal(s.error,undefined);
 }
});

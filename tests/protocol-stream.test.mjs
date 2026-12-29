import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv from 'ajv/dist/2020.js';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';
import { protocol, protocolExamples as examples } from '../companion/core/protocol.mjs';

const validate=new Ajv({strict:false}).compile(protocol);
const valid=value=>assert.ok(validate(value),JSON.stringify(validate.errors));
test('shared protocol examples and invalid revisions',()=>{
 for(const example of protocol.examples)valid(example);
 assert.ok(!validate({...examples.page,hasMore:'no'}));
 const broken=structuredClone(examples.delta);
 broken.tx.orderEdit.drop=-1;
 assert.ok(!validate(broken));
 assert.ok(!validate({sx:{epoch:'bad',rev:'2'}}));
 assert.ok(!validate({error:'Something went wrong.'}));
});

test('state stream resumes a delta, falls back on epoch mismatch and closes when revoked',{timeout:12000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'omp-push-'));
 const app=await createCompanion({dataDir:dir,omp:fakeOmp(),deferStart:true});
 const sockets=new Set();
 t.after(async()=>{for(const ws of sockets)ws.close();await app.close();await rm(dir,{recursive:true,force:true});});
 app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const addr='127.0.0.1:'+app.server.address().port;
 async function call(path,body,token=app.token){
  const r=await fetch('http://'+addr+'/api/'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,'content-type':'application/json','X-OMP-Protocol':'2'},body:JSON.stringify(body)});
  assert.equal(r.headers.get('X-OMP-Protocol'),'2');
  return r.json();
 }
 const served=await call('protocol');
 assert.deepEqual(served,protocol);
 assert.equal(new Ajv({strict:false}).validateSchema(served),true);
 valid(await call('not-found'));
 const s={...examples.state.sx.changed[0],messages:examples.state.tx.messages.slice()};
 app.store.sessions.push(s);
 const page=await call('sessions/s/messages?around=m&limit=1');
 valid(page);assert.equal(page.messages[0].id,'m');
 const {token,device}=await call('devices',{name:'Phone',role:'read'});
 const next=async ws=>JSON.parse((await once(ws,'message'))[0].data);
 async function connect(store='',since=''){
  const {ticket}=await call('stream-ticket',{},token);
  const ws=new WebSocket('ws://'+addr+'/api/stream','omp.v2.'+ticket);
  sockets.add(ws);await once(ws,'open');
  const message=next(ws);
  ws.send(JSON.stringify({session:'s',store,since,request:1,limit:80}));
  const reply=await message;valid(reply);assert.equal(reply.request,1);
  return [ws,reply];
 }
 const [first,full]=await connect();
 assert.equal(full.tx.messages[0].id,'m');
 const ended=once(first,'close');first.close();await ended;
 s.messages.push({...s.messages[0],id:'n',text:'new'});
 const cursor=v=>v.epoch+'.'+v.rev;
 const [second,delta]=await connect(cursor(full.sx),cursor(full.tx));
 assert.deepEqual(delta.tx.changed.map(m=>m.id),['n']);
 assert.ok(!delta.tx.messages);
 const [third,reset]=await connect('old.10','old.10');
 assert.equal(reset.tx.messages.length,2);
 const pushed=next(third);
 await call('pin',{key:'s:s',pinned:true});
 assert.deepEqual((await pushed).sx.top.pinned,['s:s']);
 const revoked=Promise.all([once(second,'close'),once(third,'close')]);
 await call('devices/revoke',{id:device.id});
 await revoked;
});

test('the shipped browser merges the same example that Swift decodes', async () => {
 const { clientHeaders } = await import('../local-dist/core/protocol.js');
 const { createRevisions } = await import('../local-dist/core/revisions.js');
 assert.equal(clientHeaders['X-OMP-Protocol'],String(protocol.version));
 assert.deepEqual(clientHeaders['X-OMP-Capabilities'].split(','),protocol.capabilities);
 const S={txPrev:new Map()};
 const {mergeStore,mergeTx}=createRevisions({S,isStuck:()=>true,pageLoads:new Set()});
 const view=examples.state.tx.session, st=mergeStore(structuredClone(examples.state),view);
 assert.ok(mergeTx(st,view,true));
 assert.equal(S.sx.rev,examples.state.sx.rev);
 assert.deepEqual(st.sessions.find(s=>s.id===view).messages,examples.state.tx.messages);
 const change=mergeStore(structuredClone(examples.delta),view);
 assert.ok(mergeTx(change,view,true,S.tx));
 assert.deepEqual(change.sessions[0].messages.map(m=>m.id),['m','n']);
 assert.equal(change.sessions[0].messages[0].id,examples.page.messages[0].id);
});

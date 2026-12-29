import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '../companion/storage/store.mjs';

test('a streamed update serializes only its changed row and nested edits survive reordering and restart', async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'omp-dirty-'));
 t.after(()=>rm(dataDir,{recursive:true,force:true}));
 let st=await openStore({dataDir});
 try {
  const messages=Array.from({length:1000},(_,i)=>({id:'m'+i,role:'assistant',text:'a'.repeat(1000)}));
  messages[2].tool={files:[{path:'file',diff:'old'}]};
  const s={id:'s',messages};
  st.store.sessions.push(s);
  await st.persist(s);
  const stringify=JSON.stringify, log=[], rows=new Set(messages);
  JSON.stringify=function(item,...args){
   if(rows.has(item))log.push(item.id);
   return stringify(item,...args);
  };
  try {
   messages.at(-1).text+='!';
   await st.persist(s);
  } finally {JSON.stringify=stringify;}
  assert.equal(log.length,1);
  assert.equal(log[0],'m999');
  messages[2].tool.files[0].diff='nested';
  await st.persist(s);
  assert.equal(JSON.parse(st.db.prepare('SELECT json FROM messages WHERE session=? AND pos=2').get(s.id).json).tool.files[0].diff,'nested');
  messages.splice(1,1);
  messages.unshift(messages.pop());
  await st.persist(s);
  st.closeStore();
  st=await openStore({dataDir});
  const [saved]=st.store.sessions;
  assert.deepEqual(st.unreadEdits(saved),[{path:'file'}]);
  assert.deepEqual(saved.messages,messages);
 } finally {st.closeStore();}
});

test('rolled-back position updates are retried on the next save',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'omp-retry-'));
 t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const st=await openStore({dataDir});
 try {
  const s={id:'s',messages:[{id:'m',role:'user',text:'one'}]};
  st.store.sessions.push(s);
  await st.persist(s);
  st.db.exec("CREATE TRIGGER refuse_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  s.messages[0].text='two';
  await assert.rejects(st.persist(s),/test rollback/);
  st.db.exec('DROP TRIGGER refuse_update');
  await st.persist([]);
  assert.equal(JSON.parse(st.db.prepare('SELECT json FROM messages').get().json).text,'two');
 } finally { st.closeStore(); }
});

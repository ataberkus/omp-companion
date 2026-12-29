import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '../companion/storage/store.mjs';

async function seed(t) {
 const dataDir=await mkdtemp(join(tmpdir(),'omp-upgrade-'));
 t.after(()=>rm(dataDir,{force:true,recursive:true}));
 await mkdir(join(dataDir,'transcripts'));
 const sessions=['a','b','bad'].map(id=>({id,status:'paused',title:id}));
 await writeFile(join(dataDir,'workspace.json'),JSON.stringify({projects:[],sessions,activity:[]}));
 for(const {id} of sessions)await writeFile(join(dataDir,'transcripts',id+'.json'),id==='bad'?'[':JSON.stringify([{id,role:'user',text:id}]));
 return {dataDir};
}
test('an interrupted migration resumes by session, keeps v1 intact and refuses concurrent writers',async t=>{
 const ctx=await seed(t);
 const file=join(ctx.dataDir,'workspace.json'),v1=await readFile(file,'utf8');
 let st=await openStore(ctx);
 await st.persist();
 assert.equal(st.db.prepare('SELECT count(*) n FROM messages').get().n,0);
 await assert.rejects(openStore(ctx),/already open/);
 const s=st.store.sessions[0];
 s.messages.push({id:'new',text:'after upgrade',role:'assistant'});
 await st.persist(s);
 assert.equal(st.migration.done,1);
 st.closeStore();
 st=await openStore(ctx);
 await st.migrate();
 assert.equal(st.migration.done,2);
 assert.equal(st.migration.damaged,1);
 assert.ok(st.store.sessions.every(st.unread));
 assert.deepEqual(st.store.sessions[0].messages.map(m=>m.id),['a','new']);
 assert.equal(st.store.sessions[1].messages[0].text,'b');
 assert.match(st.store.sessions[2].messages[0].text,/damaged/);
 st.closeStore();
 assert.equal(await readFile(file,'utf8'),v1);
 assert.equal(await readFile(join(ctx.dataDir,'transcripts/bad.json'),'utf8'),'[');
 assert.equal(JSON.parse(await readFile(join(ctx.dataDir,'transcripts/a.json'))).length,1);
 // A rolled-back 1.x build cannot write to SQLite. Stop v2 before it accepts a divergent save.
 await writeFile(file,JSON.stringify({...JSON.parse(v1),rolledBack:true}));
 await assert.rejects(openStore(ctx),/1.x workspace changed/);
});
test('messages page across the old limit and a native file restores a dropped prompt',async t=>{
 const ctx=await seed(t),file=join(ctx.dataDir,'omp.jsonl'),meta=join(ctx.dataDir,'workspace.json');
 const state=JSON.parse(await readFile(meta));
 const list=Array.from({length:703},(_,i)=>({id:'m'+i,role:i?'assistant':'user',text:'line '+i}));
 state.sessions[0].sessionFile=file;
 await writeFile(meta,JSON.stringify(state));
 await writeFile(file,list.map(m=>JSON.stringify({type:'message',id:m.id,message:{role:m.role,content:m.text}})).join('\n'));
 await writeFile(join(ctx.dataDir,'transcripts/a.json'),JSON.stringify(list.slice(-600)));
 let st=await openStore(ctx);
 await st.migrate();await st.persist();st.closeStore();
 st=await openStore(ctx);
 const s=st.store.sessions[0];
 assert.equal(st.page(s,'m100',100).messages[0].text,'line 0');
 assert.equal(st.page(s,'m100',100).hasMore,false);
 assert.equal(st.page(s,null,80).messages[0].id,'m623');
 assert.equal(st.page(s,null,80).historyIncomplete,false);
 assert.ok(st.unread(s));
 st.closeStore();
});

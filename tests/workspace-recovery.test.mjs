import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '../companion/storage/store.mjs';

async function upgraded(t) {
 const base=await mkdtemp(join(tmpdir(),'omp-backup-'));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const dataDir=join(base,'original'), copy=join(base,'restore');
 await mkdir(join(dataDir,'transcripts'),{recursive:true});
 await writeFile(join(dataDir,'workspace.json'),JSON.stringify({projects:[],sessions:[{id:'s'}]}));
 await writeFile(join(dataDir,'transcripts','s.json'),JSON.stringify([{id:'old',role:'user',text:'first'}]));
 const st=await openStore({dataDir});
 try {
  await st.migrate();
  const [s]=st.store.sessions;
  s.messages.push({id:'new',role:'assistant',text:'second'});
  await st.persist(s);
 } finally { st.closeStore(); }
 await cp(dataDir,copy,{recursive:true,preserveTimestamps:true});
 return {dataDir,copy};
}

test('an exact copy of a migrated workspace reopens with its V2 rows and keeps guarding later edits',async t=>{
 const {copy}=await upgraded(t);
 const st=await openStore({dataDir:copy});
 try {
  assert.deepEqual(st.store.sessions[0].messages.map(m=>m.id),['old','new']);
  await st.persist();
 } finally { st.closeStore(); }
 const file=join(copy,'workspace.json');
 await writeFile(file,(await readFile(file,'utf8'))+' ');
 await assert.rejects(openStore({dataDir:copy}),/1.x workspace changed/);
});

test('a restore rejects changed, missing and additional legacy transcripts',async t=>{
 const {copy}=await upgraded(t);
 const file=join(copy,'transcripts','s.json'), original=await readFile(file,'utf8');
 await writeFile(file,original.replace('first','other'));
 await assert.rejects(openStore({dataDir:copy}),/1.x workspace changed/);
 await rm(file);
 await assert.rejects(openStore({dataDir:copy}),/1.x workspace changed/);
 await writeFile(file,original);
 await writeFile(join(copy,'transcripts','extra.json'),'[]');
 await assert.rejects(openStore({dataDir:copy}),/1.x workspace changed/);
});

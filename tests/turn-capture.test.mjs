import test from 'node:test';
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import files from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { openDatabase } from '../companion/database.mjs';
import { createTurns } from '../companion/turns.mjs';

test('end-of-turn capture skips identical small files and keeps changed bytes, modes and large files',async t=>{
 const root=await files.mkdtemp(join(tmpdir(),'omp-capture-'));
 const cwd=join(root,'project'), dataDir=join(root,'data');
 await files.mkdir(cwd);
 await files.mkdir(dataDir);
 const source=await openDatabase(dataDir);
 t.after(async()=>{source.close();await files.rm(root,{recursive:true,force:true});});
 const capture=createTurns({...source,dataDir});
 const session={id:'s',cwd};
 await files.writeFile(join(cwd,'same'),'same');
 await files.writeFile(join(cwd,'empty'),'');
 await files.writeFile(join(cwd,'changed'),'same size');
 await files.writeFile(join(cwd,'big'),Buffer.alloc(400000,1));
 if(process.platform!=='win32')await files.writeFile(join(cwd,'mode'),'same',{mode:0o600});
 await capture.beginTurn(session);
 await files.writeFile(join(cwd,'changed'),'new bytes');
 await files.writeFile(join(cwd,'big'),Buffer.alloc(400000,2));
 if(process.platform!=='win32')await files.chmod(join(cwd,'mode'),0o700);
 const copy=files.copyFile, copied=[];
 try{
  files.copyFile=async(file,...args)=>{copied.push(basename(file));return copy(file,...args);};
  syncBuiltinESMExports();
  await capture.finishTurn(session);
 }finally{files.copyFile=copy;syncBuiltinESMExports();}
 const turn=JSON.parse(source.db.prepare('SELECT snapshot FROM turns').get().snapshot);
 assert.deepEqual(turn.excluded,[]);
 assert.deepEqual(turn.files.map(f=>f.path).sort(),process.platform==='win32'?['big','changed']:['big','changed','mode']);
 assert.ok(!copied.includes('same')&&!copied.includes('empty'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

test('Undo in the dashboard asks again for a conflicting file and can redo it', {timeout:60000}, async t => {
 const {dir, browser, createCompanion, fakeOmp} = await browserFixture(t);
 const cwd = join(dir,'project'), file = join(cwd,'welcome.md');
 await mkdir(cwd);
 const omp = fakeOmp({async prompt({id}) {
  await writeFile(file,'after');
  this.emit({type:'prompt_result',id,status:'completed',sessionSettled:true});
  return {agentInvoked:true};
 }});
 const app = await createCompanion({omp,exposeToken:true});
 app.store.projects.push({id:'p',name:'Project',path:cwd});
 app.server.listen(0,'127.0.0.1');
 await once(app.server,'listening');
 const base = 'http://127.0.0.1:'+app.server.address().port;
 for (const width of [1360,390]) {
  const id = 's'+width;
  app.store.sessions.push({id,title:'Files',renamed:true,cwd,projectId:'p',status:'paused',messages:[],createdAt:new Date().toISOString()});
  await writeFile(file,'before');
  const r = await fetch(base+'/api/sessions/'+id+'/command',{method:'POST',body:JSON.stringify({type:'prompt',message:'Edit the greeting'}),headers:{authorization:'Bearer '+app.token,'content-type':'application/json'}});
  assert.equal(r.status,200);
  const done = await fetch(base+'/api/turns?id='+id,{ headers:{ authorization:'Bearer '+app.token } });
  assert.equal((await done.json()).turns[0].files[0].conflict,false);
  await writeFile(file,'manual');
  const page = await browser.newPage({viewport:{width,height:820}});
  page.setDefaultTimeout(8000);
  await page.goto(base+'/#/s/'+id);
  const button = name => page.getByRole('button',{name,exact:true});
  await button('More').click();
  await page.getByText('Folder and git',{exact:true}).click();
  await button('Undo or redo file changes…').click();
  await button('Undo').click();
  await button('Continue').click();
  await button('Replace files').waitFor();
  assert.equal(await readFile(file,'utf8'),'manual');
  await button('Replace files').click();
  await button('Redo').click();
  assert.equal(await readFile(file,'utf8'),'before');
  await button('Continue').click();
  await button('Undo').waitFor();
  assert.equal(await readFile(file,'utf8'),'after');
  await page.close();
 }
});

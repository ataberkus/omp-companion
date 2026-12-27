import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

test('tasks, one-time webhook keys and manual budget approval work on desktop and phone', {timeout:60000}, async t => {
 const {dataDir,dir,browser,createCompanion,fakeOmp}=await browserFixture(t);
 await mkdir(dataDir,{recursive:true});
 await writeFile(join(dataDir,'claude-spend.json'),JSON.stringify({v:1,rows:[{model:'claude-code/example',at:Date.now(),cost:7}]}));
 const prompts=[];
 const app=await createCompanion({exposeToken:true,omp:fakeOmp({prompt({message,id}){
  prompts.push(message);
  this.emit({type:'prompt_result',id,status:'completed',sessionSettled:true});
  return {agentInvoked:true};
 }})});
 app.store.projects.push({id:'p',name:'P',path:dir});
 app.server.listen(0,'127.0.0.1');
 await once(app.server,'listening');
 for(const width of [1360,390]){
  const page=await browser.newPage({viewport:{width,height:844}}), errors=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror',err=>errors.push(err.message));
  const id='session-'+width;
  app.store.sessions.push({id,title:id,cwd:dir,projectId:'p',status:'paused',messages:[],renamed:true,createdAt:new Date().toISOString()});
  await page.goto('http://127.0.0.1:'+app.server.address().port+'/#/s/'+id);
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('More').click();
  await page.locator('#topbar summary').filter({hasText:'App and PC'}).click();
  await button('Tasks & budgets…').click();
  await page.getByLabel('Task name').fill(id);
  await page.getByLabel('Saved prompt').fill('Check the build');
  await page.getByLabel('Repeat every').fill('0');
  await button('Create task').click();
  await page.locator('[data-task] summary').filter({hasText:id}).click();
  await button('Create webhook key').click();
  await page.locator('#choice button[type=submit]').click();
  const header=page.getByLabel('Webhook authorization header');
  assert.match(await header.inputValue(),/^Authorization: Bearer hook_/);
  assert.ok(await page.locator('.modal-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.getByLabel(/Daily ·/).fill('5');
  await button('Save limits').click();
  await page.getByText('Limit reached. Automatic work is paused.',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#input').fill(id);
  await page.locator('#input').press('Enter');
  await button('Send anyway').waitFor();
  assert.ok(!prompts.includes(id));
  const delivered=page.waitForResponse(r=>r.url().includes('/command') && r.request().postDataJSON()?.message===id && r.ok());
  await button('Send anyway').click();
  await delivered;
  assert.equal(prompts.filter(p=>p===id).length,1);
  assert.deepEqual(errors,[]);
  await page.close();
 }
});

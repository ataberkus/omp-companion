import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

test('a repository recipe is presented as a suggestion, and explicitly approved', async t => {
 const { dir, browser, createCompanion, fakeOmp } = await browserFixture(t);
 await writeFile(join(dir,'.omp-worktree.json'),JSON.stringify({command:'npm ci',files:['.env']}));
 const app = await createCompanion({ omp: fakeOmp(), exposeToken: true });
 app.server.listen(0,'127.0.0.1');
 await once(app.server,'listening');
 const page = await browser.newPage({viewport:{width:1344,height:800}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.setDefaultTimeout(10000);
 // Simulate a repository without creating a branch or a worktree.
 await page.route('**/api/browse?*',async route => {
  const response = await route.fetch();
  const json = await response.json();
  await route.fulfill({response,json:{...json,isGit:true,isolation:'worktree'}});
 });
 await page.goto('http://127.0.0.1:'+app.server.address().port);
 const field=page.getByLabel('Folder path');
 await field.fill(dir); await field.press('Enter');
 await page.getByRole('button',{name:'Attach, engine and options'}).click();
 await page.getByRole('checkbox',{name:'Work in an isolated git worktree'}).check();
 await page.getByRole('button',{name:'Worktree setup…'}).click();
 await page.getByText('Suggested by .omp-worktree.json',{exact:false}).waitFor();
 assert.equal(await page.getByLabel('Setup command').inputValue(),'npm ci');
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:'Review and save…'}).click();
 await page.getByRole('button',{name:'Approve and save'}).click();
 await page.getByText('Saved worktree setup').waitFor();
 assert.deepEqual(errors,[]);
});

test('the worktree dialog sends the exact GitHub target it confirmed on desktop and mobile',async t=>{
 const {browser}=await browserFixture(t);
 const source=await readFile(new URL('../local-dist/worktrees/worktree-setup.js',import.meta.url));
 const moduleURL='data:text/javascript;base64,'+source.toString('base64');
 const target={base:'release',remote:'origin',repo:'test/project',branch:'omp-web/task',head:'a'.repeat(40)};
 for(const width of [1344,390]){
  const page=await browser.newPage({viewport:{width,height:844}});
  await page.setContent('<div id="modal"><div data-wtsession></div></div>');
  await page.evaluate(async ({target,moduleURL})=>{
   const {worktreeTools}=await import(moduleURL);
   const ui=worktreeTools({
    $:q=>document.querySelector(q),S:{},esc:String,
    askConfirmation:async text=>{window.question=text;return true;},
    api:async (_,body)=>{
     if(body.action==='status')return {target,checks:[]};
     window.submitted=body;return {number:1,title:'Opened',checks:[]};
    },refresh:async()=>{}
   });
   ui.pullRequest({id:'s',title:'Work',branch:target.branch},{base:'stale',remote:'old'});
  },{target,moduleURL});
  await page.getByRole('button',{name:'Create pull request…'}).click({timeout:4000});
  const {question,submitted}=await page.evaluate(()=>({question:window.question,submitted:window.submitted}));
  assert.deepEqual(submitted.target,target);
  assert.ok(question.includes(target.base)&&question.includes(target.repo)&&question.includes(target.head.slice(0,10)));
  await page.close();
 }
});

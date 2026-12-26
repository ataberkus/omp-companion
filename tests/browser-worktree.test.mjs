import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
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
 await page.getByRole('checkbox',{name:'Isolated git worktree'}).check();
 await page.getByRole('button',{name:'Worktree setup…'}).click();
 await page.getByText('Suggested by .omp-worktree.json',{exact:false}).waitFor();
 assert.equal(await page.getByLabel('Setup command').inputValue(),'npm ci');
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:'Review and save…'}).click();
 await page.getByRole('button',{name:'Approve and save'}).click();
 await page.getByText('Saved worktree setup').waitFor();
 assert.deepEqual(errors,[]);
});

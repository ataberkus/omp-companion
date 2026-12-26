import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

test('cross-engine actions share only changes, require explicit charges and support desktop and touch', { timeout: 60000 }, async t => {
 const { dir, dataDir, browser, createCompanion, fakeOmp } = await browserFixture(t);
 const cwd = join(dir, 'project');
 await mkdir(cwd);
 await mkdir(dataDir, { recursive: true });
 const script = join(dir, 'review.mjs'), trace = join(dir, 'review.json');
 await writeFile(script, `import { writeFileSync } from 'node:fs';
 let input = '';
 process.stdin.setEncoding('utf8').on('data', d => input += d).on('end', () => {
   writeFileSync(${JSON.stringify(trace)}, JSON.stringify({ input, cwd: process.cwd(), argv: process.argv }));
   console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Handle the empty array.'}));
 });`);
 const at = new Date().toISOString();
 const sessions = [1360, 390].map(width => ({
  id: 's' + width, title: 'Review this', projectId: 'p', cwd, status: 'paused', createdAt: at, updatedAt: at,
  messages: [
   { id: 'u' + width, role: 'user', at, text: 'Private conversation' },
   { id: 't' + width, role: 'tool', at, text: 'Edited', tool: { name: 'edit', status: 'done', files: [
    { path: join(cwd, 'main.js'), diff: '+1|newCode' }, { path: join(cwd, '.env.local'), diff: '+1|PRIVATE_VALUE' }
   ] } }
  ],
 }));
 const projects = [{id:'p',name:'Example',path:cwd}];
 await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ sessions, projects, activity: [] }));
 const omp = fakeOmp({ state: () => ({}) });
 const app = await createCompanion({ omp, claudeBin: { command: process.execPath, prefix: [script] } });
 app.server.listen(0, '127.0.0.1');
 await once(app.server, 'listening');
 for (const width of [1360, 390]) {
  const page = await browser.newPage({ viewport: { width, height: 840 }, hasTouch: width < 800 });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', async r => { if (/\/api\/(compare|review|quota-handoff)/.test(r.url()) && !r.ok()) errors.push(await r.text()); });
  await page.addInitScript(token => sessionStorage.setItem('omp-web-token', token), app.token);
  await page.goto('http://127.0.0.1:' + app.server.address().port + '/#/s/s' + width);
  const button = name => page.getByRole('button', { name, exact: true });
  const open = async name => {
   await button('More').click();
   const summary = page.getByText('Other engines', { exact:true });
   if (!await summary.evaluate(el => el.parentElement.open)) await summary.click();
   await button(name + '…').click();
  };
  try {
   await open('Compare engines');
   await page.locator('input[name=compareEngine]').first().waitFor();
   assert.equal(await page.locator('input[name=compareEngine]').count(), 4);
   await page.keyboard.press('Escape');
   await open('Quota transfer');
   const engine = page.locator('#modal select[name=engine]');
   assert.equal(await engine.inputValue(), '');
   assert.equal(await page.locator('[name=allowMetered]').isChecked(), false);
   await engine.selectOption('codex');
   await button('Save transfer setting').click();
   await page.locator('#modal').waitFor({state:'hidden'});
   const s = app.store.sessions.find(s => s.id === 's' + width);
   assert.deepEqual(s.quotaHandoff, {engine:'codex', allowMetered:false});
   await open('Read-only review');
   await engine.selectOption('claude');
   await button('Run review').click();
   await button('Request changes').waitFor();
   const review = JSON.parse(await readFile(trace, 'utf8'));
   assert.notEqual(review.cwd, cwd);
   assert.ok(review.argv.includes('--tools=') && review.argv.includes('--restricted'));
   assert.match(review.input, /newCode/);
   assert.doesNotMatch(review.input, /PRIVATE_VALUE|Private conversation/);
   await button('Request changes').click();
   await page.getByText('Changes requested', {exact:true}).waitFor();
   assert.match(omp.sent('prompt').at(-1)[0].message, /Request changes.*\n\nClaude Code read-only review\n\nHandle the empty array/);
   omp.last.emit({type:'prompt_result',status:'error',error:{message:'Usage limit reached'}});
   await page.keyboard.press('Escape');
   await open('Quota transfer · Approval needed');
   await button('Approve charges and continue').waitFor();
   assert.equal(s.quotaHandoff, undefined);
   assert.equal(s.quotaPending.engine, 'codex');
   assert.equal(omp.sent('prompt').length, width === 1360 ? 1 : 2);
   assert.deepEqual(errors, []);
  } catch (e) { e.message += JSON.stringify(errors) + (await page.locator('body').innerText()).slice(-900); throw e; }
  await page.close();
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

test('a search opens an old panel or engine message, including on a narrow screen', { timeout: 60000 }, async t => {
 const { dir, dataDir, browser, createCompanion, fakeOmp } = await browserFixture(t);
 const native = join(dir, 'native');
 await mkdir(join(native, 'project'), { recursive: true });
 await mkdir(dataDir, { recursive: true });
 const at = new Date().toISOString();
 const messages = Array.from({ length: 280 }, (_, i) => ({ id: 'm' + i, at, text: 'Message number ' + i + '.', role: i % 2 ? 'assistant' : 'user' }));
 const sessions = [{ id: 's1', projectId: 'p', title: 'Panel transcript', cwd: dir, status: 'paused', createdAt: at, updatedAt: at, messages }];
 await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ sessions, projects: [{ id: 'p', name: 'Example', path: dir }], activity: [] }));
 await writeFile(join(native, 'project', 'original.jsonl'), [
  { type: 'session', id: 'original', cwd: dir, timestamp: at },
  ...messages.map(m => ({ type: 'message', id: m.id, timestamp: at, message: { role: m.role, content: [{ type: 'text', text: 'Native ' + m.text }] } })),
 ].map(x => JSON.stringify(x)).join('\n') + '\n');
 const app = await createCompanion({ omp: fakeOmp(), ompSessionsDir: native });
 app.server.listen(0, '127.0.0.1');
 await once(app.server, 'listening');
 for (const width of [1360, 390]) {
  const page = await browser.newPage({ viewport: { width, height: 840 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(token => sessionStorage.setItem('omp-web-token', token), app.token);
  await page.goto('http://127.0.0.1:' + app.server.address().port + '/#/s/s1');
  await page.locator('#thread').getByText('Message number 279.').waitFor();
  if (width < 800) {
   await page.getByRole('link', { name: 'Back to the inbox' }).click();
   await page.locator('#tabbar').getByRole('button', { name: 'Sessions' }).click();
  }
  await page.getByRole('button', { name: 'Filter and view options' }).click();
  await page.getByRole('button', { name: 'Search inside messages…' }).click();
  await page.getByLabel('Find text in messages').fill('message number 81.');
  await page.locator('[data-result]').filter({ hasText: 'Panel transcript' }).click();
  const match = page.locator('#thread .search-match');
  await match.getByText('Message number 81.').waitFor();
  assert.ok(await match.evaluate(el => el.getBoundingClientRect().top < window.innerHeight));
  await page.locator('[data-search-page=results]').click();
  await page.locator('[data-result]').filter({ hasText: 'Native Message number 81.' }).click();
  await match.getByText('Native Message number 81.').waitFor();
  await page.locator('[data-search-page=after]').click();
  await match.getByText('Native Message number 95.').waitFor();
  await page.locator('[data-search-page=latest]').click();
  await page.locator('#thread').getByText('Native Message number 279.').waitFor();
  assert.deepEqual(errors, []);
  await page.close();
 }
});

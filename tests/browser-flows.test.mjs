import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

test('dashboard creates a session, answers a question, sends a diff review and reconnects', { timeout: 60000 }, async t => {
 const { dir, browser, createCompanion, fakeOmp } = await browserFixture(t);
 const project = join(dir, 'project');
 await mkdir(project);
 let session;
 const requests = [], errors = [];
 const omp = fakeOmp({
  state: () => ({ todoPhases: [], model: { provider: 'test', id: 'test' } }),
  prompt({ message }) {
   requests.push(message);
   if (message === 'Edit the heading') {
    session = this;
    this.emit({ type: 'agent_start' });
    this.emit({ type: 'extension_ui_request', id: 'colour', method: 'select', title: 'Pick a colour', options: ['Green', 'Blue'] });
   }
   return { agentInvoked: true };
  },
  answer(id, reply) {
   const tool = { toolCallId: 'heading', toolName: 'edit' };
   this.emit({ type: 'tool_execution_start', ...tool, args: { path: 'heading.txt' } });
   this.emit({ type: 'tool_execution_end', ...tool, result: { details: { path: 'heading.txt', op: 'modify', diff: '-1|Old heading\n+1|' + reply.value + ' heading' } } });
   this.emit({ type: 'agent_end', messages: [] });
  },
  steer({ message }) { requests.push(message); return {}; },
 });
 const app = await createCompanion({ omp, exposeToken: true });
 const sockets = [];
 app.server.on('upgrade', (req, socket) => { if (req.url === '/api/stream') sockets.push(socket); });
 app.server.listen(0, '127.0.0.1');
 await once(app.server, 'listening');
 const page = await browser.newPage({ viewport: { width: 1344, height: 840 } });
 page.setDefaultTimeout(10000);
 page.on('pageerror', e => errors.push(e.message));
 const button = name => page.getByRole('button', { name });
 await page.goto('http://127.0.0.1:' + app.server.address().port);
 await button('New session').first().click();
 await page.getByLabel('Folder path').fill(project);
 await page.getByLabel('Folder path').press('Enter');
 await button(/Start session/).click();
 await page.getByLabel('Message OMP').fill('Edit the heading');
 await button(/^Send/).click();
 await page.getByText('Pick a colour', { exact: true }).waitFor();
 await button('Blue').click();
 await page.getByRole('link', { name: '1 file changed' }).click();
 assert.deepEqual(omp.sent('answer'), [['colour', { value: 'Blue' }]]);
 await page.getByRole('table').getByText('Blue heading').click();
 await page.getByLabel('Comment on line 1').fill('Use sentence case');
 await button('Add comment').click();
 await button(/Request changes/).click();
 await page.locator('#thread').getByText('Use sentence case', { exact: false }).first().waitFor();
 assert.ok(requests.some(message => message.includes('heading.txt') && message.includes('Use sentence case')));
 assert.equal(app.store.sessions.length, 1);
 await page.setViewportSize({ width: 390, height: 844 });
 const connected = page.waitForEvent('websocket', ws => ws.url().endsWith('/api/stream'));
 sockets.at(-1).destroy();
 const socket = await connected;
 const [sent] = await Promise.all([socket.waitForEvent('framesent'), socket.waitForEvent('framereceived')]);
 const frame = JSON.parse(sent.payload);
 assert.ok(frame.store && frame.since, 'the new subscription asks for changes since the last revision');
 session.emit({ type: 'command_output', text: 'Back online' });
 await page.locator('#thread').getByText('Back online').first().waitFor();
 await page.getByLabel('Message OMP').fill('Still here');
 assert.equal(await page.getByLabel('Message OMP').inputValue(), 'Still here');
 assert.equal(requests.filter(message => message === 'Edit the heading').length, 1);
 assert.deepEqual(errors, []);
});

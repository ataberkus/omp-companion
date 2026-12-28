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
 await page.getByLabel('Folder path').fill(project);
 await page.getByLabel('Folder path').press('Enter');
 await page.getByLabel('First message').fill('Edit the heading');
 await button(/^Start/).click();
 await page.getByText('Pick a colour', { exact: true }).waitFor();
 await button('Blue').click();
 await page.getByRole('link', { name: '1 file changed' }).click();
 assert.deepEqual(omp.sent('answer'), [['colour', { value: 'Blue' }]]);
 await page.getByRole('table').getByText('Blue heading').click();
 await page.getByLabel('Comment on line 1').fill('Use sentence case');
 await button('Add comment').click();
 const reviewed = page.waitForResponse(r => r.request().method() === 'POST' && !!r.request().postData()?.includes('Use sentence case'));
 await button(/Request changes/).click();
 await page.locator('#thread').getByText('Use sentence case', { exact: false }).first().waitFor();
 await reviewed;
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

test('the main window can sign in after its dashboard module is ready without a token in the URL', { timeout: 30000 }, async t => {
 const { browser, createCompanion, fakeOmp } = await browserFixture(t);
 const app = await createCompanion({ omp: fakeOmp(), desktop: true, exposeToken: false });
 app.server.listen(0, '127.0.0.1');
 await once(app.server, 'listening');
 const url = 'http://127.0.0.1:' + app.server.address().port + '/';
 const page = await browser.newPage();
 page.setDefaultTimeout(5000);
 const urls = [];
 page.on('request', request => urls.push(request.url()));
 // The shell answers the ready signal asynchronously. It never puts a token in the page HTML.
 await page.addInitScript(() => {
  window.ompRequestDesktopConnection = () => { window.requested = typeof window.ompDesktopConnect === 'function'; };
 });
 await page.goto(url);
 await page.waitForFunction(() => window.requested);
 const connected = page.waitForResponse(response => response.url().includes('/api/state') && response.ok());
 await page.evaluate(token => window.ompDesktopConnect(token), app.token);
 await connected;
 assert.equal(await page.locator('#connectForm').count(), 0);
 assert.ok(!urls.some(u => u.includes(app.token)) && !page.url().includes(app.token));
 const other = await browser.newPage();
 await other.goto(url);
 await other.locator('#connectForm').waitFor({ timeout: 5000 });
});

test('the separate update window follows the dashboard palette, including a return to System', { timeout: 30000 }, async t => {
 const { browser, createCompanion, fakeOmp } = await browserFixture(t);
 const app = await createCompanion({ omp: fakeOmp(), desktop: true });
 app.server.listen(0, '127.0.0.1');
 await once(app.server, 'listening');
 const main = await browser.newPage({ colorScheme: 'light' });
 const update = await browser.newPage({ colorScheme: 'light', viewport: { width: 500, height: 600 } });
 main.setDefaultTimeout(5000);
 await main.addInitScript(token => {
  sessionStorage.setItem('omp-web-token', token);
  localStorage.setItem('omp-theme', 'lavender');
 }, app.token);
 await main.goto(`http://127.0.0.1:${app.server.address().port}/#/settings`);
 const picker = main.locator('[data-theme-select]');
 await picker.waitFor();
 // Model the native handoff between origins, never sharing browser storage.
 const theme = () => main.evaluate(() => document.documentElement.dataset.theme ?? null);
 await update.addInitScript(name => { window.ompInitialTheme = name; }, await theme());
 await update.goto(new URL('../local-dist/update.html', import.meta.url).href);
 await update.evaluate(() => window.ompUpdate({ state: 'uptodate', current: '2.0.5' }));
 const palette = page => page.evaluate(async () => {
  const action = document.querySelector('.btn.primary');
  await Promise.all(action.getAnimations().map(animation => animation.finished));
  const body = getComputedStyle(document.body), button = getComputedStyle(action);
  return [body.backgroundColor, body.color, button.backgroundColor, button.color, body.colorScheme];
 });
 const initial = await palette(update);
 assert.deepEqual(initial, await palette(main));
 assert.equal(initial.at(-1), 'dark');
 await main.exposeFunction('ompDesktopThemeChanged', async () => {
  await update.evaluate(name => window.ompUpdateTheme(name), await theme());
 });
 const themes = await picker.locator('optgroup option').evaluateAll(options => options.map(o => o.value));
 for (const name of [...themes, 'system']) {
  await picker.selectOption(name);
  await update.waitForFunction(id => (document.documentElement.dataset.theme ?? 'system') === id, name, { timeout: 3000 });
  assert.deepEqual(await palette(update), await palette(main));
 }
 await update.emulateMedia({ colorScheme: 'dark' });
 await main.emulateMedia({ colorScheme: 'dark' });
 assert.deepEqual(await palette(update), await palette(main));
 assert.equal(await update.evaluate(() => document.activeElement.textContent), 'Close');
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { browserFixture } from './browser.mjs';

const serve = async app => {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  return `http://127.0.0.1:${app.server.address().port}`;
};

test('inbox keeps unanswered work visible once, ahead of failures, reviews and newer runs', async t => {
  const { dir, browser, createCompanion, fakeOmp } = await browserFixture(t);
  const app = await createCompanion({ omp: fakeOmp(), exposeToken: true });
  app.store.projects.push({ id: 'p', name: 'Mobile client', path: dir });
  const add = (id, status, extra) => {
    const at = new Date(Date.now() - app.store.sessions.length * 60_000).toISOString();
    app.store.sessions.push({ id, title: `Task ${id}`, cwd: dir, projectId: 'p', status, messages: [], createdAt: at, updatedAt: at, ...extra });
  };
  add('running', 'running');
  add('review', 'review');
  add('failed', 'error', { error: 'Build failed' });
  add('archived', 'error');
  add('question', 'running', { uiRequests: [{ id: 'q', method: 'select', title: 'Which platform?', options: ['Phone', 'Tablet'] }] });
  add('plan', 'review', { planMode: { reviewPending: true } });
  for (let i = 0; i < 32; i++) add(`past-${i}`, 'done');
  app.store.archived.push('s:archived', 's:question', 's:plan');
  const url = await serve(app);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  const rows = page.locator('.inbox-row');
  const keys = () => rows.evaluateAll(nodes => nodes.map(n => n.dataset.key));
  await rows.first().waitFor();
  assert.deepEqual((await keys()).slice(0, 6), ['s:question', 's:plan', 's:failed', 's:review', 's:running', 's:past-0']);
  const requests = page.locator('.req');
  assert.match(await requests.nth(0).innerText(), /Which platform\?\s+Task question, Mobile client\s+.*\s+Phone\s+Tablet/);
  assert.match(await requests.nth(1).innerText(), /Task plan has a plan to review[^]*Review plan/);
  assert.match(await requests.nth(2).innerText(), /Task failed stopped with an error\s+Mobile client: Build failed[^]*Try again\s+Open/);
  assert.match(await requests.nth(3).innerText(), /Task review is ready for review[^]*Review\s+Mark as done$/);
  assert.equal(await page.locator('#inboxBadge').textContent(), '4');
  // The sidebar holds each workspace's latest sessions; the rest open on request, and a search looks at all of them.
  const items = page.locator('#list .item');
  const latest = await items.count();
  assert.ok(latest < 32, `${latest} rows before the older ones are asked for`);
  await page.locator('#list .item[data-key="s:question"]').waitFor();
  await page.locator('#list [data-railmore]').click();
  await page.locator('#list .item[data-key="s:past-31"]').waitFor();
  await page.locator('#list [data-railmore]').click();
  assert.equal(await items.count(), latest);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('past-31');
  assert.equal(await items.count(), 1);
  assert.equal(await items.getAttribute('data-key'), 's:past-31');
  assert.equal((await keys())[0], 's:question', 'a sidebar search must not hide the pending question');
  await page.locator('#search').clear();
  // A filter names itself beside the list, and that chip takes it away.
  await page.locator('#viewBtn').click();
  await page.locator('#filters [data-filter="archived"]').click();
  await page.keyboard.press('Escape');
  await page.locator('#list [data-key="s:archived"]').waitFor();
  await page.locator('#viewChip').click();
  await page.locator('#list [data-key="s:running"]').waitFor();
  assert.equal(await page.locator('#viewChip').isVisible(), false);
  await rows.nth(1).click();
  await page.waitForURL(/plan/);
  await page.getByRole('button', { name: /^Next session that needs you, 3 waiting/ }).click();
  await page.waitForURL(/failed/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'Back to the inbox' }).click();
  await rows.first().waitFor();
  assert.equal(await page.locator('#tabbar [data-page="inbox"] #tabBadge').textContent(), '4');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off a phone');
  await page.locator('[data-act="moreInbox"]').click();
  assert.equal(await page.locator('.inbox-row:focus').getAttribute('data-key'), 's:past-30');
  assert.deepEqual((await keys()).slice(5), Array.from({ length: 32 }, (_, i) => `s:past-${i}`));
  assert.deepEqual(errors, []);
});

test('a session starts, is answered, retried and finished from the inbox', { timeout: 60000 }, async t => {
  const { dir, browser, createCompanion, fakeOmp } = await browserFixture(t);
  let session;
  const sent = [], ask = (id, extra) => session.emit({ type: 'extension_ui_request', id, ...extra });
  const omp = fakeOmp({
    state: () => ({ todoPhases: [], model: { provider: 'test', id: 'test' } }),
    prompt({ message }) {
      sent.push(message);
      session = this;
      this.emit({ type: 'agent_start' });
      if (message === 'Release it') ask('target', { method: 'select', title: 'Release where?', options: ['Staging', 'Production'] });
      return { agentInvoked: true };
    },
    answer() {},
    steer({ message }) {
      sent.push(message);
      this.emit({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: message }] } });
      return {};
    },
  });
  const app = await createCompanion({ omp, exposeToken: true });
  app.store.projects.push({ id: 'p', name: 'Site', path: dir });
  const at = new Date(Date.now() - 3600_000).toISOString();
  app.store.sessions.push({ id: 'failed', title: 'Nightly build', cwd: dir, projectId: 'p', status: 'error', error: 'No space left', createdAt: at, updatedAt: at,
    messages: [{ id: 'u', role: 'user', text: 'Build it', at }] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Enter can come before the workspace has opened; the session starts all the same.
  await page.route('**/api/browse*', async route => { await new Promise(done => setTimeout(done, 300)); await route.continue(); });
  await page.goto(await serve(app));
  const button = name => page.getByRole('button', { name, exact: true });
  const inbox = () => page.locator('.inbox-link').click();
  const row = text => page.locator('.req').filter({ hasText: text });
  const answers = () => omp.sent('answer');

  await page.getByLabel('First message').fill('Release it');
  await page.getByLabel('First message').press('Enter');
  await page.locator('.question-head').getByText('Release where?').waitFor();
  await inbox();
  await row('Release where?').getByRole('button', { name: 'Staging' }).click();
  await row('Release where?').waitFor({ state: 'detached' });
  assert.deepEqual(answers(), [['target', { value: 'Staging' }]]);
  assert.match(page.url(), /inbox/, 'an answer in the row leaves the inbox open');

  // A question that needs words opens the session, where the message box answers it.
  ask('tag', { method: 'input', title: 'Which tag?' });
  await row('Which tag?').getByRole('button', { name: 'Answer' }).click();
  await page.locator('.question-head').getByText('Which tag?').waitFor();
  await page.locator('#input:focus').fill('v2');
  await button('Answer').waitFor();
  await page.keyboard.press('Enter');
  await page.locator('#questions').waitFor({ state: 'hidden' });
  assert.deepEqual(answers()[1], ['tag', { value: 'v2' }]);

  // A message begun before a question arrives stays a message.
  await page.locator('#input').fill('Also check the footer');
  ask('note', { method: 'input', title: 'Release note?' });
  await page.locator('.question-head').getByText('Release note?').waitFor();
  await page.locator('#input').press('Enter');
  await page.waitForFunction(() => !document.querySelector('#input').value);
  assert.equal(answers().length, 2);
  assert.deepEqual(sent, ['Release it', 'Also check the footer']);
  await page.locator('#input').fill('Fixes the footer');
  await page.locator('#input').press('Enter');
  await page.locator('#questions').waitFor({ state: 'hidden' });
  assert.deepEqual(answers()[2], ['note', { value: 'Fixes the footer' }]);

  session.emit({ type: 'session_settled' });
  await inbox();
  const review = row('is ready for review');
  await review.getByRole('button', { name: 'Mark as done' }).click();
  await review.waitFor({ state: 'detached' });
  await row('Nightly build stopped with an error').getByRole('button', { name: 'Try again' }).click();
  await row('Nightly build').waitFor({ state: 'detached' });
  assert.equal(sent.at(-1), 'Build it');
  assert.deepEqual(errors, []);
});

test('a read-only device sees what waits, without buttons to act on it', async t => {
  const { dir, browser, createCompanion, fakeOmp } = await browserFixture(t);
  const app = await createCompanion({ omp: fakeOmp(), exposeToken: true });
  app.store.projects.push({ id: 'p', name: 'Site', path: dir });
  const at = new Date().toISOString();
  app.store.sessions.push({ id: 'q', title: 'Release', cwd: dir, projectId: 'p', status: 'running', messages: [], createdAt: at, updatedAt: at,
    uiRequests: [{ id: 'a', method: 'select', title: 'Release where?', options: ['Staging', 'Production'] }] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  await page.route('**/api/**', async route => {
    const response = await route.fetch(), { 'content-encoding': _, 'content-length': __, ...headers } = response.headers();
    await route.fulfill({ response, headers: { ...headers, 'x-omp-role': 'read' } });
  });
  await page.goto(await serve(app));
  await page.locator('body.reader .req').getByText('Release where?').waitFor();
  assert.equal(await page.locator('.req-acts').count(), 0);
  assert.equal(await page.locator('.start-box').isVisible(), false);
  assert.equal(await page.locator('#newBtn').isVisible(), false);
});

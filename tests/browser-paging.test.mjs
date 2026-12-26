import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

test('old pages remain navigable on desktop and phone while limiting the visible history', { timeout: 90000 }, async t => {
  const { dir, dataDir, browser, createCompanion, fakeOmp } = await browserFixture(t);
  await mkdir(dataDir, { recursive: true });
  const at = new Date().toISOString();
  const messages = Array.from({ length: 700 }, (_, i) => ({
    id: 'm' + i, at, text: 'Reading message ' + i + '.', role: i % 2 ? 'assistant' : 'user',
  }));
  const sessions = [{ id: 's1', projectId: 'p', title: 'Long conversation', cwd: dir, status: 'paused', createdAt: at, updatedAt: at, messages }];
  await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ sessions, projects: [{ id: 'p', name: 'Example', path: dir }], activity: [] }));
  const app = await createCompanion({ omp: fakeOmp() });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const session = app.store.sessions.find(s => s.id === 's1');
  for (const width of [1360, 390]) {
    session.messages = messages.slice(100);
    session.historyIncomplete = true;
    const page = await browser.newPage({ viewport: { width, height: 840 } });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(token => sessionStorage.setItem('omp-web-token', token), app.token);
    await page.goto('http://127.0.0.1:' + app.server.address().port + '/#/s/s1');
    const thread = page.locator('#thread');
    const message = n => thread.getByText('Reading message ' + n + '.', { exact: true });
    await message(699).waitFor();
    if (width < 800) await thread.locator('[data-act=threadEarlier]').click();
    const earlier = thread.locator('[data-act=loadEarlier]');
    const load = async n => {
      await earlier.click();
      await message(n).waitFor();
      assert.ok(await thread.locator('.msg').count() <= 320);
    };
    for (const n of [540, 460, 380, 300, 220, 140, 100]) await load(n);
    assert.equal(await earlier.count(), 0);
    await thread.getByText('Some earlier messages could not be recovered.').waitFor();
    // Backfill only an earlier prefix, leaving the 80-entry wire window unchanged.
    const position = await message(104).evaluate(async el => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
      el.scrollIntoView({ block: 'center' });
      const selection = document.getSelection();
      selection.selectAllChildren(el);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return el.getBoundingClientRect().top;
    });
    session.messages = messages;
    delete session.historyIncomplete;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await earlier.waitFor();
    assert.equal(await page.evaluate(() => document.getSelection().toString()), 'Reading message 104.');
    const after = await message(104).evaluate(el => el.getBoundingClientRect().top);
    assert.ok(Math.abs(position - after) < 4, 'reading position moved by ' + (after - position));
    await load(20);
    await load(0);
    assert.equal(await earlier.count(), 0);
    await thread.locator('[data-act=loadNewer]').click();
    await message(399).waitFor();
    assert.equal(await message(0).count(), 0);
    await thread.locator('[data-act=jumpLatest]').click();
    await message(699).waitFor();
    assert.equal(await thread.locator('[data-act=loadNewer]').count(), 0);
    assert.equal(await message(319).count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFixture } from './browser.mjs';

test('session and app menus, confirmations and task dialogs at desktop and phone widths', { timeout: 60000 }, async t => {
  const { dataDir, browser, createCompanion, fakeOmp } = await browserFixture(t);
  await mkdir(dataDir, { recursive: true });
  const at = new Date().toISOString();
  const sessions = [1360, 390].map(width => ({
    id: 's' + width, title: 'Example', projectId: 'project', cwd: dataDir, messages: [], status: 'paused', createdAt: at, updatedAt: at,
  }));
  const projects = [{ id: 'project', name: 'Example', path: dataDir }];
  await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ projects, sessions, activity: [] }));
  const omp = fakeOmp({ state: () => ({ goalMode: { available: true } }) });
  const app = await createCompanion({ omp });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  for (const width of [1360, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 840 }, hasTouch: width < 800 });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', async d => { errors.push(d.message()); await d.dismiss(); });
    await page.addInitScript(token => sessionStorage.setItem('omp-web-token', token), app.token);
    await page.goto('http://127.0.0.1:' + app.server.address().port + '/#/s/s' + width);
    const button = name => page.getByRole('button', { name, exact: true });
    const session = button('More'), pc = page.locator('#topbar summary').filter({ hasText: 'App and PC' });
    await session.click();
    assert.equal(await button('Shut down PC…').count(), 0);
    await pc.click();
    await button('Shut down PC…').waitFor();
    await page.keyboard.press('Escape');
    assert.ok(await session.evaluate(el => document.activeElement === el));
    await session.click();
    await button('Remove from panel').click();
    const choice = page.getByRole('dialog', { name: 'Confirm action' });
    await choice.waitFor();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.ok(await choice.evaluate(el => el.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    assert.ok(await session.evaluate(el => document.activeElement === el));
    await session.click();
    await button('Rename session…').click();
    await page.getByRole('textbox', { name: 'Session name' }).fill('Session ' + width);
    await button('Save').click();
    await page.getByRole('heading', { name: 'Session ' + width }).waitFor();
    for (const [name, expected] of [['Start goal', '/goal set Example objective'], ['Start loop', '/loop 2 Example objective']]) {
      await session.click();
      await button(name + '…').click();
      await page.getByRole('textbox', { name }).fill('Example objective');
      const response = page.waitForResponse(r => r.url().includes('/command?') && r.request().postDataJSON()?.message === expected);
      await button(name).click();
      assert.ok((await response).ok());
      assert.equal(omp.sent('prompt').at(-1)[0].message, expected);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { generateVAPIDKeys } from 'web-push';
import { browserFixture } from './browser.mjs';

test('the installed dashboard enables and disables browser push without caching credentials', async t => {
 const { browser, createCompanion, fakeOmp } = await browserFixture(t);
 const out = [];
 const app = await createCompanion({ omp: fakeOmp(), exposeToken: true, webPushSend: async (_, payload) => out.push(JSON.parse(payload)) });
 app.server.listen(0,'127.0.0.1');
 await once(app.server,'listening');
 const origin = 'http://127.0.0.1:' + app.server.address().port;
 const page = await browser.newPage({viewport:{width:390,height:844}});
 page.setDefaultTimeout(12000);
 // Chromium headless shell reports denied even after a Playwright permission grant.
 // Simulate the permission prompt and vendor subscription, keeping the real worker on loopback.
 await page.addInitScript(keys => {
  let permission = 'default', sub;
  Object.defineProperty(Notification,'permission',{get: () => permission});
  Notification.requestPermission = async () => { permission = 'granted'; return permission; };
  PushManager.prototype.getSubscription = async () => sub;
  PushManager.prototype.subscribe = async options => {
   if (!options.userVisibleOnly || options.applicationServerKey.length !== 65) throw new Error('Missing application server key');
   return sub = { toJSON: () => ({endpoint:'https://web.push.apple.com/test',keys}), unsubscribe:async () => { sub = undefined; } };
  };
 }, {auth:Buffer.alloc(16,1).toString('base64url'),p256dh:generateVAPIDKeys().publicKey});
 await page.goto(origin+'/#/settings');
 await page.waitForFunction(() => !!navigator.serviceWorker.controller);
 const click = name => page.getByRole('button',{name}).click();
 await click(/Install app & web push/);
 await click('Enable web push');
 assert.equal(await page.evaluate(() => Notification.permission),'granted');
 await click('Send test');
 await page.getByText('Sent a test notification').waitFor();
 assert.deepEqual(out,[{kind:'test'}]);
 await click('Disable web push');
 await page.getByRole('button',{name:'Enable web push'}).waitFor();
 assert.deepEqual(await page.evaluate(() => caches.keys()),[]);
 await page.context().setOffline(true);
 await page.reload();
 await page.getByRole('heading',{name:'Companion offline'}).waitFor();
});

// Each browser talks to its own push service. The companion signs and encrypts
// notifications locally with this workspace's VAPID keys. No shared relay.
import { error } from '../core/util.mjs';

const supported = /^(?:fcm\.googleapis\.com|(?:[\w-]+\.)*push\.services\.mozilla\.com|(?:[\w-]+\.)*push\.apple\.com|(?:[\w-]+\.)*notify\.windows\.com)$/i;

function subscription(raw) {
 let url;
 try { url = new URL(raw.endpoint); } catch { throw error('The browser did not provide a push endpoint.'); }
 // A subscription cannot turn the companion into an arbitrary HTTP client.
 if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
     !supported.test(url.hostname) || url.href.length > 4096) throw error('This browser’s push service is not supported.');
 const { auth, p256dh } = raw.keys || {};
 if (typeof auth !== 'string' || typeof p256dh !== 'string' || !/^[\w-]{22}={0,2}$/.test(auth) || !/^[\w-]{87}=?$/.test(p256dh) || Buffer.from(p256dh,'base64url')[0] !== 4) {
  throw error('The browser provided invalid notification keys. Turn push off and on again.');
 }
 return { endpoint: url.href, keys: { auth, p256dh } };
}

export function createWebPush(ctx) {
 const { db } = ctx;
 db.exec('CREATE TABLE IF NOT EXISTS browser_push (endpoint TEXT PRIMARY KEY, device TEXT NOT NULL, subscription TEXT NOT NULL)');
 const list = db.prepare('SELECT device,subscription FROM browser_push');
 const owned = db.prepare('SELECT device FROM browser_push WHERE endpoint=?');
 const remove = db.prepare('DELETE FROM browser_push WHERE endpoint=? AND device=?');
 const revoke = device => db.prepare('DELETE FROM browser_push WHERE device=?').run(device);
 let cached;
 async function keys() {
  if (cached) return cached;
  const { generateVAPIDKeys } = await import('web-push');
  const stored = db.prepare("SELECT value FROM meta WHERE key='vapid'").get();
  if (stored) return cached = JSON.parse(stored.value);
  const pair = generateVAPIDKeys();
  db.prepare("INSERT INTO meta(key,value) VALUES('vapid',?)").run(JSON.stringify(pair));
  return cached = pair;
 }

 async function deliver(device, target, payload) {
  const vapidDetails = { ...await keys(), subject: 'https://github.com/ataberkus/omp-companion' };
  const send = ctx.options.webPushSend || (await import('web-push')).sendNotification;
  if (ctx.closing || !ctx.access.active({id:device}) || owned.get(target.endpoint)?.device !== device) return;
  try {
   await send(target, payload, { vapidDetails, TTL: 600, timeout: 12000, urgency: 'normal' });
  } catch (e) {
   if (!ctx.closing && [404,410].includes(e.statusCode)) remove.run(target.endpoint,device);
   throw error('The push service could not deliver this notification. Reconnect and enable push again.',502);
  }
 }

 // Only routing information and a status. Never put a prompt, error message,
 // device credential or file path on the lock screen.
 function notify({ sessionId, kind }) {
  if (ctx.closing || !sessionId) return;
  const payload = JSON.stringify({ sessionId, kind: ['question','error','plan'].includes(kind) ? kind : 'review' });
  for (const { device, subscription } of list.all()) {
   if (!ctx.access.active({id:device})) { revoke(device); continue; }
   void deliver(device,JSON.parse(subscription),payload).catch(() => console.error('A browser push notification could not be delivered.'));
  }
 }
 const webPushRoutes = {
  'GET /api/web-push': async ({ json }) => json({ publicKey: (await keys()).publicKey }),
  'POST /api/web-push': async ({ req, body, json }) => {
   const device = req.device.id;
   const target = subscription(body.subscription);
   const owner = owned.get(target.endpoint)?.device;
   if (body.action === 'status') return json({ enabled: owner === device });
   if (body.action === 'subscribe') {
    if (owner && owner !== device) throw error('This browser is paired with another device. Disable its notifications first.',409);
    if (!owner && db.prepare('SELECT count(*) AS count FROM browser_push WHERE device=?').get(device).count >= 16) throw error('Disable notifications on an unused browser first.',409);
    db.prepare('INSERT OR REPLACE INTO browser_push VALUES(?,?,?)').run(target.endpoint,device,JSON.stringify(target));
    return json({ enabled: true });
   }
   if (body.action === 'unsubscribe') {
    remove.run(target.endpoint,device);
    return json({ enabled: false });
   }
   if (body.action !== 'test' || owner !== device) throw error('Enable notifications in this browser first.');
   await deliver(device,target,JSON.stringify({ kind: 'test' }));
   json({ enabled: true });
  }
 };
 return { webPush: { notify, revoke }, webPushRoutes };
}

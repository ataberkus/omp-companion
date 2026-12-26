import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';

const magic = 'computer.example.ts.net';
const proxied = { Host:magic, Origin:'https://' + magic, 'X-Forwarded-Proto':'https', 'X-Forwarded-For':'100.111.112.113' };

async function companion(t, options = {}) {
 const dataDir = await mkdtemp(join(tmpdir(),'omp-push-'));
 const app = await createCompanion({
  dataDir, password:'local-password', deferStart:true, omp:fakeOmp(),
  tailscale:async () => ({ name:magic, ips:['100.81.93.102'] }), ...options
 });
 t.after(async () => { await app.close(); await rm(dataDir,{recursive:true,force:true}); });
 app.server.listen(0,'127.0.0.1');
 await once(app.server,'listening');
 const port = app.server.address().port;
 const send = (path, headers = {}, body) => new Promise((resolve,reject) => {
  const req = request({host:'127.0.0.1', port, path, method:body ? 'POST':'GET', headers:{ 'Content-Type':'application/json', ...headers }}, res => {
   let data = '';
   res.setEncoding('utf8').on('data', chunk => { data += chunk; }).on('end', () => resolve({ status:res.statusCode, headers:res.headers, data }));
  });
  req.on('error',reject).end(body && JSON.stringify(body));
 });
 return { send, app, port };
}

test('Tailscale Serve accepts this computer’s HTTPS origin on loopback and still requires a valid login', async t => {
 const { send, port } = await companion(t,{ desktop:true });
 const page = await send('/',proxied);
 assert.equal(page.status,200);
 assert.match(page.headers['content-security-policy'], /wss:\/\/computer\.example\.ts\.net/);
 assert.doesNotMatch(page.data,/name="omp-(token|desktop)"/);
 assert.match(page.data,/rel="manifest"/);
 assert.equal((await send('/app.webmanifest',proxied)).headers['content-type'],'application/manifest+json');
 assert.equal((await send('/service-worker.js',proxied)).headers['content-type'],'text/javascript');
 assert.equal((await send('/api/instance',proxied)).status,401);
 const auth = { ...proxied,Authorization:'Bearer local-password' };
 assert.equal((await send('/api/instance',auth)).status,200);
 assert.equal((await send('/api/instance',{ ...auth,Host:'127.0.0.1:'+port,'X-Forwarded-Host':magic })).status,200);
 assert.equal((await send('/api/stream-ticket',auth,{})).status,200);
 for (const invalid of [{ Host:'other.example.ts.net' },{ Origin:'https://other.example.ts.net' },{ Origin:'http://' + magic },{ 'X-Forwarded-Proto':'http' },{ 'X-Forwarded-Host':'wrong.test' },{ 'Tailscale-Funnel-Request':'1' }]) {
  assert.equal((await send('/api/instance',{ ...auth,...invalid })).status,403);
 }
});

test('web push is bound to one full device, encrypted for its subscription and removed by revocation', async t => {
 const sent = [];
 const { send } = await companion(t,{ webPushSend: async (sub,payload,options) => {
  const request = generateRequestDetails(sub,payload,options);
  sent.push({ payload:JSON.parse(payload), request });
 } });
 const owner = { Authorization:'Bearer local-password' };
 const pair = async role => JSON.parse((await send('/api/devices',owner,{name:role,role})).data);
 const writer = await pair('full'), reader = await pair('read');
 const headers = { Authorization:'Bearer ' + writer.token };
 const key = JSON.parse((await send('/api/web-push',headers)).data).publicKey;
 assert.equal(Buffer.from(key,'base64url').length,65);
 const subscription = { endpoint:'https://web.push.apple.com/fixture', keys:{ auth:Buffer.alloc(16,1).toString('base64url'),p256dh:generateVAPIDKeys().publicKey } };
 const call = (action, who=headers, sub=subscription) => send('/api/web-push',who,{ action,subscription:sub });
 assert.equal((await call('subscribe',{ Authorization:'Bearer ' + reader.token })).status,403);
 assert.equal((await call('subscribe',headers,{ ...subscription,endpoint:'https://localhost/invalid' })).status,400);
 assert.equal((await call('subscribe')).status,200);
 assert.equal((await call('test',owner)).status,400);
 assert.equal((await call('test')).status,200);
 assert.equal(sent[0].request.headers['Content-Encoding'],'aes128gcm');
 assert.deepEqual(sent[0].payload,{kind:'test'});
 assert.equal((await call('unsubscribe')).status,200);
 assert.equal(JSON.parse((await call('status')).data).enabled,false);
 assert.equal((await call('subscribe')).status,200);
 assert.equal((await send('/api/devices/revoke',owner,{id:writer.device.id})).status,200);
 assert.equal((await call('test')).status,401);
 assert.equal((await call('subscribe',owner)).status,200);
 assert.equal(sent.length,1);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion } from '../companion/server.mjs';

// node:http, not fetch: fetch cannot set the Host header.
const get = (port, path, headers = {}, address = '127.0.0.1') => new Promise((resolve, reject) => {
  const req = request({ host: address, port, path, headers: { Host: `${address}:${port}`, ...headers } }, res => {
    let body = '';
    res.setEncoding('utf8').on('data', c => { body += c; }).on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', reject).end();
});

async function start(t, options) {
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-remote-auth-'));
  const app = await createCompanion({ dataDir, ...options });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  app.server.listen(0, '0.0.0.0');
  await once(app.server, 'listening');
  return app.server.address().port;
}

test('OMP_WEB_PASSWORD is the only credential and is never served in the page, even with no-token mode on', async t => {
  const port = await start(t, { password: 'correct horse battery', exposeToken: true });
  assert.equal((await get(port, '/api/state')).status, 401);
  const wrong = await get(port, '/api/state', { Authorization: 'Bearer correct horse batterz' });
  assert.equal(wrong.status, 401);
  assert.match(wrong.body, /Wrong password/);
  assert.equal((await get(port, '/api/state', { Authorization: 'Bearer correct horse battery' })).status, 200);
  const page = await get(port, '/');
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.body, /omp-token|correct horse/);
});

test('a password the browser could not send is refused at start', async () => {
  for (const password of [' padded', 'padded ', 'pässword']) await assert.rejects(createCompanion({ dataDir: join(tmpdir(), 'unused'), password }), /OMP_WEB_PASSWORD/);
});

test('OMP_WEB_PUBLIC_HOSTS names pass Host and Origin by exact match; other names stay refused', async t => {
  const port = await start(t, { password: 'pw-1234', publicHosts: ['My-PC.tail1234.ts.net'] });
  const auth = { Authorization: 'Bearer pw-1234' };
  const name = `my-pc.tail1234.ts.net:${port}`;
  assert.equal((await get(port, '/api/state', { ...auth, Host: name })).status, 200);
  assert.equal((await get(port, '/api/state', { ...auth, Host: name, Origin: `http://${name}` })).status, 200);
  for (const host of [`evil.example:${port}`, `x.my-pc.tail1234.ts.net:${port}`, `my-pc.tail1234.ts.net:${port + 1}`]) {
    const res = await get(port, '/api/state', { ...auth, Host: host });
    assert.equal(res.status, 403, host);
    assert.match(res.body, /Invalid Host header/);
  }
  assert.equal((await get(port, '/api/state', { ...auth, Host: name, Origin: 'http://evil.example' })).status, 403);
});

test('a public host entry that is not a bare name is refused at start', async () => {
  for (const h of ['http://pc.ts.net', 'pc.ts.net:4545']) await assert.rejects(createCompanion({ dataDir: join(tmpdir(), 'unused'), publicHosts: [h] }), /OMP_WEB_PUBLIC_HOSTS/);
});

// The desktop app's "Allow phones on my network" binds 0.0.0.0; this PC's Tailscale adapter then lists its 100.x address.
test('bound to all interfaces, this PC\'s Tailscale address passes Host and Origin; a tailnet address of another device does not', async t => {
  const networkInterfaces = () => ({
    Ethernet: [{ family: 'IPv4', address: '192.168.1.17', internal: false }],
    Tailscale: [{ family: 'IPv4', address: '100.114.117.34', internal: false }, { family: 'IPv6', address: 'fd7a:115c:a1e0::482b:7523', internal: false }],
  });
  const port = await start(t, { password: 'pw-1234', networkInterfaces, tailscale: async () => null });
  const auth = { Authorization: 'Bearer pw-1234' };
  for (const host of ['100.114.117.34', '[fd7a:115c:a1e0::482b:7523]']) {
    assert.equal((await get(port, '/api/state', { ...auth, Host: `${host}:${port}`, Origin: `http://${host}:${port}` })).status, 200, host);
  }
  assert.equal((await get(port, '/api/state', { Host: `100.114.117.34:${port}` })).status, 401);
  assert.equal((await get(port, '/api/state', { ...auth, Host: `100.107.222.62:${port}` })).status, 403);
  assert.equal((await get(port, '/api/state', { ...auth, Host: `100.114.117.34:${port}`, Origin: 'http://evil.example' })).status, 403);
});

// The desktop app's tailnet listener (OMP_WEB_HOST=100.x) sits beside the 127.0.0.1 one; 127.0.0.2 stands in for the tailnet address.
test('an extra listener accepts its own address; the loopback listener keeps refusing it', { skip: process.platform === 'darwin' && 'macOS has no 127.0.0.2' }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-remote-auth-'));
  const app = await createCompanion({ dataDir, password: 'pw-1234', tailscale: async () => null });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const port = app.server.address().port;
  const extra = app.serve().listen(port, '127.0.0.2');
  await once(extra, 'listening');
  const auth = { Authorization: 'Bearer pw-1234' };
  assert.equal((await get(port, '/api/state', auth, '127.0.0.2')).status, 200);
  assert.equal((await get(port, '/api/state', { ...auth, Host: `127.0.0.2:${port}` })).status, 403);
  assert.equal((await get(port, '/api/state', auth)).status, 200);
});

// closeAllConnections() skips a socket handed to 'upgrade': a refused screen WebSocket whose phone went offline (it never closes
// its side) kept server.close() waiting, and with it the desktop app's tailnet rebind.
test('closing an extra listener does not wait for a refused WebSocket whose peer never closes', { skip: process.platform === 'darwin' && 'macOS has no 127.0.0.2' }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-remote-auth-'));
  const app = await createCompanion({ dataDir, password: 'pw-1234', tailscale: async () => null });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const port = app.server.address().port;
  const extra = app.serve().listen(port, '127.0.0.2');
  await once(extra, 'listening');
  const phone = connect({ port, host: '127.0.0.2', allowHalfOpen: true });
  t.after(() => phone.destroy());
  phone.on('error', () => {});
  await once(phone, 'connect');
  phone.write(`GET /api/screen/ws HTTP/1.1\r\nHost: 127.0.0.2:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
  const [reply] = await once(phone, 'data');
  assert.match(String(reply), /^HTTP\/1\.1 4\d\d /);
  const closed = await Promise.race([app.unserve(extra).then(() => true), new Promise(r => setTimeout(r, 1000, false))]);
  assert.equal(closed, true);
  assert.equal(extra.listening, false);
});

// The page a tailnet device gets carries a token of its own; the addresses are put on the socket, as no test PC has a tailnet.
test('over Tailscale the page opens without a login; the same token is worth nothing from anywhere else', async t => {
  const own = '100.90.1.2', dataDir = await mkdtemp(join(tmpdir(), 'omp-remote-auth-'));
  const open = async options => {
    const app = await createCompanion({ dataDir, password: 'pw-1234', tailscale: async () => ({ name: 'pc.tail1.ts.net', ips: [own] }), ...options });
    const at = { local: own, remote: '100.90.1.3' };
    app.server.prependListener('connection', s => Object.defineProperties(s, { localAddress: { get: () => at.local }, remoteAddress: { get: () => at.remote } }));
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    return { app, at, port: app.server.address().port };
  };
  const token = async (port, headers) => /name="omp-token" content="([^"]+)"/.exec((await get(port, '/', headers)).body)?.[1];
  const c = await open();
  t.after(async () => { await c.app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const given = await token(c.port), auth = { Authorization: 'Bearer ' + given };
  assert.ok(given);
  assert.notEqual(given, 'pw-1234');
  assert.equal((await get(c.port, '/api/state', auth)).status, 200);
  assert.equal((await get(c.port, '/api/state')).status, 401, 'a request without the page\'s token is still refused');
  for (const [name,value] of [['X-Forwarded-For','8.8.8.8'],['X-Forwarded-Host','pc.tail1.ts.net'],['X-Forwarded-Proto','https']]) {
    assert.equal(await token(c.port, { [name]:value }), undefined, 'a proxy brings in anyone');
  }
  assert.equal((await get(c.port, '/api/instance',{ ...auth,'X-Forwarded-Proto':'https' })).status,401);
  for (const [local, remote, what] of [['192.168.1.2', '192.168.1.3', 'the local network'], ['127.0.0.1', '127.0.0.1', 'this PC'], ['100.70.0.1', '100.70.0.2', 'a provider that uses the same address range']]) {
    Object.assign(c.at, { local, remote });
    assert.equal(await token(c.port), undefined, what);
    assert.equal((await get(c.port, '/api/state', auth)).status, 401, what);
  }
  await c.app.close();
  const strict = await open({ tailnetLogin: true });
  try { assert.equal(await token(strict.port), undefined, 'OMP_WEB_TAILNET_LOGIN=1'); } finally { await strict.app.close(); }
});

test('bad proxy logins back off without delaying a good token on the same socket address', async t => {
  const port = await start(t, { token: 'current-token' });
  const proxy = { 'X-Forwarded-For': '100.88.1.2' };
  const wrong = { ...proxy, Authorization: 'Bearer invalid' };
  const begin = performance.now();
  assert.equal((await get(port, '/api/instance', wrong)).status, 401);
  assert.ok(performance.now() - begin >= 120);
  const failed = get(port, '/api/instance', wrong);
  const auth = { Authorization: 'Bearer current-token' };
  const valid = Promise.all([get(port, '/api/instance', auth), get(port, '/api/instance', { ...proxy, ...auth })]);
  assert.equal(await Promise.race([valid.then(() => 'valid'), failed.then(() => 'failed')]), 'valid');
  assert.deepEqual((await valid).map(r => r.status), [200, 200]);
  assert.equal((await failed).status, 401);
});

test('a 500 logs stack locations without returning paths or recording request data', async t => {
  const logs = [];
  t.mock.method(console, 'error', (...values) => logs.push(values.join(' ')));
  const port = await start(t, {
    password: 'test-password',
    networkInterfaces() { throw new Error('/private/test-password\n    at private (/tmp/private-prompt.js:1:2)'); }
  });
  const result = await get(port, '/api/tailscale?query=sensitive-query', { Authorization: 'Bearer test-password' });
  assert.equal(result.status, 500);
  assert.equal(JSON.parse(result.body).error, 'Internal server error.');
  assert.match(logs.join('\n'), /at remote-auth.test.mjs:\d+:\d+/);
  assert.doesNotMatch(logs.join('\n'), /private|test-password|sensitive-query/);
});

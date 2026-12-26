import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';

async function deviceHost(t, legacy) {
  const dataDir = await mkdtemp(join(tmpdir(),'omp-devices-'));
  const tokenFile = join(dataDir,'connection-token');
  if (legacy) await writeFile(tokenFile,legacy);
  await writeFile(join(dataDir,'workspace.json'),JSON.stringify({
    projects:[], activity:[], sessions:[{id:'s',title:'Session',status:'paused',cwd:dataDir,messages:[],todos:[]}]
  }));
  let app, base;
  async function open() {
    if (app) await app.close();
    app = await createCompanion({ dataDir, omp:fakeOmp(), screen:true,
      screenCommand:[process.execPath,['-e','process.stdin.resume()']] });
    app.server.listen(0,'127.0.0.1');
    await once(app.server,'listening');
    base = 'http://127.0.0.1:' + app.server.address().port + '/api/';
  }
  t.after(async () => { await app?.close(); await rm(dataDir,{ recursive:true, force:true }); });
  await open();
  const call = async (path, body, token=app.token, cookie) => {
    const res = await fetch(base + path, { method:body ? 'POST':'GET',
      headers:{ 'Content-Type':'application/json', ...(token ? {Authorization:'Bearer '+token}:{}), ...(cookie?{Cookie:'omp_attach='+cookie}:{}) },
      body:body ? JSON.stringify(body):undefined });
    return { status:res.status, role:res.headers.get('X-OMP-Role'), data:await res.json() };
  };
  const pair = async role => {
    const result = await call('devices',{name:'Test '+role,role});
    assert.equal(result.status,201);
    return result.data;
  };
  const socket = (path,protocol) => new WebSocket(base.replace('http:','ws:')+path,protocol);
  return { open, call, pair, socket, tokenFile };
}

test('read-only devices can follow sessions but cannot modify the PC, read private data or bypass a header with a cookie', async t => {
  const {call,pair,open} = await deviceHost(t);
  const r = await pair('read'), w = await pair('full');
  await open();
  for (const path of ['state?session=s','sessions/s/messages','protocol','instance']) {
    const result = await call(path,null,r.token);
    assert.equal(result.status,200,path);
    assert.equal(result.role,'read');
  }
  for (const path of ['quick-start','devices','devices/revoke','sessions/s/command','upload','video','screen/ticket','push/register','restart','shutdown']) {
    const result = await call(path,{},r.token);
    assert.equal(result.status,403,path);
    assert.equal(result.data.code,'FORBIDDEN');
  }
  for (const path of ['devices','accounts','settings','draft','screen','commands','tool-image','attachment']) {
    assert.equal((await call(path,null,r.token)).status,403,path);
  }
  assert.equal((await call('attachment',null,null,r.token)).status,403);
  assert.equal((await call('attachment',null,r.token,w.token)).status,403);
  const change = await call('sessions/s/command',{type:'rename',name:'sensitive-title'},w.token);
  assert.equal(change.status,200);
  const list = (await call('devices')).data;
  assert.ok(Date.parse(list.devices.find(d=>d.id===r.device.id).lastSeen));
  assert.ok(list.audit.some(a=>a.deviceId===w.device.id && a.action==='rename' && a.sessionId==='s' && a.status===200));
  for (const secret of [r.token,w.token,'sensitive-title']) assert.ok(!JSON.stringify(list).includes(secret));
});

test('revoking a device closes its existing screen and revision stream and invalidates its remaining tickets', {timeout:15000}, async t => {
  const {call,pair,socket} = await deviceHost(t);
  const viewer = await pair('full'), other = await pair('read');
  const ticket = async path => (await call(path,{},viewer.token)).data.ticket;
  const screen = socket('screen/ws','omp-screen.'+await ticket('screen/ticket'));
  await once(screen,'open');
  const stream = socket('stream','omp.v2.'+await ticket('stream-ticket'));
  await once(stream,'open');
  const stale = await ticket('screen/ticket');
  const closed = Promise.all([once(screen,'close'),once(stream,'close')]);
  assert.equal((await call('devices/revoke',{id:viewer.device.id})).status,200);
  await closed;
  const denied = socket('screen/ws','omp-screen.'+stale);
  await once(denied,'error');
  assert.equal((await call('instance',null,viewer.token)).status,401);
  assert.equal((await call('instance',null,other.token)).status,200);
});

test('a shared 1.x token is a separate revocable device and stays revoked through a restart', async t => {
  const shared = 'a4'.repeat(32);
  const {call,open,tokenFile} = await deviceHost(t,shared);
  const list = (await call('devices')).data;
  assert.equal(list.current,'owner');
  assert.ok(list.devices.find(d=>d.id==='legacy')?.revocable);
  assert.equal((await call('instance',null,shared)).status,200);
  assert.equal((await call('devices/revoke',{id:'legacy'})).status,200);
  assert.equal((await call('instance',null,shared)).status,401);
  await open();
  assert.equal(await readFile(tokenFile,'utf8'),shared);
  assert.equal((await call('instance',null,shared)).status,401);
  assert.equal((await call('instance')).status,200);
});

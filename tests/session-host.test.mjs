// Sessions go on while the companion restarts: companions of one test share a data folder and a real host process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';
import { processAlive } from '../companion/cli/cli-live-common.mjs';
import { createHostClient } from '../companion/session-host/host-client.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(check, what) { for (let i = 0; i < 400; i++) { const v = await check(); if (v) return v; await wait(25); } assert.fail(`Timed out: ${what}`); }

async function bench(t, prefix = 'omp-host-') {
 const dir = await mkdtemp(path.join(os.tmpdir(), prefix)), pids = [];
 let app;
 const spawnHost = async build => {
  const id = randomUUID();
  const child = spawn(process.execPath, [fileURLToPath(new URL('./session-host-fixture.mjs', import.meta.url))], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, OMP_SESSION_HOST: JSON.stringify({ id, token: 'secret', build, dataDir: dir }) } });
  pids.push(child.pid);
  return until(() => readFile(path.join(dir, 'host', `${id}.json`), 'utf8').then(JSON.parse, () => null), 'the host starts');
 };
 const c = {
  dir, pids, spawnHost,
  /** Starts a companion. The one before it must have left (restart) or be dropped (crash). */
  async open({ build = 'one', on = true, ...opts } = {}) {
   let left;
   c.left = new Promise(r => { left = r; });
   app = await createCompanion({ dataDir: dir, omp: fakeOmp(), ...(on ? { sessionHost: { spawnHost, build } } : {}), restart: async resume => { c.resume = resume; return async () => { await app.close(); left(); }; }, ...opts });
   app.server.listen(0, '127.0.0.1');
   await once(app.server, 'listening');
   c.app = app;
  },
  async post(url, body) {
   const r = await fetch(`http://127.0.0.1:${app.server.address().port}/api${url}`, { method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
   const v = await r.json();
   if (!r.ok) throw Object.assign(new Error(v.error), { status: r.status });
   return v;
  },
  async restart(next) { await c.post('/restart', {}); await c.left; await c.open(next); },
  add(id, engine = 'claude') { app.store.projects[0] ??= { id: 'p', name: 'p', path: dir, color: '#123456' }; app.store.sessions.push({ id, projectId: app.store.projects[0].id, title: id, renamed: true, engine, cwd: dir, status: 'paused', messages: [], createdAt: new Date().toISOString() }); return c.s(id); },
  s: id => app.store.sessions.find(s => s.id === id),
  send: (id, body) => c.post(`/sessions/${id}/command`, body),
  text: id => c.s(id).messages.map(m => `${m.role}: ${m.text}`).join('\n'),
 };
 t.after(async () => { await app?.close().catch(() => {}); for (const pid of pids) try { process.kill(pid); } catch {} await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
 return c;
}

test('a turn goes on through a restart, in the same agent, and can be steered after it', async t => {
 // A real restart must still work when a private workspace exceeds the Unix socket path limit.
 const c = await bench(t, process.platform === 'win32' ? 'omp-host-' : 'omp-host-' + 'long-'.repeat(20));
 await c.open();
 c.add('a');
 await c.send('a', { type: 'prompt', message: 'something' });
 await until(() => c.text('a').includes('working on something'), 'the first text');
 await c.restart();
 assert.deepEqual(c.resume, [], 'nothing is to be resumed');
 assert.equal(c.s('a').status, 'running');
 await c.send('a', { type: 'auto_approve', enabled: true });
 await c.send('a', { type: 'steer', message: 'go on' });
 await until(() => c.s('a').status === 'review', 'the turn ends');
 assert.match(c.text('a'), /done in agent-1, auto-approve true/);
 assert.equal(c.s('a').messages.filter(m => m.role === 'assistant').length, 1, 'the text streamed before and after is one message');
 assert.equal(c.s('a').claudeHandoff, 'written by the agent', 'what the agent changes in its session reaches the panel');
 assert.equal(c.pids.length, 1);
});

test('what happens while no companion runs is caught up: a finished turn, a crash, a question', async t => {
 const c = await bench(t);
 await c.open();
 for (const [id, message] of [['fin', 'finish alone'], ['bad', 'crash'], ['ask', 'ask'], ['auto', 'approve later']]) { c.add(id); if (id === 'auto') c.s(id).autoApprove = true; await c.send(id, { type: 'prompt', message }); }
 await until(() => c.s('ask').uiRequests?.length, 'the question');
 await c.post('/restart', {});
 await c.left;
 await wait(1200);
 await c.open();
 await until(() => c.s('fin').status === 'review', 'the finished turn');
 assert.equal(c.s('fin').messages.at(-1).text, 'half and whole');
 assert.equal(c.s('bad').status, 'error');
 assert.equal(c.s('bad').error, 'It broke.');
 await until(() => c.text('auto').includes('answered true'), 'the approval that came up meanwhile is given');
 assert.equal(c.s('ask').uiRequests?.[0]?.id, 'q1', 'the open question is still there');
 await c.send('ask', { type: 'answer', id: 'q1', value: 'B' });
 await until(() => c.text('ask').includes('answered B'), 'its answer arrives');
 await until(() => c.s('ask').status === 'review', 'and its turn ends');
});

test('a queued message and a running compaction survive the restart', async t => {
 const c = await bench(t);
 await c.open();
 c.add('q'); c.add('k', 'omp');
 await c.send('q', { type: 'prompt', message: 'finish alone' });
 c.s('q').queuedMessages = [{ id: 'm2', text: 'second', at: new Date().toISOString() }];
 await c.send('k', { type: 'prompt', message: 'x' });
 await c.send('k', { type: 'steer', message: 'x' });
 await until(() => c.s('k').status === 'review', 'the first turn');
 await c.send('k', { type: 'compact' });
 assert.ok(c.s('k')._task);
 await c.restart();
 await until(() => c.text('k').includes('Context compacted'), 'the compaction is reported');
 assert.equal(c.s('k')._task, undefined);
 await until(() => c.text('q').includes('working on second'), 'the queued message goes out once');
 assert.equal(c.s('q').messages.filter(m => m.text === 'second').length, 1);
 await until(() => !c.s('q').queuedMessages.length, 'it leaves the queue');
});

test('after a crash the old host is stopped, and quitting stops the current one', async t => {
 const c = await bench(t);
 await c.open();
 c.add('a');
 await c.send('a', { type: 'prompt', message: 'x' });
 await c.app.flush();
 // A second companion on the same folder must leave a host that is in use alone.
 const first = c.app;
 await assert.rejects(c.open(), /already open/);
 assert.ok(processAlive(c.pids[0]), 'in use: left running');
 await first.close();
 await until(() => !processAlive(c.pids[0]), 'quitting stops it');
 await c.open();
 c.add('b');
 await c.send('b', { type: 'prompt', message: 'new work' });
 await c.app.close();
 await until(() => !processAlive(c.pids[1]), 'quitting stops this one too');
 assert.deepEqual((await readdir(path.join(c.dir, 'host'))).filter(n => n.endsWith('.json')), []);
});

test('a companion of another build takes the turn over and starts the next one in a host of its own', async t => {
 const c = await bench(t);
 await c.open();
 c.add('a');
 await c.send('a', { type: 'prompt', message: 'x' });
 await c.restart({ build: 'two' });
 assert.equal(c.pids.length, 1, 'a new host starts only when needed');
 await c.send('a', { type: 'steer', message: 'x' });
 await until(() => c.s('a').status === 'review', 'the turn ends in the old host');
 await until(() => !processAlive(c.pids[0]), 'the old host stops');
 assert.equal(c.s('a').status, 'review');
 await c.send('a', { type: 'prompt', message: 'again' });
 await until(() => c.text('a').includes('working on again'), 'the new host takes over');
});

test('a host that died before the restart ended: its working sessions resume the old way', async t => {
 const c = await bench(t);
 await c.open();
 c.add('a');
 await c.send('a', { type: 'prompt', message: 'x' });
 await c.post('/restart', {});
 await c.left;
 process.kill(c.pids[0]);
 await until(() => !processAlive(c.pids[0]), 'the host is gone');
 await c.open();
 await until(() => c.text('a').includes('Companion restarted; resuming'), 'it is resumed');
});

test('off: no host process, and the switch applies from the next start', async t => {
 const c = await bench(t);
 await c.open({ on: false, sessionHost: false });
 await assert.rejects(c.post('/session-host', { on: true }), { status: 409 });
 assert.equal(c.pids.length, 0);
});

test('a crashed process affects one session, which can start again alongside its sibling', async t => {
 const c = await bench(t);
 await c.open();
 for (const id of ['one','two']) {
  c.add(id);
  await c.send(id,{type:'prompt',message:'work'});
  await until(()=>c.text(id).includes('working on work'),'turn started');
 }
 assert.equal(c.pids.length,2);
 process.kill(c.pids[0],'SIGKILL');
 await until(()=>c.s('one').status==='error','crash reaches the panel');
 assert.match(c.s('one').error,/host/i);
 assert.equal(c.s('two').status,'running');
 await c.send('two',{type:'steer',message:'finish'});
 await until(()=>c.s('two').status==='review','sibling still answers');
 await c.send('one',{type:'prompt',message:'recover'});
 await until(()=>c.text('one').includes('working on recover'),'a fresh host takes the session');
 await c.app.close();
 await until(()=>c.pids.every(pid=>!processAlive(pid)),'all workers exited');
});

test('a desktop update keeps the active turn and releases its idle worker',async t=>{
 const c=await bench(t);
 await c.open();
 c.add('active');
 await c.send('active',{type:'prompt',message:'continue'});
 await until(()=>c.text('active').includes('working on continue'),'the turn started');
 assert.deepEqual(await c.app.close(undefined,{update:true}),[]);
 assert.ok(processAlive(c.pids[0]));
 await c.open({hostIdleMs:0});
 await c.send('active',{type:'steer',message:'finish'});
 await until(()=>c.s('active').status==='review','finished after the update');
 await until(()=>!processAlive(c.pids[0]),'the idle worker exited');
 assert.equal(c.s('active').status,'review');
});

test('a spare worker waits for the next session, is replaced when taken and leaves with the companion', async t => {
 const c = await bench(t);
 const client = createHostClient({ dataDir: c.dir, build: 'one', spawnHost: c.spawnHost });
 client.omp.warm();
 await client.ready();
 client.prune();
 assert.equal(c.pids.length, 1);
 const open = (host, id) => { const s = { id }; let r; r = host.start({ cwd: c.dir, args: [], s, onEvent() {}, onExit() {} }); return r; };
 const cli = open(client.claude, 'cli');
 await cli.ready;
 assert.equal(c.pids.length, 2, 'another engine leaves the spare to OMP');
 const omp = open(client.omp, 'omp');
 await omp.ready;
 await until(() => client.pids().length === 3, 'the next spare');
 // A helper (a command list, the accounts) borrows the spare.
 const probe = client.omp.start({ cwd: c.dir, args: [], onEvent() {}, onExit() {} });
 await probe.ready; await probe.kill();
 assert.equal(c.pids.length, 3);
 await omp.kill();
 client.prune();
 await until(() => !processAlive(c.pids[0]), 'the session took its worker with it');
 assert.ok(processAlive(c.pids[2]), 'the spare stays');
 await client.releaseSpare();
 assert.ok(!processAlive(c.pids[2]));
 await client.shutdown();
 assert.ok(c.pids.every(pid => !processAlive(pid)));
});

test('an idle session keeps its process while it is shared', async t => {
 const c = await bench(t);
 await c.open({ hostIdleMs: 0 });
 c.add('shared');
 await c.send('shared', { type: 'prompt', message: 'x' });
 c.s('shared')._status = { collab: 'Shared' };
 await c.send('shared', { type: 'steer', message: 'finish' });
 await until(() => c.s('shared').status === 'review', 'the turn ended');
 await new Promise(r => setTimeout(r, 9000));
 assert.ok(processAlive(c.pids[0]));
 delete c.s('shared')._status.collab;
 await until(() => !processAlive(c.pids[0]), 'then it is released');
});

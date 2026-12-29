import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { sessionRuntime } from '../companion/session-host/session-runtime.mjs';

async function fixture(t) {
 const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omp-session-runtime-'));
 t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
 const resources = path.join(dataDir, 'installed');
 const bun = path.join(resources, 'binary');
 for (const file of ['binary', 'companion/session-host-main.mjs', 'node_modules/sdk/native.node', 'local-dist/shared.js']) {
  await fs.mkdir(path.dirname(path.join(resources, file)), { recursive: true });
  await fs.writeFile(path.join(resources, file), 'old ' + file);
 }
 const host = path.join(dataDir, 'host');
 await fs.mkdir(host);
 const launched = [];
 const launch = async (options, copy) => { launched.push(copy); };
 const create = (version, opts) => sessionRuntime({ dataDir, resources, bun, version, launch, copyWaitMs: 60_000, ...opts });
 return { dataDir, host, bun, resources, launched, create };
}

test('running hosts use a release copy and keep their binary, SDK and scripts across a complete app swap', async t => {
 const { dataDir, host, bun, resources, launched, create } = await fixture(t);
 const v2 = create('2.0.0');
 await Promise.all([v2.launch({}), v2.launch({})]);
 const [old] = launched;
 assert.ok(old);
 assert.deepEqual(launched[1], old);
 await fs.writeFile(path.join(host, 'active.json'), JSON.stringify({ runtime: old.bun }));
 assert.equal(await v2.canDetach(), true);
 // Overwrite in place first. A hard link to the installation would see this change.
 await fs.writeFile(bun, 'new binary');
 await fs.writeFile(path.join(resources, 'node_modules/sdk/native.node'), 'new addon');
 const v3 = create('2.1.0');
 await v3.launch({});
 const next = launched.at(-1);
 assert.notEqual(next.bun, old.bun);
 await fs.rename(resources, path.join(dataDir, 'previous'));
 await v3.prune();
 assert.equal(await fs.readFile(old.bun, 'utf8'), 'old binary');
 assert.equal(await fs.readFile(old.script, 'utf8'), 'old companion/session-host-main.mjs');
 assert.equal(await fs.readFile(path.join(path.dirname(old.bun), 'node_modules/sdk/native.node'), 'utf8'), 'old node_modules/sdk/native.node');
 assert.equal(await v3.canDetach(), true);
 await fs.unlink(path.join(host, 'active.json'));
 await v3.prune();
 await assert.rejects(fs.access(old.bun), { code: 'ENOENT' });
 assert.equal(await fs.readFile(next.bun, 'utf8'), 'new binary');
});

test('unavailable copies and a host attached to the original installation select pause and resume', async t => {
 const { dataDir, host, bun, resources, launched, create } = await fixture(t);
 await fs.rm(path.join(resources, 'node_modules'), { recursive: true });
 const v2 = create('2.0.0');
 await v2.launch({});
 assert.deepEqual(launched, [null]);
 assert.equal(await v2.canDetach(), false);
 assert.deepEqual(await fs.readdir(path.join(dataDir, 'session-runtimes')), []);
 const next = create('2.0.1');
 for (const record of [JSON.stringify({ runtime: bun }), '{}', '{']) {
  await fs.writeFile(path.join(host, 'active.json'), record);
  assert.equal(await next.canDetach(), false);
 }
});

test('a timeout waiting for the desktop shell never launches the same session twice', async t => {
 const { create } = await fixture(t);
 let calls = 0;
 const runtime = create('2.0.0', { launch: async () => { calls++; throw Object.assign(new Error('late'), { code: 'ETIMEDOUT' }); } });
 await assert.rejects(runtime.launch({}), /late/);
 assert.equal(calls, 1);
});

test('a session does not wait for the copy: hosts run from the app until it is complete', async t => {
 const { launched, create } = await fixture(t);
 const runtime = create('2.0.0', { copyWaitMs: 0 });
 await runtime.launch({});
 assert.deepEqual(launched, [null]);
 assert.equal(await runtime.canDetach(), false);
 for (let i = 0; i < 200 && !launched.at(-1); i++) { await new Promise(r => setTimeout(r, 10)); await runtime.launch({}); }
 assert.ok(launched.at(-1)?.bun, 'the finished copy is used');
});

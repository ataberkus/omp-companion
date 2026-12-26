import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';
import { engines, engineById, engineFor, engineInfo, requestedEngine } from '../companion/engines/index.mjs';

test('the registry keeps implicit OMP sessions and rejects unknown engine ids', () => {
  assert.equal(requestedEngine({}), engines.omp);
  assert.equal(engineFor({}), engines.omp);
  for (const engine of ['toString', ['agy'], '__proto__', 'other']) assert.throws(() => requestedEngine({ engine }), /Engine must/);
});

for (const { id, name, capabilities } of engineInfo) {
  test(name + ' owns terminal handover, command handling and runner selection', async () => {
    const engine = engineById(id);
    const host = fakeOmp();
    const ctx = {
      omp: host, [id + 'Host']: host, [id + 'Live']: { terminalHolds: key => key === 'external' },
      commands: new Map(), runners: new Map(), persist() {}, notice() {},
    };
    assert.equal(engine.host(ctx), host);
    const s = { id: 'test', [engine.sessionKey]: 'external' };
    await engine.activate(ctx, s);
    assert.equal(engineFor(s), engine);
    const prompt = () => engine.command(ctx, s, { type: 'prompt', message: 'hello' });
    await assert.rejects(async () => prompt(), /open in .* in a terminal/);
    s[engine.sessionKey] = 'panel';
    assert.equal(await prompt(), undefined, 'normal prompts go to the shared queue');
    if (capabilities.permissionModes) {
      await assert.rejects(engine.command(ctx, s, { type: 'prompt', message: '/goal reach 100%' }), /OMP command/);
      await engine.command(ctx, s, { type: 'permission_mode', mode: 'plan' });
      assert.equal(s[id + 'Permission'], 'plan');
    }
  });
}

test('dashboard capabilities match the adapters used to start and configure sessions', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-engine-list-'));
  const omp = fakeOmp(), app = await createCompanion({ dataDir, omp });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function request(path, body) {
    const res = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + app.token, 'Content-Type': 'application/json' },
    });
    const data = await res.json();
    assert.equal(res.ok, true, JSON.stringify(data));
    return data;
  }
  const { engines: entries } = await request('state?session=');
  assert.deepEqual(entries, engineInfo);
  assert.deepEqual(entries.map(e => e.id).sort(), ['agy', 'claude', 'codex', 'omp']);
  const selectors = { omp: 'provider/one', agy: 'antigravity-cli/gemini-4-carbon', claude: 'anthropic/sonnet', codex: 'codex-cli/gpt-5' };
  for (const { id, capabilities } of entries) {
    const model = selectors[id];
    const s = await request('quick-start', { path: dataDir, engine: id, model, thinking: 'high', fast: true });
    assert.equal(engineFor(s).id, id);
    assert.equal(s.provider + '/' + s.model, model);
    assert.equal(s.thinkingChoice, 'high');
    assert.equal(!!s.prefs?.fast, !!capabilities.fast);
    if (capabilities.permissionModes) {
      const next = await request('sessions/' + s.id + '/command', { type: 'permission_mode', mode: 'plan' });
      assert.equal(next[id + 'Permission'], 'plan');
    }
  }
  assert.equal(omp.sessions.length, 0, 'configuring a session never starts work');
});

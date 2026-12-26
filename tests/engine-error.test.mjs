import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';

async function open(t, omp) {
  const dir = await mkdtemp(join(tmpdir(), 'omp-engine-error-'));
  let app;
  t.after(async () => { if (app) await app.close(); await rm(dir, { recursive: true, force: true }); });
  const at = new Date().toISOString();
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ projects: [], sessions: [{ id: 'session', title: 'Errors', cwd: dir, status: 'paused', native: false, messages: [], todos: [], createdAt: at, updatedAt: at }], activity: [] }));
  app = await createCompanion({ dataDir: dir, omp });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  return async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return [res.status, await res.json()];
  };
}

test('the reason an engine does not start reaches the dashboard, a bug in the companion does not', async t => {
  const why = 'No models available. Log in to a provider.';
  let failure = new Error(why);
  const call = await open(t, fakeOmp({ open() { throw failure; } }));
  for (const [path, body] of [['sessions/session/command', { type: 'prompt', message: '/todo list' }], ['sessions/session/command', { type: 'tree' }], ['commands?session=session']]) {
    const [status, data] = await call(path, body);
    assert.deepEqual([status, data.error], [502, why], path + ' ' + (body?.type || ''));
  }
  const omp = fakeOmp({ tree() { throw new TypeError('secret prompt text is not a function'); } });
  const [status, data] = await (await open(t, omp))('sessions/session/command', { type: 'tree' });
  assert.deepEqual([status, data.error], [500, 'Internal server error.']);
});

test('the session tree moves and labels entries', async t => {
  const omp = fakeOmp({ tree: () => ({ roots: [] }) }), start = omp.start, seen = [];
  omp.start = options => Object.assign(start(options), {
    navigate: async id => { seen.push(['navigate', id]); return { cancelled: true }; },
    setLabel: async (id, label) => { seen.push(['label', id, label]); },
    copyText: async what => { seen.push(['copy', what]); return { text: 'copied' }; },
  });
  const call = await open(t, omp), command = body => call('sessions/session/command', body);
  const results = [await command({ type: 'set_label', entryId: 'e1', label: 'Start' }), await command({ type: 'copy_text', what: 'code' }), await command({ type: 'navigate_tree', entryId: 'e1' })];
  assert.deepEqual(results.map(r => r[0]), [200, 200, 200], JSON.stringify(results.map(r => r[1].error)));
  assert.deepEqual(seen, [['label', 'e1', 'Start'], ['copy', 'code'], ['navigate', 'e1']]);
});

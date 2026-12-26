import { savedWorkspace, savedMessages, observeWrites } from './saved-workspace.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';

// An idle runner's background refresh should leave both metadata and messages untouched.
// Runs about 13 s (three refresh ticks); bun's test runner otherwise stops a test after 5 s.
test('an idle live session does not rewrite the workspace on background refresh', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-idle-save-'));
  let app;
  t.after(async () => { if (app) await app.close(); await rm(dir, { recursive: true, force: true }); });
  const omp = fakeOmp({ state: () => ({ todoPhases: [], isSettled: true }) });
  const at = new Date().toISOString();
  const file = join(dir, 'workspace.json');
  await writeFile(file, JSON.stringify({ projects: [{ id: 'project', path: dir, name: 'Project' }], sessions: [{ id: 'session', projectId: 'project', title: 'Chat', status: 'paused', cwd: dir, model: 'OMP default', native: false, messages: [{ id: 'm1', role: 'assistant', text: 'Earlier reply', at }], todos: [], createdAt: at, updatedAt: at }], activity: [] }));
  app = await createCompanion({ dataDir: dir, omp });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/commands?session=session`, { headers: { Authorization: 'Bearer ' + app.token } });
  assert.equal(res.status, 200);
  // Let the first refresh (advisor status probe, model fields) settle, then watch two more refresh ticks.
  await new Promise(r => setTimeout(r, 4500));
  await app.flush();
  const writes = observeWrites(dir);
  // Nor serialize its transcript only to find it unchanged: an enumerable getter counts each serialization.
  let serialized = 0;
  Object.defineProperty(app.store.sessions[0].messages[0], 'probe', { get() { serialized++; return undefined; }, enumerable: true, configurable: true });
  await new Promise(r => setTimeout(r, 8500));
  await app.flush();
  assert.deepEqual(writes(), []);
  assert.equal(serialized, 0, 'the idle transcript was not serialized by background refreshes');
});

// Old workspaces with embedded messages migrate to separate rows.
test('a streaming session rewrites only its own transcript, and transcripts survive migration and restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-transcript-save-'));
  let app;
  t.after(async () => { if (app) await app.close(); await rm(dir, { recursive: true, force: true }); });
  const omp = fakeOmp({
    prompt(c) {
      if (!c.message.startsWith('/')) setImmediate(() => {
        this.emit({ type: 'agent_start' });
        this.emit({ type: 'message_start', message: { role: 'assistant' } });
        for (const delta of ['Hello', ' streamed', ' world']) this.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } });
        this.emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Hello streamed world' }], stopReason: 'stop' } });
        this.emit({ type: 'prompt_result', id: c.id, agentInvoked: true, status: 'completed', sessionSettled: true });
      });
      return { agentInvoked: true };
    },
    state: () => ({ todoPhases: [], isSettled: true }),
  });
  const at = new Date().toISOString();
  const session = (id, text) => ({ id, projectId: 'project', title: id, status: 'paused', cwd: dir, model: 'OMP default', native: false, messages: [{ id: id + '-old', role: 'user', text, at }], todos: [], createdAt: at, updatedAt: at });
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ projects: [{ id: 'project', path: dir, name: 'Project' }], sessions: [session('a', 'earlier in a'), session('b', 'earlier in b')], activity: [] }));
  const open = async () => { app = await createCompanion({ dataDir: dir, omp }); app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); };
  const transcript = id => savedMessages(dir, id).map(m => m.text);
  await open();
  assert.ok(savedWorkspace(dir).sessions.every(s => !('messages' in s)), 'metadata no longer embeds transcripts');
  assert.deepEqual(transcript('a'), ['earlier in a']);
  assert.deepEqual(transcript('b'), ['earlier in b']);
  const writes = observeWrites(dir);

  const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/sessions/a/command`, { method: 'POST', headers: { Authorization: 'Bearer ' + app.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'prompt', message: 'Go' }) });
  assert.equal(res.status, 200);
  const a = app.store.sessions.find(s => s.id === 'a');
  for (let n = 0; n < 100 && a.status !== 'review'; n++) await new Promise(r => setTimeout(r, 20));
  assert.equal(a.status, 'review');
  await app.flush();
  assert.deepEqual(transcript('a'), ['earlier in a', 'Go', 'Hello streamed world']);
  assert.ok(writes().includes('a'));
  assert.ok(!writes().includes('b'), 'an idle session keeps its message rows');

  await app.close(); app = undefined;
  await open();
  assert.deepEqual(app.store.sessions.find(s => s.id === 'a').messages.map(m => m.text), ['earlier in a', 'Go', 'Hello streamed world']);
  assert.deepEqual(app.store.sessions.find(s => s.id === 'b').messages.map(m => m.text), ['earlier in b']);
});

// Transcripts are held in memory only once something reads them: hundreds of sessions'
// transcripts cost more than the rest of the companion. Saves skip the unread ones; replies that carry a transcript read it.
test('transcripts are held only once read; saves skip the unread ones; replies and restarts still have them all', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-transcript-lazy-'));
  let app;
  t.after(async () => { if (app) await app.close(); await rm(dir, { recursive: true, force: true }); });
  const at = new Date().toISOString();
  const session = id => ({ id, projectId: 'project', title: id, status: 'paused', cwd: dir, model: 'OMP default', native: false, todos: [], createdAt: at, updatedAt: at });
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ projects: [{ id: 'project', path: dir, name: 'Project' }], sessions: ['a', 'b', 'c'].map(session), activity: [] }));
  await mkdir(join(dir, 'transcripts'));
  for (const id of ['a', 'b', 'c']) await writeFile(join(dir, 'transcripts', id + '.json'), JSON.stringify([{ id: id + '1', role: 'user', text: 'earlier in ' + id, at }]));
  const open = async () => { app = await createCompanion({ dataDir: dir, omp: fakeOmp() }); app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); };
  const call = async (path, body) => { const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + app.token, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return res.json(); };
  const held = id => !Object.getOwnPropertyDescriptor(app.store.sessions.find(s => s.id === id), 'messages').get;
  await open();
  assert.deepEqual(['a', 'b', 'c'].map(held), [false, false, false], 'nothing read yet, nothing held');

  assert.deepEqual((await call('/state?session=a&since=&store=')).tx.messages.map(m => m.text), ['earlier in a']);
  assert.deepEqual(['a', 'b', 'c'].map(held), [true, false, false], 'viewing a session holds its transcript only');
  const full = await call('/state');
  assert.deepEqual(full.sessions.map(s => s.messages?.map(m => m.text)), [['earlier in a'], ['earlier in b'], ['earlier in c']], 'the whole store still carries every transcript');
  assert.equal(held('b'), false, 'read for that reply only');
  const renamed = await call('/sessions/b/command', { type: 'rename', name: 'b renamed' });
  assert.deepEqual(renamed.messages.map(m => m.text), ['earlier in b'], 'a command\'s reply carries the transcript as before');

  const writes = observeWrites(dir);
  app.store.sessions.find(s => s.id === 'a').messages.push({ id: 'a2', role: 'assistant', text: 'new in a', at });
  await app.close(); app = undefined; // quitting saves every session
  assert.deepEqual(savedMessages(dir, 'a').map(m => m.text), ['earlier in a', 'new in a']);
  assert.ok(!writes().includes('b') && !writes().includes('c'), 'unread transcripts are not rewritten');
  assert.ok(savedWorkspace(dir).sessions.every(s => !('messages' in s)));

  await open();
  assert.deepEqual(app.store.sessions.map(s => [s.title, s.messages.map(m => m.text)]), [['a', ['earlier in a', 'new in a']], ['b renamed', ['earlier in b']], ['c', ['earlier in c']]]);
  await app.close(); app = undefined;
  assert.equal(JSON.parse(await readFile(join(dir, 'transcripts', 'a.json'), 'utf8')).length, 1, 'the v1 rollback copy was never overwritten');
});

test('a damaged v1 transcript affects only its own session and survives both migration and the next restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-transcript-damage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = ['a', 'b'].map(id => ({ id, projectId: 'p', title: id, status: 'paused', cwd: dir, todos: [] }));
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ projects: [{ id: 'p', path: dir }], sessions, activity: [] }));
  await mkdir(join(dir, 'transcripts'));
  const bad = join(dir, 'transcripts', 'b.json');
  await writeFile(bad, '[{"id":"b1",');
  await writeFile(join(dir, 'transcripts', 'a.json'), JSON.stringify([{ id: 'a1', role: 'user', text: 'first' }]));
  for (let launch = 0; launch < 2; launch++) {
    const app = await createCompanion({ dataDir: dir, omp: fakeOmp() });
    try {
      const [a, b] = app.store.sessions;
      assert.deepEqual(a.messages.map(m => m.text), ['first']);
      assert.equal(b.messages[0].role, 'system');
      assert.match(b.messages[0].text, /damaged|could not be read/i);
    } finally { await app.close(); }
    assert.equal(await readFile(bad, 'utf8'), '[{"id":"b1",');
  }
});

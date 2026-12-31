import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { busySessions, createCompanion } from '../companion/server.mjs';
import { entryMessages } from '../companion/sessions/transcript.mjs';
import { fakeOmp } from './fake-omp.mjs';

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'omp-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('SDK /live controls, device reconnection, transcript order, voice delegation and call lifetime', async t => {
  const dir = await temporary(t);
  const { PATH, SystemRoot, TEMP, TMP } = process.env;
  await promisify(execFile)(process.versions.bun ? process.execPath : 'bun', [fileURLToPath(new URL('live-host-sdk.mjs', import.meta.url))], {
    cwd: dir, timeout: 60000,
    env: { PATH, SystemRoot, TEMP, TMP, HOME: dir, USERPROFILE: dir, PI_CODING_AGENT_DIR: dir, OMP_SESSIONS_DIR: dir },
  });
});

const requests = [{ type: 'text', text: 'Inspect the code' }];
const projection = messages => messages.map(m => [m.role, m.text]);
test('reopened calls retain both speakers and the agent request, not control records or hidden data', () => {
  const rows = [
    { type: 'custom', customType: 'live-call', data: { model: 'gpt-live' } },
    { type: 'custom', customType: 'live-transcript', data: { role: 'user', text: 'Hello' } },
    { type: 'custom', customType: 'live-transcript', data: { role: 'assistant', text: 'Checking.' } },
    { type: 'custom_message', customType: 'live-delegation', content: requests, details: { id: 'hidden' }, display: true },
  ];
  const entries = rows.map((m, i) => ({ ...m, id: String(i + 1), parentId: i ? String(i) : null, timestamp: new Date(i + 1).toISOString() }));
  assert.deepEqual(projection(entryMessages(entries)), [['live-user', 'Hello'], ['live-assistant', 'Checking.'], ['live-delegation', 'Inspect the code']]);
});

test('live frames reach the dashboard with in-place reply corrections, levels and one request while work continues', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-live-events-'));
  const at = new Date().toISOString();
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ projects: [], sessions: [{ id: 's', cwd: dir, title: 'Call', status: 'paused', native: false, messages: [], todos: [], createdAt: at, updatedAt: at }], activity: [] }));
  const omp = fakeOmp({ prompt() { return { agentInvoked: false }; } });
  const app = await createCompanion({ dataDir: dir, omp });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const command = (type, message) => fetch(`http://127.0.0.1:${app.server.address().port}/api/sessions/s/command`, {
    method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, message }),
  });
  assert.equal((await command('prompt', '/live')).status, 200);
  // Account and slash-command discovery can open their own short-lived --no-session probes.
  const live = omp.sessions.find(s => s.cwd === dir && !s.args.includes('--no-session'));
  const session = app.store.sessions[0], emit = frame => live.emit(frame);
  const widget = (phase, muted = false) => emit({ type: 'extension_ui_request', id: 'widget', method: 'setWidget', widgetKey: 'live', widgetLines: phase && [phase], widgetLive: phase && { id: 'voice', phase, muted, ready: true } });
  widget('listening');
  emit({ type: 'live_levels', input: 0.1, output: 0.2 });
  assert.equal(busySessions([session]), 1, 'quit and update must warn even between agent turns');
  assert.equal(session._live.input, 0.1);
  assert.equal(session._live.output, 0.2);
  widget('muted', true);
  assert.equal(session._live.muted, true);
  emit({ type: 'live_transcript', role: 'assistant', id: 'reply', text: 'Checking', final: false });
  assert.equal(session.messages.at(-1).text, 'Checking');
  emit({ type: 'live_transcript', role: 'user', id: 'voice-user', text: 'Please check.', final: true, before: 'reply' });
  emit({ type: 'message_end', message: { role: 'custom', customType: 'live-delegation', display: true, content: requests } });
  emit({ type: 'live_transcript', role: 'assistant', id: 'reply', text: 'Checking now.', final: true });
  assert.deepEqual(projection(session.messages.filter(m => m.role.startsWith('live-'))), [['live-user', 'Please check.'], ['live-assistant', 'Checking now.'], ['live-delegation', 'Inspect the code']]);
  emit({ type: 'agent_start' });
  assert.equal((await command('follow_up', '/live unmute')).status, 200);
  assert.equal(live.calls.findLast(c => c.method === 'prompt').args[0].message, '/live unmute', 'never unmute later when the delegation completes');
  assert.equal(session.status, 'running');
  widget();
  assert.equal(session._live, undefined);
  emit({ type: 'notice', kind: 'live-login', level: 'error', message: 'No Codex OAuth credential. Use /login openai-codex.' });
  assert.match(JSON.stringify(session._loginNeeded), /openai-codex/);
});

test('/live typed in a second session is refused while a call uses the computer, not while it uses a phone', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-live-second-'));
  const at = new Date().toISOString();
  const row = { cwd: dir, status: 'paused', native: false, messages: [], todos: [], createdAt: at, updatedAt: at };
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ projects: [], sessions: [{ ...row, id: 'a', title: 'First' }, { ...row, id: 'b', title: 'Second' }], activity: [] }));
  const omp = fakeOmp({ prompt() { return { agentInvoked: false }; } });
  const app = await createCompanion({ dataDir: dir, omp });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const send = async (id, message) => {
    const r = await fetch(`http://127.0.0.1:${app.server.address().port}/api/sessions/${id}/command`, {
      method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'prompt', message }),
    });
    return [r.status, JSON.stringify(await r.json())];
  };
  const first = app.store.sessions.find(s => s.id === 'a');
  first._live = { id: 'call', phase: 'listening' };
  for (const message of ['/live', '/live start']) {
    const [status, body] = await send('b', message);
    assert.equal(status, 409);
    assert.match(body, /A live call is running in “First”/);
  }
  assert.equal(omp.sent('prompt').length, 0);
  assert.equal((await send('a', '/live'))[0], 200, 'its own session still ends it');
  first._live = { id: 'call', phase: 'listening', remote: 'iPhone' };
  assert.equal((await send('b', '/live'))[0], 200);
});

test('a phone starts /live with its own audio, and its beats get through while the start holds the session', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-live-phone-'));
  const at = new Date().toISOString();
  const row = { cwd: dir, title: 'Call', status: 'paused', native: false, messages: [], todos: [], createdAt: at, updatedAt: at };
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ projects: [], sessions: [{ ...row, id: 's' }, { ...row, id: 'idle' }], activity: [] }));
  const answering = Promise.withResolvers(), connected = Promise.withResolvers();
  let busy = false;
  const omp = fakeOmp({
    prompt() { return { agentInvoked: false }; },
    liveAudio({ op }) {
      if (op === 'offer' && busy) throw new Error('A live session is already active. End it first.');
      if (op === 'answer') { answering.resolve(); return connected.promise; }
      return op === 'offer' ? undefined : { active: op === 'beat', muted: true };
    },
  });
  const app = await createCompanion({ dataDir: dir, omp });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const audio = async (body, id = 's') => {
    const r = await fetch(`http://127.0.0.1:${app.server.address().port}/api/sessions/${id}/command`, {
      method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'live_audio', ...body }),
    });
    return [r.status, await r.json()];
  };
  assert.deepEqual(await audio({ op: 'beat', call: 'c' }, 'idle'), [200, { active: false }]);
  assert.equal((await audio({ op: 'start', sdp: 'nonsense' }))[0], 400);
  const sdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
  const started = audio({ op: 'start', sdp, label: 'iPhone' });
  await answering.promise;
  assert.deepEqual(await audio({ op: 'beat', call: 'c', input: 7, output: 'x', playback: 'p'.repeat(900) }), [200, { active: true, muted: true }]);
  connected.resolve({ active: true, call: 'c', sdp: 'v=0 answer', muted: false });
  assert.deepEqual(await started, [200, { active: true, call: 'c', sdp: 'v=0 answer', muted: false }]);
  const sent = omp.sent('liveAudio').map(([request]) => request);
  assert.deepEqual(sent[0], { op: 'offer', sdp, label: 'iPhone' }, 'the SDP keeps its line ends');
  assert.deepEqual([sent.find(x => x.op === 'beat').input, sent.find(x => x.op === 'beat').output], [1, 0]);
  assert.equal(sent.find(x => x.op === 'beat').playback.length, 500);
  assert.equal(omp.sent('prompt').filter(([p]) => p.message === '/live phone').length, 1);
  busy = true;
  const [status, reply] = await audio({ op: 'start', sdp });
  assert.equal(status, 409);
  assert.match(JSON.stringify(reply), /already active/);
  assert.equal(omp.sent('prompt').filter(([p]) => p.message === '/live phone').length, 1);
});

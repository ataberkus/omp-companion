// Run by live-host.test.mjs in its own Bun process: the SDK loads TypeScript and the transport
// replacement must neither escape into other tests nor open a real microphone or network connection.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mock } from 'bun:test';
import '../companion/omp/hosts/command-hosts.mjs';
import { host } from '../companion/omp/hosts/live-host.mjs';
import { ompSources, RUNTIME_FILES } from '../companion/omp/omp-sdk.mjs';

const [src] = ompSources();
const url = name => pathToFileURL(join(src, name)).href;
const { Settings } = await import(url('config/settings.ts'));
const settings = Settings.isolated({ 'live.provider': 'codex', 'live.sleepPrevention': 'display', 'live.voice': 'Cove' });
let media, suspended = 0, awake = 0, loggedIn = true, connecting;
class Media {
  sent = [];
  get sdpAnswer() { return this.options.sdpOffer && 'answer to ' + this.options.sdpOffer; }
  constructor(options) { this.options = options; this.voice = options.voice; media = this; }
  async connect() {
    if (!loggedIn) throw new Error('No Codex OAuth credential.');
    if (connecting) {
      connecting.resolve();
      await new Promise(resolve => this.options.signal.addEventListener('abort', resolve, { once: true }));
    }
  }
  async close() { this.closed = true; }
  async setMuted(muted) { this.muted = muted; }
  async send(message) { this.sent.push(message); }
  event(type, fields) { this.options.callbacks.onEvent({ type, ...fields }); }
}
const transport = await import(url('live/transport.ts'));
const devices = await import(url('live/devices.ts'));
mock.module(url('live/transport.ts'), () => ({ ...transport, LiveTransport: Media }));
mock.module(url('live/devices.ts'), () => ({ ...devices, listHostAudioDevices: () => ({
  inputs: [{ id: 'usb', name: 'Studio microphone' }], outputs: [{ id: 'out', name: 'Headset' }],
}) }));
const create = await host.load({
  at: async name => {
    if (name === 'tts/vocalizer.ts') return { vocalizer: { suspend() { suspended++; return () => suspended--; } } };
    if (name === 'session/power-assertion-backend.ts') return { startPowerAssertion(options) {
      assert.ok(options.display); awake++; return { stop() { awake--; } };
    } };
    return import(url(name));
  },
  m: { builtinRegistry: await import(url(RUNTIME_FILES.builtinRegistry)) },
});
const entries = [], messages = [], frames = [], tasks = [], requests = [];
let notify, widget, lines;
const session = {
  settings, messages, sessionId: 'test', modelRegistry: { authStorage: {} },
  sessionManager: {
    appendCustomEntry(customType, data) { entries.push({ type: 'custom', customType, data }); },
    getLeafEntry() { return entries.at(-1); },
  },
  subscribe(cb) { notify = cb; return () => { notify = undefined; }; },
  async sendCustomMessage(message, options) {
    requests.push({ message, options });
    const m = { ...message, role: 'custom' };
    messages.push(m);
    notify({ type: 'message_end', message: m });
  },
};
const level = Promise.withResolvers();
const call = create({
  session, emit(f) { frames.push(f); if (f.type === 'live_levels' && f.input > 0) level.resolve(f); }, track: p => tasks.push(p),
  notice: (level, message) => frames.push({ type: 'notice', level, message }),
  ui: {
    setWidget(key, text, opts) { if (key === 'live') { widget = opts?.live; lines = text; } },
    async select(title, items) { return items.find(item => item.label.includes('Studio microphone'))?.label; },
  },
});
const run = async (args = '') => { await call.run({ name: 'live', args }); await Promise.all(tasks.splice(0)); };
const tick = () => new Promise(resolve => setImmediate(resolve));
await run();
assert.ok(widget?.ready, JSON.stringify(frames));
assert.equal(awake, 1);
assert.equal(suspended, 1);
assert.equal(media.options.voice, 'Cove');
assert.match(lines[0], /Cove/);
await run('mute');
assert.equal(media.muted, true);
assert.equal(widget.muted, true);
await run('unmute');
assert.equal(media.muted, false);
assert.equal(widget.muted, false);
const first = media;
await run('mic');
assert.ok(first.closed, JSON.stringify(frames));
assert.equal(media.options.hostAudio.inputDeviceId, 'usb');
assert.ok(widget.ready);
media.options.callbacks.onLevels(0.21, 0.17);
const timeout = setTimeout(() => level.reject(new Error('No microphone level reached the widget')), 1500);
const sample = await level.promise.finally(() => clearTimeout(timeout));
assert.deepEqual([sample.input, sample.output], [0.21, 0.17]);
media.event('input_transcript.added', { item: { text: 'Read the' } });
assert.match(lines[1], /Read the/);
media.event('output_transcript.added', { item: { text: 'Sure' } });
const spoken = frames.findLast(f => f.type === 'live_transcript');
media.event('turn.done', { turn: { role: 'user', transcript: 'Read the code.' } });
assert.equal(frames.findLast(f => f.role === 'user').before, spoken.id);
media.event('turn.done', { turn: { role: 'assistant', transcript: 'Sure.' } });
assert.equal(frames.findLast(f => f.role === 'assistant').id, spoken.id);
media.event('delegation.created', { item: { type: 'delegation', id: 'work', target: 'client', content: [{ type: 'input_text', text: 'Read the code.' }] } });
await tick();
assert.equal(requests.length, 1);
assert.equal(requests[0].message.customType, 'live-delegation');
assert.equal(requests[0].options.triggerTurn, true);
const reply = { role: 'assistant', content: [{ type: 'text', text: 'The code sorts by date.' }], timestamp: 1, stopReason: 'stop' };
notify({ type: 'message_start', message: reply });
notify({ type: 'message_end', message: reply });
notify({ type: 'agent_end', messages: [reply] });
await tick();
assert.ok(media.sent.some(m => m.delegation_item_id === 'work' && JSON.stringify(m).includes('sorts by date')), JSON.stringify(media.sent));
await run();
assert.ok(media.closed);
assert.equal(widget, undefined);
assert.equal(awake, 0);
assert.equal(suspended, 0);
// A pending native permissions dialog must not block Stop; late connect events cannot revive the call.
connecting = Promise.withResolvers();
await call.run({ name: 'live', args: 'start' });
await connecting.promise;
assert.equal(widget.phase, 'connecting');
await call.stopRun('live');
await Promise.all(tasks.splice(0));
assert.equal(widget, undefined);
assert.equal(awake, 0);
assert.equal(suspended, 0);
connecting = undefined;
for (const close of ['beforeSessionChange', 'beforeSwitch', 'dispose']) {
  await run('start');
  assert.ok(widget.ready);
  await call[close]();
  assert.ok(media.closed);
  assert.equal(widget, undefined);
  assert.equal(notify, undefined);
  assert.equal(awake, 0);
  assert.equal(suspended, 0);
}
// A phone's own microphone: its offer reaches the voice service, no computer device opens, and its beats carry the levels.
const phone = async (sdp = 'offer') => {
  await call.liveAudio({ op: 'offer', sdp, label: 'iPhone' });
  await run('phone');
  return call.liveAudio({ op: 'answer' });
};
await assert.rejects(run('phone'), /Live button/, 'without an offer it must not open the computer\'s microphone');
assert.equal(widget, undefined);
let answer = await phone();
assert.deepEqual([answer.active, answer.sdp, answer.muted], [true, 'answer to offer', false]);
assert.equal(answer.call, widget.id);
assert.equal(media.options.hostAudio, undefined);
assert.deepEqual([widget.remote, widget.microphone, widget.ready], ['iPhone', 'iPhone', true]);
await assert.rejects(call.liveAudio({ op: 'offer', sdp: 'second', label: 'iPad' }), /already active/);
assert.deepEqual(await call.liveAudio({ op: 'beat', call: answer.call, input: 0.1, output: 0.4 }), { active: true, muted: false });
assert.equal(widget.phase, 'speaking');
await run('mute');
assert.deepEqual(await call.liveAudio({ op: 'beat', call: answer.call, input: 0, output: 0 }), { active: true, muted: true });
// What the phone says about its playback stays in the session file, bounded per call.
for (let i = 0; i < 60; i++) await call.liveAudio({ op: 'beat', call: answer.call, input: 0, output: 0, playback: `play=ok pauses=${i}` });
const reports = entries.filter(e => e.customType === 'companion_live_playback');
assert.equal(reports.length, 50);
assert.deepEqual(reports[0].data, { call: answer.call, playback: 'play=ok pauses=0' });
assert.deepEqual(await call.liveAudio({ op: 'beat', call: 'older call', input: 0, output: 0 }), { active: false });
// The phone's audio failed: the call ends, and the computer's microphone stays closed.
const failed = media;
await call.liveAudio({ op: 'end', call: answer.call, error: 'The microphone was taken away.' });
assert.ok(failed.closed);
assert.equal(media, failed);
assert.equal(widget, undefined);
assert.match(frames.at(-1).message, /taken away/);
assert.deepEqual(await call.liveAudio({ op: 'beat', call: answer.call, input: 0, output: 0 }), { active: false });
// Another client may move the call to the computer; the phone then lets go.
answer = await phone();
await run('mic');
assert.equal(media.options.hostAudio.inputDeviceId, 'usb');
assert.deepEqual([widget.remote, widget.ready], [undefined, true]);
assert.deepEqual(await call.liveAudio({ op: 'beat', call: answer.call, input: 0, output: 0 }), { active: false });
await run('stop');
// A phone that vanished: its lease ends the call.
const { setTimeout: realTimeout } = globalThis;
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms === 20_000 ? 60 : ms, ...args);
answer = await phone();
globalThis.setTimeout = realTimeout;
const vanished = media;
await new Promise(resolve => realTimeout(resolve, 200));
assert.ok(vanished.closed);
assert.equal(media, vanished);
assert.equal(widget, undefined);
assert.ok(frames.some(f => /iPhone stopped responding/.test(f.message ?? '')));
// Stop while connecting answers the waiting phone.
connecting = Promise.withResolvers();
await call.liveAudio({ op: 'offer', sdp: 'offer', label: 'iPhone' });
await call.run({ name: 'live', args: 'phone' });
const waiting = call.liveAudio({ op: 'answer' });
await connecting.promise;
await call.stopRun('live');
assert.deepEqual(await waiting, { active: false });
await Promise.all(tasks.splice(0));
connecting = undefined;
assert.equal(awake, 0);
assert.equal(suspended, 0);
loggedIn = false;
await run('start');
assert.equal(widget, undefined);
assert.equal(frames.at(-1).kind, 'live-login');
assert.match(frames.at(-1).message, /\/login openai-codex/);
assert.equal(suspended, 0);

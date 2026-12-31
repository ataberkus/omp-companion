// /live's voice call runs through the same controller as OMP's TUI. Its microphone and speakers are the companion
// computer's, or those of the phone that started it (PhoneAudio, `liveAudio`). RpcLiveBridge owns the
// call, throttles the meters and supplies visible assistant text to the controller. The controller alone sends
// delegated requests to this AgentSession and returns the agent's progress and answers to the voice service.
import { sdkFile } from '../omp-compat.mjs';
import { randomUUID } from 'node:crypto';
import { builtinEntry } from './command-hosts.mjs';

export const host = {
 name: 'live',
 async load({ at, m }) {
  const [{ RpcLiveBridge }, { LiveSessionController }, settings, devices, routes, remote, power, tts] = await Promise.all([
   at(sdkFile.rpcLive), at(sdkFile.liveController), at(sdkFile.liveSettings), at(sdkFile.liveDevices), at(sdkFile.liveRoutes),
   at(sdkFile.remoteAudio), at(sdkFile.powerAssertionBackend), at(sdkFile.vocalizer),
  ]);
  const entry = {
   ...builtinEntry(m.builtinRegistry, 'live'), input: { hint: '[start|stop|mute|unmute|mic|speaker]' },
   description: 'Toggle live voice on the companion computer (microphone and speakers)',
   subcommands: [
    { name: 'start', description: 'Start a live voice call' }, { name: 'stop', description: 'End the live voice call' },
    { name: 'mute', description: 'Mute the microphone' }, { name: 'unmute', description: 'Unmute the microphone' },
    { name: 'mic', description: 'Choose the microphone' }, { name: 'speaker', description: 'Choose the speaker' },
   ],
  };
  const sdk = { RpcLiveBridge, LiveSessionController, settings, routes, listDevices: devices.listHostAudioDevices,
   remote: remote.remoteAudioEndpoints, startPowerAssertion: power.startPowerAssertion, vocalizer: tts.vocalizer };
  for (const [name, value] of Object.entries(sdk)) if (value === undefined) throw new Error(`OMP's ${name} for /live was not found`);
  return io => new LiveCommand(io, entry, sdk);
 },
};

/** How long a phone hosting the call's audio may stay silent (its app beats every 2 s or less) before the call ends. */
const PHONE_LEASE_MS = 20_000;

/** Playback reports kept per call: they tell why a call was silent on the phone, and must not fill the session file. */
const PLAYBACK_REPORTS = 50;

/** The controller's remote audio endpoint for one call whose WebRTC peer runs on a phone: `sdp` is that peer's offer,
 *  `answered` resolves with the voice service's answer (undefined when the call ended first). The peer serves a single
 *  connection, so the endpoint is gone once its audio moved to the computer. */
class PhoneAudio {
 #sdp; #label; #lease; #lost; #settle; #handlers;
 open = true;
 answered = new Promise(resolve => { this.#settle = resolve; });
 constructor({ sdp, label }, lost) { this.#sdp = sdp; this.#label = label; this.#lost = lost; }
 get label() { return this.#label; }
 state() { return this.open ? { endpoints: [{ id: 'phone', label: this.#label }], active: 'phone' } : { endpoints: [] }; }
 async offer(call, endpoint, handlers) {
  const sdp = this.#sdp;
  if (!this.open || !sdp) throw new Error(`${this.#label} no longer offers its microphone.`);
  this.#sdp = undefined;
  this.#handlers = handlers;
  return sdp;
 }
 async answer(call, sdp) {
  if (!this.open) return;
  this.#lease = setTimeout(this.#lost, PHONE_LEASE_MS);
  this.#settle(sdp);
 }
 /** The phone learns about a mute from its next beat, and applies its own button at once. */
 async mute() {}
 async close() { this.open = false; clearTimeout(this.#lease); this.#settle(); }
 beat(input, output) {
  this.#lease?.refresh();
  this.#handlers?.onLevels(input, output);
 }
}

class LiveCommand {
 names = ['live'];
 #io; #entry; #sdk; #call; #closing; #offer;
 constructor(io, entry, sdk) { this.#io = io; this.#entry = entry; this.#sdk = sdk; }
 commands() { return [this.#entry]; }

 async run(parsed) {
  let action = parsed.args.trim().toLowerCase() || (this.#call ? 'stop' : 'start');
  let offer = this.#offer;
  this.#offer = undefined;
  // Sent by the phone app's own start (liveAudio 'offer'). Without an offer it must not open the computer's microphone.
  if (action === 'phone') {
   if (!offer) throw new Error('Start a call on the phone with the Live button in its app.');
   action = 'start';
  } else offer = undefined;
  if (!this.#entry.subcommands.some(x => x.name === action)) throw new Error(`Usage: /live ${this.#entry.input.hint}`);
  if (action === 'start') {
   if (this.#closing) await this.#closing;
   if (this.#call) throw new Error('A live session is already active. Use /live stop to end it.');
   const call = this.#call = { id: randomUUID(), phase: 'connecting', muted: false, userTurn: 0, replyTurn: 0 };
   if (offer) call.audio = new PhoneAudio(offer, () => { if (call === this.#call) void this.#stop(`${offer.label} stopped responding.`); });
   // Neither a microphone permission prompt nor a device picker may hold the session's command lock:
   // Stop, another /live, session changes and dialog answers must still get through.
   this.#io.track(this.#connect(call));
   return;
  }
  const call = this.#call;
  if (!call) throw new Error('No live session is active.');
  if (action === 'stop') return this.#stop();
  if (action === 'mute' || action === 'unmute') {
   call.muted = action === 'mute';
   if (call.bridge?.active) call.bridge.setMuted(call.muted);
   this.#render(call);
   return;
  }
  if (!call.controller?.route || !call.connected || call.switching) throw new Error('Wait for the call to connect before changing audio devices.');
  call.picker?.abort();
  call.picker = new AbortController();
  this.#io.track(this.#pick(call, action === 'mic' ? 'input' : 'output', call.picker.signal));
 }

 async #connect(call) {
  const { session } = this.#io, sdk = this.#sdk;
  try {
   call.resume = sdk.vocalizer.suspend();
   this.#render(call);
   // Sessions clone the watched settings. Pick up changes made in Settings since this session opened.
   await session.settings.reloadFromDisk({ includeParents: true });
   if (call !== this.#call) return;
   call.bridge = new sdk.RpcLiveBridge(session, frame => this.#frame(call, frame), options => {
    // RPC's frames omit onRoute and switchRoute. Keep the bridge's real controller, not a second call.
    options.callbacks.onRoute = route => this.#route(call, route);
    if (call.audio) options.remoteAudio = call.audio;
    return call.controller = new sdk.LiveSessionController(options);
   });
   const started = call.bridge.start();
   if (call.muted && call.bridge.active) call.bridge.setMuted(true);
   await started;
   if (call !== this.#call) return;
   call.connected = true;
   const mode = sdk.settings.cfgLiveSleepPrevention.get(session.settings);
   if (mode !== 'off') call.power = sdk.startPowerAssertion({ reason: 'omp live call', idle: true, display: mode === 'display', system: false, user: false });
   this.#render(call);
  } catch (error) {
   if (call === this.#call) await this.#stop(error.message);
  }
 }

 #route(call, route) {
  if (call !== this.#call) return;
  const devices = this.#sdk.listDevices();
  const name = (list, id) => route.kind === 'remote' ? route.label
   : (list.find(d => d.id === id) ?? list.find(d => d.isDefault))?.name ?? 'System default';
  call.microphone = name(devices.inputs, route.inputDevice);
  call.speaker = name(devices.outputs, route.outputDevice);
  // The controller records the actual service-selected voice and model just before onRoute.
  const entry = this.#io.session.sessionManager.getLeafEntry();
  if (entry?.customType === 'live-call' && entry.data?.event === 'route') {
   call.model = entry.data.model;
   call.voice = entry.data.voice;
  }
  this.#render(call);
 }

 async #pick(call, kind, signal) {
  const { routes, listDevices, settings } = this.#sdk, remote = call.audio ?? this.#sdk.remote, scope = this.#io.session.settings;
  try {
   const { items, current } = routes.liveDevicePickerItems(kind, listDevices(), remote.state(), call.controller.route);
   const label = kind === 'input' ? 'microphone' : 'speaker';
   if (!items.length) throw new Error(`No ${label} is available on the companion computer.`);
   // Device names need not be unique. Use the selected row, never the device name, as its identity.
   const options = items.map((item, i) => `${i + 1}. ${item.label}${current.includes(item.id) ? ' (in use)' : ''}`);
   const answer = await this.#io.ui.select(`Choose ${label}`, options.map((label, i) => ({ label, description: items[i].detail })), { signal });
   const item = items[options.indexOf(answer)];
   if (!item || signal.aborted || call !== this.#call) return;
   const host = listDevices(), endpoints = remote.state();
   if (!routes.liveDevicePickerItems(kind, host, endpoints, call.controller.route).items.some(d => d.id === item.id)) throw new Error(`That ${label} is no longer available.`);
   const change = routes.liveRouteChange(kind, item.id, call.controller.route, endpoints, host, settings.liveHostDeviceChoice(scope));
   if (change?.device !== undefined) (kind === 'input' ? settings.cfgLiveInputDevice : settings.cfgLiveOutputDevice).set(scope, change.device);
   if (change?.route) {
    call.switching = true;
    this.#render(call);
    try { await call.controller.switchRoute(change.route); }
    finally { call.switching = false; this.#render(call); }
   }
  } catch (error) {
   // A failed reconnect already ends the call and reports the error via live_end.
   if (!signal.aborted && call === this.#call) this.#io.notice('error', error.message);
  }
 }

 #frame(call, frame) {
  if (call !== this.#call) {
   if (call.stopping && frame.type === 'live_end' && frame.error) this.#io.notice('error', `Live voice cleanup failed: ${frame.error}`);
   return;
  }
  if (frame.type === 'live_end') { void this.#stop(frame.error); return; }
  if (frame.type === 'live_levels') { this.#io.emit(frame); return; }
  if (frame.type === 'live_phase') { call.phase = frame.phase; this.#render(call); return; }
  if (frame.type !== 'live_transcript') return;
  const { role, turn, text, final } = frame;
  if (role === 'user') {
   if (turn <= call.userTurn) return;
   call.heard = final ? undefined : text;
   this.#render(call);
   if (!final) return;
   call.userTurn = turn;
   // A user's transcription can settle after the spoken reply to it has started streaming.
   this.#io.emit({ ...frame, id: randomUUID(), before: call.reply });
  } else {
   if (turn < call.replyTurn || (turn === call.replyTurn && !call.reply)) return;
   if (turn > call.replyTurn) { call.replyTurn = turn; call.reply = randomUUID(); }
   this.#io.emit({ ...frame, id: call.reply });
   if (final) call.reply = undefined;
  }
 }

 #render(call) {
  if (call !== this.#call) return;
  const { id, muted, microphone, speaker } = call, remote = call.audio?.open ? call.audio.label : undefined;
  const phase = call.switching ? 'reconnecting' : call.phase;
  const lines = [`Live voice · ${phase} · ${call.model ? `${call.model} · ${call.voice || 'default'} voice` : remote ?? 'companion computer'}`];
  if (call.heard) lines.push(`You: ${call.heard.slice(-490)}`);
  this.#io.ui.setWidget('live', lines, { live: { id, phase, muted, microphone, speaker, remote, ready: !!call.connected && !call.switching } });
 }

 #stop(error) {
  const call = this.#call;
  if (!call) return this.#closing;
  this.#call = undefined;
  call.stopping = true;
  call.picker?.abort();
  call.power?.stop();
  void call.audio?.close();
  call.resume?.();
  this.#io.ui.setWidget('live', undefined);
  if (error) {
   const login = /No Codex OAuth credential|needs an OpenAI Codex login/i.test(error);
   this.#io.emit({ type: 'notice', level: 'error', message: `Live voice ${call.connected ? 'ended' : 'could not start'}: ${error}${login ? ' Use /login openai-codex to sign in.' : ''}`, ...(login ? { kind: 'live-login' } : {}) });
  } else this.#io.notice('info', 'Live voice call ended.');
  this.#closing = Promise.resolve(call.bridge?.stop()).catch(e => this.#io.notice('error', `Live voice cleanup failed: ${e.message}`))
   .finally(() => { this.#closing = undefined; });
  return this.#closing;
 }
 /** The phone app's side of a call whose audio it hosts. 'offer' keeps its peer's SDP for the `/live phone` that follows,
  *  'answer' waits for the voice service's SDP, 'beat' reports levels and learns whether the call still uses the phone
  *  (its `playback`, sent when it changed, goes to the session file as `companion_live_playback`),
  *  'end' ends the call when the phone's audio failed: it never falls back to the computer's microphone. */
 async liveAudio({ op, call: id, sdp, label, input, output, error, playback }) {
  if (op === 'offer') {
   if (this.#call) throw new Error('A live session is already active. End it first.');
   this.#offer = { sdp, label };
   return;
  }
  const call = this.#call;
  if (op === 'answer') {
   this.#offer = undefined;
   const answer = await call?.audio?.answered;
   return answer && call === this.#call ? { active: true, call: call.id, sdp: answer, muted: call.muted } : { active: false };
  }
  if (!call?.audio?.open || call.id !== id) return { active: false };
  if (op === 'end') { await this.#stop(error); return { active: false }; }
  call.audio.beat(input, output);
  if (playback && (call.playbackReports = (call.playbackReports ?? 0) + 1) <= PLAYBACK_REPORTS)
   this.#io.session.sessionManager.appendCustomEntry('companion_live_playback', { call: id, playback });
  return { active: true, muted: call.muted };
 }
 stopRun(key) { if (key === undefined || key === 'live') return this.#stop(); }
 abort() { void this.#stop(); }
 beforeSessionChange() { return this.#stop(); }
 beforeSwitch() { return this.#stop(); }
 dispose() { return this.#stop(); }
}

// A real session host process with scripted agents: `node session-host-fixture.mjs`, configured as session-host-main.mjs is.
// The prompt text says what the agent does; steer() lets it go on.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { createSessionHost } from '../companion/session-host-main.mjs';
import { endpointFor, hostDir, PROTOCOL } from '../companion/session-host/host-protocol.mjs';

const { id, token, build, dataDir } = JSON.parse(process.env.OMP_SESSION_HOST);
let nr = 0;
class Agent {
 alive = true; stopping = false; startedAt = Date.now(); #busy = false;
 constructor({ s, onEvent, onExit }) { this.s = s; this.emit = onEvent; this.onExit = onExit; this.ompSessionId = `agent-${++nr}`; this.ready = Promise.resolve(); this.closed = new Promise(r => { this.done = r; }); }
 say(text) { this.emit({ type: 'message_start', message: { role: 'assistant' } }); this.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text, partial: { big: true } } }); }
 finish(text) { this.emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }] } }); this.#busy = false; this.emit({ type: 'agent_end' }); this.emit({ type: 'prompt_result', status: 'completed', sessionSettled: true }); }
 async prompt({ message }) {
  this.#busy = true;
  this.emit({ type: 'agent_start' });
  if (message === 'ask') this.emit({ type: 'extension_ui_request', id: 'q1', method: 'select', title: 'Which one?', options: ['A', 'B'] });
  else if (message === 'approve later') setTimeout(() => this.emit({ type: 'extension_ui_request', id: 'q2', method: 'confirm', title: 'Allow foreground computer control?', message: 'click' }), 900);
  else if (message === 'finish alone') { this.say('half '); setTimeout(() => this.finish('half and whole'), 900); }
  else if (message === 'crash') setTimeout(() => { this.alive = false; this.onExit(new Error('It broke.'), false); }, 700);
  else this.say(`working on ${message}`);
 }
 async steer() { this.s.claudeHandoff = 'written by the agent'; this.finish(`done in ${this.ompSessionId}, auto-approve ${!!this.s.autoApprove}`); }
 answer(q, reply) { if (q === 'gone') throw new Error('No such dialog.'); this.finish(`answered ${reply.value ?? reply.confirmed}`); }
 async compact() { await new Promise(r => setTimeout(r, 900)); return { tokensBefore: 10 }; }
 async state() { return { isSettled: !this.#busy, isStreaming: this.#busy }; }
 async commands() { return []; } async entries() { return { entries: [] }; } async subagents() { return []; } async setSessionName() {} async restore() {}
 async abort() { this.#busy = false; this.emit({ type: 'prompt_result', status: 'aborted' }); }
 kill() { if (this.alive) { this.alive = false; this.onExit(new Error('Stopped.'), true); this.done(); } return this.closed; }
}
const engine = { loaded: true, start: o => new Agent(o), sdkVersion: () => '1.0.0', heldPids: async () => [], stopLsp: async () => {}, warm() {} };
const record = path.join(hostDir(dataDir), `${id}.json`), endpoint = endpointFor(dataDir, id);
const host = createSessionHost({ token, build, endpoint, engines: () => engine, onClose: () => { rmSync(record, { force: true }); process.exit(0); } });
mkdirSync(hostDir(dataDir), { recursive: true });
await host.listen();
writeFileSync(record, JSON.stringify({ id, token, build, protocol: PROTOCOL, endpoint, pid: process.pid }));

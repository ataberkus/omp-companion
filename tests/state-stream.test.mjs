import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateStream } from '../local-dist/core/state-stream.js';
import { protocolExamples } from '../companion/core/protocol.mjs';
import { boot, flush } from './frontend-network-harness.mjs';

test('the web reducer understands the shared protocol example', async () => {
  const app = boot({ hash: '#/s/s', respond: url => url.startsWith('/api/state') ? { body: protocolExamples.state } : undefined });
  await flush();
  assert.ok(app.thread().includes(protocolExamples.state.tx.messages[0].text));
});

test('the stream resumes from held revisions and discards queued pushes across view switches', async () => {
  const sockets = [], accepted = [], lost = [];
  const cursor = { session: 's', since: 'tx.1', store: 'store.2', od: 1, limit: 80 };
  class Socket {
    constructor(url, subprotocol) {
      assert.equal(url, 'wss://example.test/api/stream');
      assert.equal(subprotocol, 'omp.v2.ticket');
      sockets.push(this);
    }
    sent = [];
    send(text) { this.sent.push(JSON.parse(text)); }
    push(request) { this.onmessage({ data: JSON.stringify({ ...protocolExamples.state, request }) }); }
    close() { this.closed = true; }
  }
  const connect = () => stateStream({
    origin: 'https://example.test', Socket, ticket: 'ticket', read: () => cursor,
    accept(st, view) {
      accepted.push(view);
      cursor.since = st.tx.epoch + '.' + st.tx.rev;
      cursor.store = st.sx.epoch + '.' + st.sx.rev;
    },
    disconnected: () => lost.push(true),
  });
  const stream = connect(), [ws] = sockets;
  ws.onopen();
  assert.deepEqual(ws.sent[0], { ...cursor, request: 1 });
  ws.push(1);
  assert.ok(stream.active);
  assert.equal(stream.refresh(true), true);
  assert.equal(ws.sent.length, 1, 'idle ticks leave the stream alone');
  const first = stream.refresh();
  cursor.session = 'other';
  const second = stream.refresh();
  ws.push(2);
  ws.push();
  assert.deepEqual(accepted, ['s']);
  ws.push(3);
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(accepted, ['s', 'other']);
  const pending = stream.refresh();
  ws.onclose();
  assert.equal(await pending, false);
  assert.deepEqual(lost, [true]);
  assert.equal(stream.active, false);
  const next = connect();
  sockets[1].onopen();
  assert.equal(sockets[1].sent[0].since, 'tx.2');
  assert.equal(sockets[1].sent[0].store, 'store.3');
  sockets[1].onmessage({ data: 'invalid' });
  assert.equal(next.active, false);
  assert.equal(sockets[1].closed, true);
  assert.deepEqual(lost, [true, true]);
});

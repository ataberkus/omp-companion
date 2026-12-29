import test from 'node:test';
import assert from 'node:assert/strict';
import { createRevisions } from '../local-dist/core/revisions.js';
import { extendWindow, liveMessages, latestWindow } from '../local-dist/thread/transcript-pages.js';

const range = (start, end) => Array.from({ length: end - start }, (_, n) => ({ id: 'm' + (start + n) }));
function client(stuck = true) {
  const S = { txPrev: new Map() }, s = { id: 's' };
  const { mergeTx, quiet } = createRevisions({ S, isStuck: () => stuck, pageLoads: new Set() });
  function apply(frame) {
    const tx = { session: 's', epoch: 'e', rev: 1, hasMore: true, ...frame };
    const st = { sx: {}, tx, sessions: [s] };
    assert.ok(mergeTx(st, 's', true, S.tx));
    return quiet(st);
  }
  function append(i) {
    apply({ rev: i, changed: range(i, i + 1), orderEdit: { at: 79, drop: 1, del: 0, n: 80, add: ['m' + i] } });
  }
  return { S, s, apply, append };
}

test('a completed backfill reopens an exhausted earlier page even when the live window is unchanged', () => {
  const { S, s, apply } = client(false);
  apply({ messages: range(620, 700), historyIncomplete: true });
  for (let end = 620; end > 100; end -= 80) {
    const start = Math.max(end - 80, 100);
    extendWindow(S.tx, { messages: range(start, end), hasMore: start > 100, historyIncomplete: true }, true);
  }
  assert.equal(S.tx.hasMore, false);
  const saved = S.tx.reading;
  const quiet = apply({ changed: [], historyIncomplete: false });
  assert.equal(S.tx.hasMore, true);
  assert.equal(quiet, false, 'refresh the button on a metadata-only frame');
  assert.equal(S.tx.historyIncomplete, false);
  assert.equal(S.tx.reading, saved);
  assert.equal(S.tx.reading[0].id, 'm100');
  extendWindow(S.tx, { messages: range(20, 100), hasMore: true }, true);
  extendWindow(S.tx, { messages: range(0, 20), hasMore: false }, true);
  assert.equal(S.tx.hasMore, false);
  assert.deepEqual(S.tx.reading, range(0, 320));
  const seen = new Set(S.tx.reading.map(m => m.id));
  for (let start = 320; start < 700; start += 80) {
    extendWindow(S.tx, { messages: range(start, Math.min(700, start + 80)), hasNewer: start + 80 < 700 }, false);
    apply({ changed: [] });
    for (const m of S.tx.reading ?? s.messages) seen.add(m.id);
  }
  assert.deepEqual([...seen], range(0, 700).map(m => m.id));
  assert.deepEqual(liveMessages(S.tx), range(380, 700));
  assert.equal(S.tx.reading, null);
  assert.equal(S.tx.hasMore, true);
});

test('returning to the end bounds the loaded pages as the delta order keeps sliding', () => {
  const { S, s, apply, append } = client();
  apply({ messages: range(80, 160) });
  S.tx.older = range(0, 80);
  S.tx.hasMore = false;
  for (let i = 160; i < 1300; i++) append(i);
  assert.deepEqual(S.tx.messages, range(1220, 1300));
  assert.equal(s.messages.at(-1).id, 'm1299');
  assert.ok(s.messages.length <= 320, 'at most four pages in the chat');
  assert.equal(S.tx.hasMore, true, 'evicted pages remain reachable');
});

test('an active reader keeps their window when the live delta stream rolls past it', () => {
  const { S, apply, append } = client(false);
  apply({ messages: range(80, 160) });
  S.tx.older = range(0, 80);
  S.tx.hasMore = false;
  for (let i = 160; i < 1300; i++) append(i);
  assert.deepEqual(S.tx.messages, range(1220, 1300));
  assert.ok(S.tx.reading?.length <= 320);
  assert.deepEqual(S.tx.reading.slice(0, 160), range(0, 160));
  assert.equal(S.tx.hasMore, false);
  latestWindow(S.tx);
  assert.equal(S.tx.reading, null);
  assert.equal(S.tx.hasMore, true);
  assert.deepEqual(liveMessages(S.tx), range(1220, 1300));
});

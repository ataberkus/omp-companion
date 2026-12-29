import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { openStore } from '../companion/storage/store.mjs';
import { createRunner } from '../companion/sessions/runner.mjs';
import { importMessages } from '../companion/sessions/transcript.mjs';
import { rolloutTranscript } from '../companion/codex/codex-history.mjs';
import { createMessageSearch } from '../companion/sessions/message-search.mjs';

const line = entry => JSON.stringify(entry) + '\n';
const msg = (id, parentId, text = id) => ({ type: 'message', id, parentId, message: { role: 'user', content: text } });
const saved = id => ({ id, role: 'user', entryId: id, text: id });
async function fixture(t) {
 const dataDir = await mkdtemp(join(tmpdir(), 'history-coverage-'));
 t.after(() => rm(dataDir, { recursive: true, force: true }));
 const file = join(dataDir, 'engine.jsonl');
 return { file, dataDir };
}
const header = line({ type: 'session', id: 'original', version: 3 });
const session = (file, messages) => ({
 id: 's', status: 'paused', engine: 'omp', messages, sessionFile: file, fileSeen: { size: 0, mtime: 0 },
});

test('terminal sync beyond the old 12 MiB tail survives restart and a partial append', async t => {
 const ctx = await fixture(t), { file } = ctx;
 const entries = Array.from({ length: 172 }, (_, i) => msg('m' + i, i ? 'm' + (i - 1) : null));
 // A large, non-displayed field keeps the actual transcript small.
 const padding = 'x'.repeat(92000);
 await writeFile(file, header + entries.map(e => line({ ...e, padding })).join(''));
 const st = await openStore(ctx);
 const s = session(file, entries.slice(0, -1).map(e => saved(e.id)));
 st.store.sessions.push(s);
 const runner = createRunner({ ...ctx, ...st, runners: new Map() });
 try {
  await st.persist(s);
  await runner.syncFromFile(s);
  assert.deepEqual(s.messages.map(m => m.id), entries.map(e => e.id));
  await appendFile(file, '{"type":"message","id":"extra"');
  await runner.syncFromFile(s);
  assert.equal(s.historyIncomplete, true);
  assert.equal(s.messages.length, 172);
  await st.saveNow();
 } finally { st.closeStore(); }
 const again = await openStore(ctx);
 try {
  const reloaded = again.store.sessions[0];
  assert.deepEqual(reloaded.messages.map(m => m.id), entries.map(e => e.id));
  assert.equal(reloaded.historyIncomplete, true);
  await appendFile(file, ',"parentId":"m171","message":{"role":"user","content":"ok"}}\n');
  await createRunner({ ...ctx, ...again, runners: new Map() }).syncFromFile(reloaded);
  assert.equal(reloaded.messages.at(-1).id, 'extra');
  assert.ok(!reloaded.historyIncomplete);
 } finally { again.closeStore(); }
});

test('a disconnected or cyclic terminal chain preserves the saved conversation', async t => {
 const ctx = await fixture(t), { file } = ctx;
 const s = session(file, [saved('earlier')]);
 const runner = createRunner({ ...ctx, runners: new Map(), scheduleSave() {} });
 for (const parent of ['missing', 'new']) {
  await writeFile(file, header + line(msg('new', parent)));
  await runner.syncFromFile(s);
  assert.deepEqual(s.messages, [saved('earlier')]);
  assert.equal(s.historyIncomplete, true);
 }
});

test('migration and full OMP imports respect the active leaf, a fork and the last reset', async t => {
 const ctx = await fixture(t), { file, dataDir } = ctx;
 const ids = Array.from({ length: 600 }, (_, i) => 'm' + i);
 const entries = [
  msg('before-reset', null), { id: 'clear', type: 'reset_boundary', parentId: 'before-reset' },
  msg('prompt', 'clear'), msg('discarded', 'prompt'), msg('chosen', 'prompt'),
  ...ids.map((id, i) => msg(id, i ? ids[i - 1] : 'chosen')),
  msg('wrong-leaf', 'prompt'),
  { type: 'model_usage', id: 'usage', parentId: 'wrong-leaf', activeLeafId: ids.at(-1) },
 ];
 await writeFile(file, header + entries.map(line).join(''));
 await writeFile(join(dataDir, 'workspace.json'), JSON.stringify({ projects: [], sessions: [session(file)] }));
 await mkdir(join(dataDir, 'transcripts'));
 await writeFile(join(dataDir, 'transcripts/s.json'), JSON.stringify(ids.map(saved)));
 const st = await openStore(ctx);
 try {
  await st.migrate();
  const s = st.store.sessions[0], expected = ['clear', 'prompt', 'chosen', ...ids];
  assert.deepEqual(s.messages.map(m => m.id), expected);
  assert.ok(!s.historyIncomplete);
  assert.deepEqual((await importMessages(file, Infinity)).map(m => m.id), expected);
 } finally { st.closeStore(); }
});

test('Codex indexes a full rollout, seeks to early matches and tool outputs, and purges on deletion', async t => {
 const ctx = await fixture(t), { file } = ctx;
 const entry = payload => line({ type: 'response_item', payload });
 const message = text => entry({ type: 'message', role: 'user', content: [{ text }] });
 const pad = line({ type: 'event_msg', payload: { type: 'other', data: 'x'.repeat(1024 * 1024) } });
 await writeFile(file, message('early 🍒 needle') + entry({ type: 'function_call', call_id: 'c', name: 'exec_command', arguments: '{"cmd":"ls"}' }));
 for (let i = 0; i < 65; i++) await appendFile(file, pad);
 await appendFile(file, entry({ type: 'function_call_output', call_id: 'c', output: 'exit code 1' }) + message('late'));
 const st = await openStore(ctx);
 let keep = true;
 const row = { file, engine: 'codex', id: 'thread' };
 const search = createMessageSearch({ ...st, listCodexSessions: () => [row], keepHistoryRow: () => () => keep });
 try {
  const full = await rolloutTranscript(file, Infinity);
  assert.equal(full.messages[0].text, 'early 🍒 needle');
  assert.equal(full.messages.length, 3);
  let reply;
  for (let i = 0; i < 500; i++) {
   reply = await search.search('needle', 10, 0);
   if (!reply.progress.running) break;
   await wait(20);
  }
  assert.equal(reply.progress.running, false);
  assert.equal(reply.results.length, 1);
  const page = await search.history(file, { around: reply.results[0].messageId }, 2);
  assert.equal(page.messages[0].text, 'early 🍒 needle');
  assert.equal(page.messages[1].tool.status, 'error');
  assert.equal(page.hasNewer, true);
  assert.equal(page.historyIncomplete, false);
  const next = await search.history(file, { after: page.messages[1].id }, 1);
  assert.equal(next.messages[0].text, 'late');
  assert.equal(next.hasMore, true);
  assert.equal(next.hasNewer, false);
  const prev = await search.history(file, { before: next.messages[0].id }, 2);
  assert.deepEqual(prev.messages.map(m => m.text), page.messages.map(m => m.text));
  keep = false;
  search.purgeDeleted();
  assert.equal((await search.search('needle', 10, 0)).results.length, 0);
  assert.equal(st.db.prepare('SELECT COUNT(*) n FROM search_rollout').get().n, 0);
 } finally { search.close(); st.closeStore(); }
});

test('Codex reports an incomplete write, retries it and rejects stale page offsets', async t => {
 const ctx = await fixture(t), { file } = ctx;
 const item = text => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text }] } });
 const start = item('complete') + '\r\n', end = item('more');
 await writeFile(file, start + end.slice(0, -1));
 const st = await openStore(ctx);
 const row = { file, engine: 'codex', id: 'thread' };
 const search = createMessageSearch({ ...st, listCodexSessions: () => [row], keepHistoryRow: () => () => true });
 async function indexed(text) {
  for (let i = 0; i < 500; i++) {
   const reply = await search.search(text, 10, 0);
   if (!reply.progress.running) return reply;
   await wait(10);
  }
  assert.fail('Indexing did not finish.');
 }
 try {
  const partial = await indexed('complete');
  assert.equal(partial.progress.damaged, 1);
  const cursor = { around: partial.results[0].messageId };
  assert.equal((await search.history(file, cursor, 2)).historyIncomplete, true);
  await appendFile(file, '}');
  search.historyRows([{ ...row, size: start.length + end.length }]);
  const complete = await indexed('more');
  assert.equal(complete.progress.damaged, 0);
  assert.equal(complete.results.length, 1);
  const page = await search.history(file, cursor, 2);
  assert.equal(page.historyIncomplete, false);
  assert.deepEqual(page.messages.map(m => m.text), ['complete', 'more']);
  await writeFile(file, start.replace('complete', 'modified') + end);
  await assert.rejects(search.history(file, cursor, 2), /Message changed/);
 } finally { search.close(); st.closeStore(); }
});

test('a changed Codex rollout is indexed again if the sidebar refreshed during a batch', async t => {
 const ctx = await fixture(t), { file } = ctx;
 const message = text => line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text }] } });
 const data = message('batch').repeat(250);
 await writeFile(file, data);
 const st = await openStore(ctx);
 const row = { file, engine: 'codex', id: 'thread', size: data.length };
 const search = createMessageSearch({ ...st, listCodexSessions: () => [row], keepHistoryRow: () => () => true });
 try {
  const queued = () => new Promise(resolve => setImmediate(resolve));
  const until = Date.now() + 10000;
  let refreshed = false;
  while (Date.now() < until) {
   const reply = await search.search('batch', 2, 0);
   if (reply.results.length) {
    assert.equal(reply.progress.running, true);
    // The first snapshot was already open. This refresh must cancel that
    // snapshot and keep the same file on the queue for another pass.
    const extra = message('newest');
    appendFileSync(file, extra);
    search.historyRows([{ ...row, size: data.length + extra.length }]);
    refreshed = true;
    break;
   }
   await queued();
  }
  assert.ok(refreshed);
  while (Date.now() < until) {
   const reply = await search.search('newest', 1, 0);
   if (!reply.progress.running) {
    assert.equal(reply.results.length, 1);
    assert.equal(reply.results[0].index, 250);
    return;
   }
   await queued();
  }
  assert.fail('Indexing did not finish.');
 } finally { search.close(); st.closeStore(); }
});

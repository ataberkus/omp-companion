// When a terminal OMP holds a session file open and the companion launches a second OMP on it (or races startup),
// OMP forks into a new file with header `continuationOf`. The companion must:
//  - follow `continuationOf` in both directions to the copy with the newest conversation turn (ignoring session_exit /
//    model_usage noise and never following deliberate forks that only set `parentSession`);
//  - wait for ompLive's first scan and refuse to launch a second OMP when a terminal holds the session (or its newest
//    continuation copy), even while the session is queued;
//  - sync a panel session stuck on an older continuation copy when a terminal writes to the newer copy in the same folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSessionContinuation, lastTurnAt, readSessionHead } from '../companion/sessions/transcript.mjs';
import { createRunner } from '../companion/sessions/runner.mjs';
import { createOmpLive } from '../companion/omp/omp-live.mjs';

const line = obj => `${JSON.stringify(obj)}\n`;
const makeFile = async (dir, name, { id, cwd, createdAt, title = '', parentSession, continuationOf, entries = [] }) => {
  const file = join(dir, name);
  const head = [
    title ? { type: 'title', v: 1, title, source: 'auto', updatedAt: createdAt } : null,
    { type: 'session', version: 3, id, timestamp: createdAt, cwd, ...(parentSession ? { parentSession } : {}), ...(continuationOf ? { continuationOf } : {}) },
    ...entries,
  ].filter(Boolean);
  await writeFile(file, head.map(line).join(''));
  return file;
};
const msg = (id, parentId, role, text, timestamp) => ({
  type: 'message', id, ...(parentId ? { parentId } : {}), timestamp,
  message: { role, content: [{ type: 'text', text }] },
});

test('resolveSessionContinuation follows continuationOf to the copy with the newest conversation turn', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'omp-cont-')));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // Parent continued later in a terminal (the exact Themida scenario).
  const parent = await makeFile(dir, '2026-12-23T15-10-00-000Z_parent-id.jsonl', {
    id: 'parent-id', cwd: dir, createdAt: '2026-12-23T15:10:00.000Z', title: 'Updated in terminal',
    entries: [
      msg('u1', null, 'user', 'start', '2026-12-23T15:10:01.000Z'),
      msg('a1', 'u1', 'assistant', 'old reply', '2026-12-23T15:10:02.000Z'),
      msg('u2', 'a1', 'user', 'terminal prompt', '2026-12-29T00:09:44.000Z'),
      msg('a2', 'u2', 'assistant', 'terminal reply', '2026-12-29T00:09:59.000Z'),
    ],
  });
  // Fork created by OMP open-elsewhere: has a later session_exit, but an older conversation turn.
  const child = await makeFile(dir, '2026-12-26T11-08-00-000Z_child-id.jsonl', {
    id: 'child-id', cwd: dir, createdAt: '2026-12-26T11:08:00.000Z', title: 'Stale fork',
    parentSession: 'parent-id', continuationOf: 'parent-id',
    entries: [
      msg('u1', null, 'user', 'start', '2026-12-23T15:10:01.000Z'),
      msg('a1', 'u1', 'assistant', 'fork reply', '2026-12-27T01:26:00.000Z'),
      { type: 'custom', customType: 'session_exit', id: 'exit1', parentId: 'a1', timestamp: '2026-12-30T00:00:00.000Z', data: { reason: 'dispose' } },
      { type: 'model_usage', id: 'mu1', parentId: 'exit1', timestamp: '2026-12-30T01:00:00.000Z' },
    ],
  });

  // Deliberate fork sets parentSession WITHOUT continuationOf: must never be followed.
  const fork = await makeFile(dir, '2026-12-29T12-00-00-000Z_fork-id.jsonl', {
    id: 'fork-id', cwd: dir, createdAt: '2026-12-29T12:00:00.000Z', title: 'Deliberate fork',
    parentSession: 'parent-id',
    entries: [
      msg('fu1', null, 'user', 'branch', '2026-12-30T12:00:00.000Z'),
    ],
  });

  const head = await readSessionHead(child);
  assert.equal(head.continuationOf, 'parent-id');
  assert.equal(await lastTurnAt(child), Date.parse('2026-12-27T01:26:00.000Z'), 'session_exit/model_usage do not move lastTurnAt');

  const fromChild = await resolveSessionContinuation(child);
  assert.deepEqual(fromChild, { file: parent, from: child, relation: 'earlier' });
  assert.equal(await resolveSessionContinuation(parent), null, 'parent already has the newest turn; deliberate fork is ignored');
  assert.equal(await resolveSessionContinuation(fork), null, 'deliberate fork has no continuationOf');

  // If a newer sibling continuation gets a later turn, both parent and child follow it.
  const sibling = await makeFile(dir, '2026-12-29T15-00-00-000Z_sibling-id.jsonl', {
    id: 'sibling-id', cwd: dir, createdAt: '2026-12-29T15:00:00.000Z', title: 'Newest continuation',
    parentSession: 'parent-id', continuationOf: 'parent-id',
    entries: [
      msg('su1', null, 'user', 'continue', '2026-12-29T15:00:01.000Z'),
      msg('sa1', 'su1', 'assistant', 'latest', '2026-12-29T15:00:05.000Z'),
    ],
  });
  assert.deepEqual(await resolveSessionContinuation(parent), { file: sibling, from: parent, relation: 'continuation' });
  assert.deepEqual(await resolveSessionContinuation(child), { file: sibling, from: child, relation: 'other' });
});

test('syncFromFile re-attaches a stale continuation session and start() refuses to fork a terminal-held session', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'omp-sync-runner-')));
  const projDir = join(root, '--proj--');
  await mkdir(projDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const parent = await makeFile(projDir, '2026-12-23T15-10-00-000Z_orig.jsonl', {
    id: 'orig', cwd: root, createdAt: '2026-12-23T15:10:00.000Z', title: 'Terminal title',
    entries: [
      msg('u1', null, 'user', 'hello', '2026-12-23T15:10:01.000Z'),
      msg('a1', 'u1', 'assistant', 'terminal latest', '2026-12-29T00:09:59.000Z'),
    ],
  });
  const stale = await makeFile(projDir, '2026-12-26T11-08-00-000Z_stale.jsonl', {
    id: 'stale', cwd: root, createdAt: '2026-12-26T11:08:00.000Z', title: 'Old fork title',
    parentSession: 'orig', continuationOf: 'orig',
    entries: [
      msg('u1', null, 'user', 'hello', '2026-12-23T15:10:01.000Z'),
      msg('a1', 'u1', 'assistant', 'old fork reply', '2026-12-27T01:26:00.000Z'),
    ],
  });

  let ompStarts = 0, waited = false, held = new Set([parent]), marked = 0;
  const ctx = {
    dataDir: root,
    omp: { start() { ompStarts++; throw new Error('must not start OMP while terminal holds the session'); } },
    runners: new Map(), launches: new Map(), locks: new Map(), commands: new Map(), subagentThoughts: new Map(),
    append(s, role, text) { s.messages.push({ id: `sys-${s.messages.length}`, role, text, at: new Date().toISOString() }); },
    place() {}, notice() {}, activity() {}, persist: async () => {}, scheduleSave() {}, stashImages: x => x,
    attention() {}, slashList: x => x, rateLimitHint() {}, connectionHint() {}, scheduleResume() {}, cancelResume() {},
    dropSteers() {}, finishTurn: async () => {}, showSchedule() {}, armSchedule() {},
    ompLive: {
      waitReady: async () => { waited = true; },
      terminalHolds: file => held.has(file),
      markPanel: () => { marked++; },
    },
  };
  const runner = createRunner(ctx);

  const s = {
    id: 'panel-1', cwd: root, native: true, status: 'error', title: 'Old fork title',
    sessionFile: stale, messages: [], updatedAt: '2026-12-27T01:26:00.000Z',
  };

  // start() must wait for ompLive, sync from the newer parent copy, and reject with 409 instead of spawning OMP.
  await assert.rejects(() => runner.start(s), err => err.status === 409 && /terminal/i.test(err.message));
  assert.equal(waited, true);
  assert.equal(ompStarts, 0);
  assert.equal(s.sessionFile, parent, 'panel session re-attached to the newer terminal file');
  assert.equal(s.title, 'Terminal title');
  assert.ok(s.messages.some(m => m.role === 'assistant' && m.text === 'terminal latest'));
  assert.ok(s.messages.some(m => m.role === 'system' && m.text.includes('2026-12-23T15-10-00-000Z_orig.jsonl')));
  assert.equal(marked, 1);

  // Even when status is 'queued' (resumeAfterRestart) and still on a stale copy, start() must refuse to fork.
  const queued = {
    id: 'panel-2', cwd: root, native: true, status: 'queued', title: 'Queued fork',
    sessionFile: stale, messages: [], updatedAt: '2026-12-27T01:26:00.000Z',
  };
  await assert.rejects(() => runner.start(queued), err => err.status === 409 && /terminal/i.test(err.message));
  assert.equal(ompStarts, 0);
});

test('ompLive waits for first scan and syncs stale continuation siblings on terminal writes', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'omp-live-cont-')));
  const projDir = join(root, '--proj--');
  await mkdir(projDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const parent = await makeFile(projDir, '2026-12-23T15-10-00-000Z_orig.jsonl', {
    id: 'orig', cwd: root, createdAt: '2026-12-23T15:10:00.000Z', title: 'Orig',
    entries: [msg('u1', null, 'user', 'hi', '2026-12-29T00:00:01.000Z')],
  });
  const stale = await makeFile(projDir, '2026-12-26T11-08-00-000Z_stale.jsonl', {
    id: 'stale', cwd: root, createdAt: '2026-12-26T11:08:00.000Z', title: 'Stale',
    continuationOf: 'orig',
    entries: [msg('u1', null, 'user', 'hi', '2026-12-26T11:08:01.000Z')],
  });

  let releaseScan;
  let calls = 0;
  const synced = [];
  const store = { sessions: [{ id: 's1', sessionFile: stale, messages: [] }] };
  const { ompLive } = createOmpLive({
    ompSessionsDir: root,
    store,
    runners: new Map(),
    lock: (_id, fn) => fn(),
    syncFromFile: async (s, opts) => { synced.push({ id: s.id, opts }); },
    options: {
      ompProcessList: async () => {
        if (++calls === 1) await new Promise(r => { releaseScan = r; });
        const exe = process.platform === 'win32' ? 'omp.exe' : 'omp';
        return [{ pid: process.ppid, ppid: 0, name: exe, start: '134430154225276410', argv: [exe, '--resume', parent], cmd: process.platform === 'win32' ? `${exe} --resume "${parent}"` : `${exe} --resume ${parent}` }];
      },
    },
  });
  t.after(() => ompLive.stop());

  ompLive.start();
  let readyDone = false;
  const wait = ompLive.waitReady().then(() => { readyDone = true; });
  await new Promise(r => setTimeout(r, 40));
  assert.equal(readyDone, false, 'waitReady blocks until first scan finishes');
  releaseScan();
  await wait;
  assert.equal(readyDone, true);

  // When the terminal writes a new entry to parent, syncPanel triggers syncFromFile with forceContinuation on stale.
  await writeFile(parent, line({ type: 'session', version: 3, id: 'orig', timestamp: '2026-12-23T15:10:00.000Z', cwd: root }) +
    line(msg('u1', null, 'user', 'hi', '2026-12-29T00:00:01.000Z')) +
    line(msg('a1', 'u1', 'assistant', 'done', '2026-12-29T00:00:05.000Z')));
  await ompLive.tick();
  await new Promise(r => setTimeout(r, 20));
  assert.ok(synced.some(x => x.id === 's1' && x.opts?.forceContinuation === true), 'syncPanel triggers continuation sync');
});

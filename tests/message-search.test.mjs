import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../companion/storage/database.mjs';
import { createMessageSearch } from '../companion/sessions/message-search.mjs';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';

const wait = () => new Promise(resolve => setTimeout(resolve, 15));
async function indexed(run) {
 for (let i = 0; i < 300; i++) {
  const reply = await run();
  if (!reply.progress.running) return reply;
  await wait();
 }
 assert.fail('Search did not finish indexing');
}
const at = new Date().toISOString();
const messages = Array.from({ length: 450 }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', text: 'Line ' + i, at }));
messages[25].text = 'A hidden spelling: Índex/🍒 3.14';
const ompLines = dir => [
 { type: 'session', id: 'original', cwd: dir, timestamp: at },
 ...messages.map(m => ({ type: 'message', id: m.id, timestamp: at, message: { role: m.role, content: [{ type: 'text', text: m.text }] } })),
].map(x => JSON.stringify(x)).join('\n') + '\n';

test('a match opens the correct page and deleting the conversation removes both companion and history copies', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omp-search-')), native = join(dir, 'native'), sessionFile = join(native, 'example', 'original.jsonl');
 await mkdir(join(native, 'example'), { recursive: true });
 await writeFile(sessionFile, ompLines(dir));
 const session = { id: 's1', title: 'Long example', projectId: 'p', cwd: dir, status: 'paused', createdAt: at, updatedAt: at, messages, sessionFile };
 await writeFile(join(dir, 'workspace.json'), JSON.stringify({ sessions: [session], projects: [{ id: 'p', name: 'Example', path: dir }] }));
 const app = await createCompanion({ dataDir: dir, omp: fakeOmp(), ompSessionsDir: native, deferStart: true });
 app.server.listen(0, '127.0.0.1');
 await once(app.server, 'listening');
 t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
 const request = async (path, body) => {
  const res = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + path, {
   method: body ? 'POST' : 'GET', body: JSON.stringify(body),
   headers: { Authorization: 'Bearer ' + app.token, 'Content-Type': 'application/json' },
  });
  const data = await res.json();
  assert.ok(res.ok, JSON.stringify(data));
  return data;
 };
 const run = () => request('search/messages?q=' + encodeURIComponent('ÍNDEX/🍒'));
 const reply = await indexed(run);
 assert.equal(reply.results.length, 1, JSON.stringify(reply));
 assert.equal(reply.results[0].messageId, 'm25');
 const around = await request('sessions/s1/messages?around=m25&limit=8');
 assert.deepEqual(around.messages.map(x => x.id), messages.slice(21, 29).map(x => x.id));
 assert.equal(around.hasMore && around.hasNewer, true);
 const next = await request('sessions/s1/messages?after=m28&limit=8');
 assert.equal(next.messages[0].id, 'm29');
 await request('sessions/delete', { id: 's1' });
 assert.deepEqual((await run()).results, []);
 const Database = process.versions.bun ? (await import('bun:sqlite')).Database : (await import('node:sqlite')).DatabaseSync;
 const db = new Database(join(dir, 'workspace.sqlite'));
 try { assert.equal(db.prepare("SELECT count(*) AS n FROM search_docs WHERE instr(body,'Índex')>0").get().n, 0); }
 finally { db.close(); }
});

test('native search reads all sidebar engines, pages older messages and handles deletion during an index pass', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omp-search-')), files = {};
 const source = await openDatabase(dir);
 for (const name of ['omp', 'claude', 'codex', 'agy']) files[name] = join(dir, name + '.jsonl');
 await writeFile(files.omp, ompLines(dir));
 await writeFile(files.claude, JSON.stringify({ type: 'user', uuid: 'c1', timestamp: at, message: { role: 'user', content: 'Índex for Claude' } }) + '\n');
 await writeFile(files.codex, JSON.stringify({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'assistant', content: [{ text: 'Índex for Codex' }] } }) + '\n');
 const row = engine => ({ engine, file: files[engine], title: engine, id: engine });
 let keep = true, resume;
 const gate = new Promise(resolve => { resume = resolve; });
 const ctx = {
  ...source, migration: { done: 0, total: 0 },
  listNativeSessions: () => [row('omp')], sessionFileParam: f => f,
  listClaudeSessions: () => [row('claude')], claudeFileParam: f => f,
  listCodexSessions: () => [row('codex')], listAgySessions: () => [row('agy')],
  agyTranscript: async () => { await gate; return { messages: [{ text: 'Índex for Antigravity', role: 'user' }] }; },
  keepHistoryRow: () => r => keep || r.engine !== 'agy',
 };
 const search = createMessageSearch(ctx);
 t.after(async () => { search.close(); source.close(); await rm(dir, { recursive: true, force: true }); });
 search.start();
 resume();
 const run = () => search.search('índex', 40, 0);
 const { results } = await indexed(run);
 assert.deepEqual(results.map(r => r.engine).sort(), ['agy', 'claude', 'codex', 'omp']);
 for (const r of results) {
  const pv = await search.history(r.file, { around: r.messageId }, 7);
  assert.ok(pv.messages.some(m => m.id === r.messageId && m.text.includes('Índex')));
 }
 assert.equal((await search.search('🍒', 10, 0)).results[0].file, files.omp);
 await assert.rejects(search.history('not-listed', { around: 'bogus' }, 1), /no longer listed/);
 let release, entered;
 const reading = new Promise(resolve => { entered = resolve; });
 ctx.agyTranscript = async () => { entered(); await new Promise(resolve => { release = resolve; }); return { messages: [{ text: 'Deleted forever', role: 'user' }] }; };
 search.historyRows([row('omp'), row('claude'), row('codex'), { ...row('agy'), size: 10 }]);
 await reading;
 keep = false;
 search.purgeDeleted();
 release();
 await indexed(run);
 assert.equal((await search.search('Deleted forever', 40, 0)).results.length, 0);
 assert.equal(source.db.prepare('SELECT COUNT(*) AS n FROM search_docs WHERE source=?').get('f:' + files.agy).n, 0);
});

test('without FTS5 the background text index handles rapid edits to the same row and deletion', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omp-search-short-'));
 const source = await openDatabase(dir), db = source.db;
 const ctx = {
  ...source, migration: { total: 0, done: 0 }, keepHistoryRow: () => () => true,
  db: {
   exec(sql) { if (sql.includes('CREATE VIRTUAL TABLE')) throw new Error('Tokenizer unavailable'); return db.exec(sql); },
   prepare: sql => db.prepare(sql),
  },
 };
 const search = createMessageSearch(ctx);
 t.after(async () => { search.close(); source.close(); await rm(dir, { recursive: true, force: true }); });
 search.start();
 source.store.sessions.push({ id: 'one', title: 'Edited' });
 db.exec("INSERT INTO transcripts VALUES('one','ready','[]',0)");
 const edit = db.prepare("INSERT INTO messages VALUES('one',0,'m',?) ON CONFLICT(session,pos) DO UPDATE SET json=excluded.json");
 for (const text of ['First', 'Interim', 'Quoted "new"']) edit.run(JSON.stringify({ id: 'm', role: 'user', text }));
 const run = q => indexed(() => search.search(q, 40, 0));
 assert.equal((await run('"NEW"')).results.length, 1);
 assert.equal((await run('Interim')).results.length, 0);
 db.exec("DELETE FROM transcripts WHERE session='one'");
 assert.equal((await run('Quoted')).results.length, 0);
});

test('a new message count, a failed list and a panel session\'s own file never rebuild the index', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omp-search-kept-')), file = join(dir, 'thread.jsonl'), own = join(dir, 'own.jsonl');
 const source = await openDatabase(dir), { db } = source;
 const record = text => JSON.stringify({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'user', content: [{ text }] } }) + '\n';
 await writeFile(file, record('kept entry') + record('second entry'));
 await writeFile(own, record('panel entry'));
 source.store.sessions.push({ id: 'panel', title: 'Panel' });
 const row = { engine: 'codex', file, id: 'thread', title: 'Thread', size: 10 };
 const rows = [row, { engine: 'codex', file: own, id: 'own', title: 'Own', managedId: 'panel' }];
 const search = createMessageSearch({ ...source, migration: { done: 0, total: 0 }, keepHistoryRow: () => () => true, listCodexSessions: () => rows });
 t.after(async () => { search.close(); source.close(); await rm(dir, { recursive: true, force: true }); });
 const run = () => indexed(() => search.search('entry', 40, 0));
 const docs = () => db.prepare('SELECT rowid,source,body FROM search_docs ORDER BY rowid').all().map(r => ({ ...r }));
 assert.equal((await run()).results.length, 2);
 const before = docs();
 assert.deepEqual(before.map(d => d.source), ['f:' + file, 'f:' + file]);
 search.historyRows([{ ...row, count: 2 }]);
 assert.equal((await run()).results.length, 2);
 search.historyRows([]);
 await run();
 assert.deepEqual(docs(), before);
 // Growth writes only what is new.
 await writeFile(file, record('kept entry') + record('second entry') + record('third entry'));
 search.historyRows([{ ...row, size: 20 }]);
 assert.equal((await run()).results.length, 3);
 assert.deepEqual(docs().slice(0, 2), before);
});

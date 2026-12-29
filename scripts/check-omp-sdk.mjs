// Run the real companion adapter, SDK, session storage and provider client against an entirely local endpoint.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.versions.bun) {
 const dir = await mkdtemp(join(tmpdir(), 'omp-sdk-check-'));
 try {
  const { PATH, SystemRoot, TEMP, TMP } = process.env;
  execFileSync('bun', [fileURLToPath(import.meta.url)], {
   cwd: dir, timeout: 120000, stdio: 'inherit',
   env: { PATH, SystemRoot, TEMP, TMP, HOME: dir, USERPROFILE: dir, PI_CODING_AGENT_DIR: join(dir, 'agent'),
    OMP_SESSIONS_DIR: join(dir, 'sessions'), OMP_WEB_DATA_DIR: join(dir, 'companion'),
    OMP_WEB_PORT: '24669', OMP_WEB_NO_OPEN: '1', OMP_WEB_NO_UPDATE: '1' },
  });
 } finally { await rm(dir, { recursive: true, force: true }); }
} else {
 await exercise();
 process.exit(0); // The SDK keeps its settings watcher alive for later sessions.
}

async function exercise() {
 const cwd = process.cwd(), agent = process.env.PI_CODING_AGENT_DIR;
 assert.equal(agent, join(cwd, 'agent'), 'Use node scripts/check-omp-sdk.mjs to isolate the test');
 await mkdir(agent);
 const turns = [], waiting = Promise.withResolvers(), release = Promise.withResolvers();
 const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
   if (new URL(request.url).pathname !== '/v1/chat/completions') return new Response(null, { status: 404 });
   const body = await request.json();
   const input = JSON.stringify(body.messages.at(-1));
   if (input.includes('stop-turn')) {
    waiting.resolve();
    await release.promise;
    return new Response(null, {status: 204});
   }
   const turn = input.includes('turn-two') ? 2 : input.includes('turn-one') ? 1 : 0;
   if (turn) turns.push(body);
   const chunk = (delta, finish_reason = null) => 'data: ' + JSON.stringify({
    id: 'chatcmpl-fixture', created: 1700000000, object: 'chat.completion.chunk', model: 'local-model',
    choices: [{ index: 0, delta, finish_reason }],
   }) + '\n\n';
   return new Response(chunk({role:'assistant',content:'reply-'+turn}) + chunk({},'stop') + 'data: [DONE]\n\n',
    { headers: {'Content-Type':'text/event-stream'} });
  },
 });
 // Model discovery is allowed to fail offline. Only this test endpoint receives requests.
 const fetch = globalThis.fetch;
 globalThis.fetch = Object.assign(async (input, ...args) => {
  if (new URL(input.url ?? input).origin !== server.url.origin) throw new Error('Offline fixture');
  return fetch(input, ...args);
 }, fetch);
 await writeFile(join(agent, 'models.yml'), JSON.stringify({providers:{fixture:{
  api:'openai-completions', baseUrl:server.url.origin+'/v1', apiKey:'fixture',
  models:[{id:'local-model',name:'Local model',reasoning:false,input:['text'],contextWindow:128000,maxTokens:4096}],
 }}}));
 const { ompHost } = await import('../companion/omp/omp.mjs');
 const { ompSources, unfitParts } = await import('../companion/omp/omp-sdk.mjs');
 const host = ompHost('', { dataDir:process.env.OMP_WEB_DATA_DIR });
 console.log('Checking OMP SDK',host.sdkVersion());
 assert.deepEqual(unfitParts(ompSources()[0]), [], 'SDK paths changed');
 let file, id;
 try {
  for (const turn of [1, 2]) {
   const args = ['--model','fixture/local-model', '--no-extensions', ...(file ? ['--resume', file] : [])];
   const session = host.start({cwd,args,onEvent(frame) {
    if (frame.type === 'notice' && frame.level === 'error') console.error(frame.message);
   },onExit() {}});
   try {
    await session.ready;
    const state = await session.state();
    assert.equal(state.model.provider,'fixture');
    if (file) assert.equal(state.sessionId,id);
    await session.prompt({ message: turn === 1 ? 'turn-one' : 'turn-two' });
    const deadline = Date.now()+25000;
    for (;;) {
     const state = await session.state();
     if (state.isSettled && (await session.lastAssistantText()).text === 'reply-'+turn) {
      file = state.sessionFile;
      id = state.sessionId;
      break;
     }
     if (Date.now()>deadline) throw new Error('Local provider did not finish turn '+turn);
     await Bun.sleep(50);
    }
    if (turn === 1) {
     await session.prompt({ message:'stop-turn' });
     await Promise.race([waiting.promise, Bun.sleep(15000).then(() => { throw new Error('No turn to stop'); })]);
     assert.equal((await session.state()).isStreaming, true);
     await session.abort();
     assert.equal((await session.state()).isStreaming, false);
    }
   } finally { release.resolve(); await session.kill(); await session.closed; }
   assert.equal(session.alive,false);
   assert.ok(file && id);
   assert.ok((await readFile(file,'utf8')).includes('reply-'+turn));
  }
  assert.equal(turns.length,2);
  assert.match(JSON.stringify(turns[1].messages),/reply-1/);
  console.log('Created, prompted, stopped and resumed the same session.');
 } finally { server.stop(true); }
}

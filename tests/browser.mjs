import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const executablePath = process.env.OMP_TEST_CHROMIUM || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);

export async function browserFixture(t) {
 const dir = await mkdtemp(join(tmpdir(), 'omp-browser-'));
 const dataDir = join(dir, 'store'), apps = [];
 let browser;
 t.after(async () => {
  await browser?.close();
  for (const app of apps) await app.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
 });
 // Keep every history scan inside the fixture, including module-scope path defaults.
 const env = {
  HOME: dir, USERPROFILE: dir, OMP_WEB_DATA_DIR: dataDir, OMP_WEB_NO_OPEN: '1', OMP_WEB_NO_UPDATE: '1',
  PI_CODING_AGENT_DIR: dir, OMP_SESSIONS_DIR: join(dir, 'sessions'), CODEX_HOME: join(dir, 'codex'), CLAUDE_CONFIG_DIR: join(dir, 'claude'),
 };
 const previous = Object.keys(env).map(k => [k, process.env[k]]);
 Object.assign(process.env, env);
 t.after(() => {
  for (const [key, value] of previous) {
   if (value === undefined) delete process.env[key];
   else process.env[key] = value;
  }
 });
 const { createCompanion: create } = await import('../companion/server.mjs');
 const { fakeOmp } = await import('./fake-omp.mjs');
 browser = await chromium.launch({ executablePath });
 async function createCompanion(options) {
  const app = await create({ dataDir, ompCommand: join(dir, 'no-omp'), password: '', deferStart: true, ...options });
  apps.push(app);
  return app;
 }
 return { dir, dataDir, browser, createCompanion, fakeOmp };
}

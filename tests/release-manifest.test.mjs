import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readdir, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildManifest, setVersion, verifyPromotion } from '../scripts/release-manifest.mjs';

const BASE = 'https://github.com/o/r/releases/download/v1.2.3/';

test('latest.json lists every platform built, with the asset names GitHub gives the files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = {
    'OMP Control Room_1.2.3_x64-setup.exe': 'exe', 'OMP Control Room_1.2.3_x64-setup.exe.sig': 'U0lHV0lO\n',
    'OMP Control Room_aarch64.app.tar.gz': 'tgz', 'OMP Control Room_aarch64.app.tar.gz.sig': 'U0lHQVJN',
    'OMP Control Room_1.2.3_aarch64.dmg': 'dmg',
  };
  for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body);
  await writeFile(join(dir, 'omp-update-windows-x86_64.json'), JSON.stringify({
    version: '1.2.3', target: 'windows-x86_64',
    app: { file: 'omp-control-room_1.2.3_x64-app.tar.br', size: 1, signature: 'A' },
    runtime: { stamp: 'abc', file: 'omp-control-room_runtime-abc_x64.tar.br', size: 2, signature: 'B' },
  }));

  const stale = { version: '1.2.2', platforms: { 'darwin-x86_64': { url: 'old', signature: 'old' } } };
  const out = buildManifest(stale, dir, '1.2.3', BASE, new Date('2026-01-01T00:00:00Z'), '- Keep in-flight sessions');
  assert.equal(out.notes, '- Keep in-flight sessions');
  assert.equal(out.version, '1.2.3');
  assert.equal(out.pub_date, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(Object.keys(out.platforms).sort(), ['darwin-aarch64', 'darwin-aarch64-app', 'windows-x86_64', 'windows-x86_64-fast', 'windows-x86_64-nsis']);
  assert.deepEqual(out.platforms['windows-x86_64'], { signature: 'U0lHV0lO', url: BASE + 'OMP.Control.Room_1.2.3_x64-setup.exe' });
  assert.deepEqual(out.platforms['darwin-aarch64-app'], { signature: 'U0lHQVJN', url: BASE + 'OMP.Control.Room_aarch64.app.tar.gz' });
  assert.equal(out.platforms['windows-x86_64-fast'].runtime.url, BASE + 'omp-control-room_runtime-abc_x64.tar.br');
  assert.ok((await readdir(dir)).every(f => !f.includes(' ')));

  // The Intel job adds its platform to the published manifest and keeps the rest.
  const intel = await mkdtemp(join(tmpdir(), 'omp-release-intel-'));
  t.after(() => rm(intel, { recursive: true, force: true }));
  await writeFile(join(intel, 'OMP Control Room_x64.app.tar.gz'), 'tgz');
  await writeFile(join(intel, 'OMP Control Room_x64.app.tar.gz.sig'), 'U0lHWDY0');
  const again = buildManifest(JSON.parse(JSON.stringify(out)), intel, '1.2.3', BASE);
  assert.equal(again.pub_date, out.pub_date);
  assert.deepEqual(again.platforms['darwin-x86_64'], { signature: 'U0lHWDY0', url: BASE + 'OMP.Control.Room_x64.app.tar.gz' });
  assert.deepEqual(again.platforms['windows-x86_64'], out.platforms['windows-x86_64']);
});

test('an update package without its signature fails instead of being listed', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'OMP Control Room_aarch64.app.tar.gz'), 'tgz');
  assert.throws(() => buildManifest(null, dir, '1.2.3', BASE), /no \.sig/);
});

test('the release version is written into the three version fields', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-release-version-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'src-tauri'));
  await writeFile(join(dir, 'src-tauri/tauri.conf.json'), '{\r\n  "productName": "x",\r\n  "version": "1.1.0"\r\n}\r\n');
  await writeFile(join(dir, 'package.json'), '{\n  "name": "x",\n  "version": "1.1.0",\n  "dependencies": { "a": { "version": "9" } }\n}\n');
  await writeFile(join(dir, 'src-tauri/Cargo.toml'), '[package]\nname = "x"\nversion = "1.1.0"\n\n[dependencies]\ny = { version = "2" }\n');
  setVersion('1.1.7', dir);
  assert.equal(await readFile(join(dir, 'src-tauri/tauri.conf.json'), 'utf8'), '{\r\n  "productName": "x",\r\n  "version": "1.1.7"\r\n}\r\n');
  assert.match(await readFile(join(dir, 'package.json'), 'utf8'), /"version": "1.1.7",\n  "dependencies": \{ "a": \{ "version": "9" \} \}/);
  assert.match(await readFile(join(dir, 'src-tauri/Cargo.toml'), 'utf8'), /^version = "1.1.7"$[\s\S]*version = "2"/m);
  assert.throws(() => setVersion('1.1', dir), /Not a release version/);
});

test('only the matching, successful beta run can advance stable', () => {
  const run = { path: '.github/workflows/release.yml', event: 'push', head_branch: 'main', conclusion: 'success', head_sha: 'abc' };
  const beta = { tag_name: 'v2.0.10', prerelease: true, draft: false };
  const check = (job, release, stable = 'v2.0.9') => verifyPromotion(beta.tag_name, 'abc', { ...run, ...job }, { ...beta, ...release }, stable);
  check();
  check({ event: 'workflow_dispatch' }, {}, 'v1.9.99');
  for (const job of [{ path: 'another.yml' }, { event: 'pull_request' }, { head_branch: 'test' }, { conclusion: 'failure' }, { head_sha: 'def' }]) {
    assert.throws(() => check(job), /successful Release/);
  }
  for (const release of [{ prerelease: false }, { draft: true }, { tag_name: 'v2.0.8' }]) {
    assert.throws(() => check({}, release), /published beta/);
  }
  for (const stable of ['v2.0.11', beta.tag_name, 'v2.1.0']) assert.throws(() => check({}, {}, stable), /newer/);
});

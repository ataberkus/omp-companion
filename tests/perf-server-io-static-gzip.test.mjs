import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createCompanion } from '../companion/server.mjs';
import { fakeOmp } from './fake-omp.mjs';

// Scripts, styles and icons of 1 KB or more go out gzipped to clients that accept it, each encoding with its own ETag and
// 304; the page and fonts stay raw. node:http rather than fetch, which asks for gzip and decodes it on its own.
const request = (port, path, headers = {}) => new Promise((resolve, reject) => get({ host: '127.0.0.1', port, path, headers }, res => {
  const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
}).on('error', reject));

test('static assets are gzipped per encoding, with their own validators', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-static-gzip-'));
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ projects: [], sessions: [], activity: [] }));
  const app = await createCompanion({ dataDir: dir, omp: fakeOmp() });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const port = app.server.address().port, gzip = { 'Accept-Encoding': 'gzip, deflate' };
  const page = await request(port, '/', gzip);
  assert.equal(page.status, 200);
  assert.equal(page.headers['content-encoding'], undefined, 'the page stays raw');
  assert.equal(page.headers.vary, undefined);
  const js = /src="(\/ui\/[\w-]+\/app\.js)"/.exec(page.body.toString())[1], raw = await readFile(new URL('../local-dist/app.js', import.meta.url));

  const dep = js.replace('app.js', 'core/format.js');
  assert.equal((await request(port, dep)).headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal((await request(port, '/ui/old-version/core/format.js')).status, 404);
  const z = await request(port, js, gzip);
  assert.equal(z.status, 200);
  assert.equal(z.headers['content-encoding'], 'gzip');
  assert.equal(z.headers.vary, 'Accept-Encoding');
  assert.match(z.headers.etag, /^"[\w-]{12}-gz"$/);
  assert.equal(z.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.ok(z.body.length < raw.length / 2);
  assert.deepEqual(gunzipSync(z.body), raw);
  assert.equal((await request(port, js, { ...gzip, 'If-None-Match': z.headers.etag })).status, 304);

  const plain = await request(port, js);
  assert.equal(plain.status, 200);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers.vary, 'Accept-Encoding');
  assert.equal(plain.headers.etag, z.headers.etag.replace('-gz', ''));
  assert.deepEqual(plain.body, raw);
  const revalidated = await request(port, js, { 'If-None-Match': plain.headers.etag });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.body.length, 0);
  // A validator of the other encoding is not a match.
  assert.equal((await request(port, js, { 'If-None-Match': z.headers.etag })).status, 200);
  assert.equal((await request(port, js, { ...gzip, 'If-None-Match': plain.headers.etag })).status, 200);

  const css = await request(port, '/app.css', gzip);
  assert.equal(css.headers['content-encoding'], 'gzip');
  assert.equal(css.headers['cache-control'], 'no-cache', 'without ?v= the asset is revalidated');
  assert.doesNotMatch(gunzipSync(css.body).toString(), /@import/, 'the stylesheets arrive as one file');
  for (const path of ['/favicon.svg', '/fonts/geist-latin-wght-normal.woff2']) {
    const r = await request(port, path, gzip);
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-encoding'], undefined, `${path} stays raw`);
  }
});

test('changing only a dependency rolls the complete dashboard graph', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-modules-'));
  const apps = [];
  t.after(async () => {
    for (const app of apps) await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const open = async version => {
    await writeFile(join(dir, 'feature.js'), 'export default ' + version);
    const app = await createCompanion({ dataDir: join(dir, 'data' + version), staticDir: dir, omp: fakeOmp(), deferStart: true });
    apps.push(app);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const port = app.server.address().port, html = (await request(port, '/')).body.toString();
    const entry = /src="([^"]+)"/.exec(html)[1];
    return { port, entry, dependency: new URL('feature.js', 'http://localhost' + entry).pathname };
  };
  await writeFile(join(dir, 'app.html'), '<script type="module" src="/app.js"></script>');
  await writeFile(join(dir, 'app.js'), "import './feature.js'");
  const one = await open(1), two = await open(2);
  assert.notEqual(one.entry, two.entry);
  assert.equal((await request(two.port, one.dependency)).status, 404);
  assert.equal((await request(one.port, one.dependency)).body.toString(), 'export default 1');
  assert.equal((await request(two.port, two.dependency)).body.toString(), 'export default 2');
});

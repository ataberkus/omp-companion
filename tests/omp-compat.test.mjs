import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sdkAccess, sdkFile, unfitParts } from '../companion/omp/omp-compat.mjs';
import { ompSources } from '../companion/omp/omp-sdk.mjs';

test('the bundled SDK covers the startup, host, lease and import manifests', () => {
 assert.deepEqual(unfitParts(ompSources()[0]), []);
});

test('the SDK adapter scopes imports and templates to one copy and distinguishes optional modules', async t => {
 const src = await mkdtemp(join(tmpdir(), 'omp-compat-'));
 t.after(() => rm(src, {recursive:true,force:true}));
 const access = sdkAccess(src);
 assert.equal(access.optional(sdkFile.rpcPlanMode), null);
 const missing = unfitParts(src);
 assert.ok(missing.includes(sdkFile.sdk));
 assert.ok(missing.includes(sdkFile.sessionStorage));
 assert.ok(missing.includes(sdkFile.foreignSessionImport));
 assert.ok(!missing.includes(sdkFile.rpcPlanMode));
 await assert.rejects(access.runtime(), /SDK was not found/);
 const template = join(src, sdkFile.planApprovedPrompt);
 await mkdir(dirname(template), {recursive:true});
 await writeFile(template, 'from this SDK');
 assert.equal(await access.text(sdkFile.planApprovedPrompt), 'from this SDK');
 assert.throws(() => access.at('other.ts'), /Unknown OMP SDK file/);
 assert.throws(() => access.pkg('other'), /Unknown OMP SDK package/);
});

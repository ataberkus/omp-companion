import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSpend } from '../companion/usage/spend.mjs';
import { pinSdk, pruneStore } from '../companion/omp/omp-sdk.mjs';

async function fixture(t) {
 const dataDir = await mkdtemp(join(tmpdir(), 'ledger-'));
 t.after(() => rm(dataDir, { recursive: true, force: true }));
 return { dataDir, file: join(dataDir, 'claude-spend.json'), ...createSpend({ dataDir, statsFile: join(dataDir, 'absent') }) };
}

test('a transient ledger read failure cannot replace old spend or lose a final pending charge', async t => {
 const f = await fixture(t);
 await mkdir(f.file);
 f.recordClaudeSpend('model', 3);
 await assert.rejects(f.flushSpend());
 await rename(f.file, f.file + '.lock');
 await writeFile(f.file, JSON.stringify({v:1,rows:[{at:0,model:'old',cost:2}]}));
 f.recordCodexSpend('other', 7);
 await f.flushSpend();
 assert.deepEqual(JSON.parse(await readFile(f.file)).rows.map(r => r.cost), [2,3,7]);
});

test('damaged spend bytes are preserved before replacement', async t => {
 const f = await fixture(t);
 await writeFile(f.file, '{bad');
 f.recordAgySpend('model', 1);
 await f.flushSpend();
 const name = (await readdir(f.dataDir)).find(n => n.endsWith('.damaged'));
 assert.equal(await readFile(join(f.dataDir, name), 'utf8'), '{bad');
 assert.equal(JSON.parse(await readFile(f.file)).rows.length, 1);
});

test('SDK cleanup keeps a live host copy and the newly installed SDK', async t => {
 const { dataDir } = await fixture(t);
 const root = join(dataDir, 'omp-sdk');
 for (const v of ['1.0.0','2.0.0','3.0.0']) await mkdir(join(root, v), { recursive:true });
 pinSdk(dataDir, join(root, '2.0.0', 'node_modules', 'src'));
 await pruneStore(dataDir, '3.0.0');
 assert.deepEqual((await readdir(root)).sort(), ['2.0.0','3.0.0']);
});

// A relocation changes file identities. Keep the cheap identity check during normal
// use and verify a complete set of legacy bytes before accepting a copied workspace.
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function legacyBackup(dataDir) {
 const known = new Map();
 function record(name, bytes) {
  known.set(name, createHash('sha256').update(bytes).digest('hex'));
 }
 async function digest(cancelled = () => false) {
  const files = ['workspace.json'];
  try {
   for (const name of readdirSync(join(dataDir,'transcripts')).sort()) {
    if (name.endsWith('.json')) files.push('transcripts/' + name);
   }
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const manifest = createHash('sha256');
  for (const name of files) {
   if (cancelled()) return;
   let hash = known.get(name);
   if (!hash) {
    const content = createHash('sha256');
    try {
     for await (const chunk of createReadStream(join(dataDir,name))) {
      if (cancelled()) return;
      content.update(chunk);
     }
     hash = content.digest('hex');
    } catch (e) {
     if (name !== 'workspace.json' || e.code !== 'ENOENT') throw e;
     hash = null;
    }
   }
   manifest.update(JSON.stringify([name,hash]));
  }
  known.clear();
  return manifest.digest('hex');
 }
 return {record,digest};
}

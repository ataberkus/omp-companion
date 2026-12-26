// The session host's wire: one JSON message per line over a named pipe (Windows) or a Unix socket in the data folder.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

/** Raised when a message changes meaning. A host speaking another version is stopped, and its sessions resume as after a restart. */
export const PROTOCOL = 1;
/** A folder below dataDir: one <id>.json record per running host, and the handoff the next companion attaches with. */
export const hostDir = dataDir => path.join(dataDir, 'host');
export const handoffFile = dataDir => path.join(hostDir(dataDir), 'handoff.json');
/** The name is random and only its owner can read the record that holds it, so no other program can take it first. */
export const endpointFor = (dataDir, id) => process.platform === 'win32' ? `\\\\.\\pipe\\omp-session-host-${id}` : path.join(hostDir(dataDir), `${id}.sock`);

/** The companion's own code: a host started by another build only finishes the turns it has. */
export function buildId(dir, extra = '') {
 const hash = createHash('sha256').update(extra);
 for (const name of readdirSync(dir,{recursive:true}).filter(n => n.endsWith('.mjs') || n.endsWith('.js')).sort()) hash.update(name).update(readFileSync(path.join(dir, name)));
 return hash.digest('hex').slice(0, 16);
}

export const wireError = e => ({ message: e instanceof Error ? e.message : String(e), ...(e?.status ? { status: e.status } : {}), ...(e?.code ? { code: e.code } : {}) });
export const fromWire = e => Object.assign(new Error(e?.message || 'The session host failed.'), e?.status ? { status: e.status } : {}, e?.code ? { code: e.code } : {});

/** Calls onMessage for every complete line. Chunks are joined only at a line's end: a prompt with images is tens of MB. */
export function readLines(socket, onMessage) {
 let parts = [];
 socket.on('data', chunk => {
  let from = 0;
  for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
   parts.push(chunk.subarray(from, end));
   from = end + 1;
   const line = parts.length === 1 ? parts[0] : Buffer.concat(parts);
   parts = [];
   let m;
   try { m = JSON.parse(line.toString('utf8')); } catch { socket.destroy(new Error('The session host connection sent a damaged message.')); return; }
   onMessage(m);
  }
  if (from < chunk.length) parts.push(Buffer.from(chunk.subarray(from)));
 });
}

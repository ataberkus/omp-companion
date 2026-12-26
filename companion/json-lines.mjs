// Byte offsets are relative to the original file, including CRLF and multibyte text.
// Keep only the current record and read buffer. A writer can finish a partial last
// line on the next pass, so callers must distinguish it from a complete history.
import { open } from 'node:fs/promises';

function record(bytes, start, end) {
 const text = bytes.toString('utf8');
 if (!text.trim()) return;
 let value;
 try { value = JSON.parse(text); } catch { value = null; }
 return { start, end, value };
}

export async function* jsonRecords(file, { ranges, tail = Infinity, valid } = {}) {
 const handle = await open(file, 'r');
 try {
  const { size } = await handle.stat();
  const from = Math.max(0, size - tail);
  const buffer = Buffer.allocUnsafe(Math.min(size, 256 * 1024));
  for (const { start, end } of ranges || [{ start: from, end: size }]) {
   if (start < 0 || end < start || end > size) throw new Error('The history file changed while reading.');
   let pos = start, lineStart = start, skip = !ranges && from > 0;
   const pieces = [];
   while (pos < end) {
    if (valid && !valid()) return;
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, end - pos), pos);
    if (!bytesRead) throw new Error('The history file was truncated while reading.');
    const chunk = buffer.subarray(0, bytesRead);
    let at = 0;
    while (at < bytesRead) {
     const newline = chunk.indexOf(10, at);
     if (newline === -1) {
      if (!skip) pieces.push(Buffer.from(chunk.subarray(at)));
      break;
     }
     const next = pos + newline + 1;
     if (!skip) {
      const part = chunk.subarray(at, newline);
      const row = record(pieces.length ? Buffer.concat([...pieces, part]) : part, lineStart, next);
      if (row) yield row;
     }
     skip = false;
     pieces.length = 0;
     lineStart = next;
     at = newline + 1;
    }
    pos += bytesRead;
   }
   if (pieces.length) {
    const row = record(Buffer.concat(pieces), lineStart, end);
    if (row) yield row;
   }
  }
 } finally { await handle.close(); }
}

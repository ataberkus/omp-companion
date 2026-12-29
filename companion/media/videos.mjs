// Raw-byte chat attachments: videos (POST /api/video) and any other file the composer cannot send as a content part
// (POST /api/upload). Each is uploaded on its own (raw bytes, not JSON, so it can be far larger than the 48 MB message
// cap) before the message is sent, and stored by content like PDFs (<dataDir>/attachments/<sha256>[.<ext>]). Neither
// reaches the model as a content part: the composer adds a line naming its stored path ("Attached video: …",
// "Attached file: …"), and the agent handles the file with its own tools when it can read it.
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { error, exists, replaceFile } from '../core/util.mjs';
import { attachmentDir, pdfName } from './pdfs.mjs';
export const MAX_VIDEO_BYTES=1024*1024*1024;
// Every stored upload name: a content hash, then the extension it was stored with, if any (PDFs and videos included).
export const UPLOAD_FILE=/^[0-9a-f]{64}(\.[a-z0-9]{1,10})?$/;
const mb=n=>n>=1048576?(n/1048576).toFixed(n>=10485760?0:1)+' MB':Math.max(1,Math.round(n/1024))+' KB';
// The container from the file's first bytes: ISO media (MP4, M4V, 3GP; QuickTime's ftyp/moov/mdat/wide/free first
// box), Matroska/WebM's EBML header, AVI's RIFF. A file renamed .mp4 that is none of them is refused.
export function videoExt(head){
 const box=head.toString('latin1',4,8),brand=head.toString('latin1',8,12);
 if(box==='ftyp')return brand==='qt  '?'mov':'mp4';
 if(['moov','mdat','wide','free','skip','pnot'].includes(box))return 'mov';
 if(head[0]===0x1a&&head[1]===0x45&&head[2]===0xdf&&head[3]===0xa3)return /webm/.test(head.toString('latin1',0,64))?'webm':'mkv';
 if(head.toString('latin1',0,4)==='RIFF'&&head.toString('latin1',8,12)==='AVI ')return 'avi';
 return null;
}
// Streams one upload to disk, hashing as it goes, then names it by content (the same file sent twice is stored once).
// extOf(head, name) answers the stored extension ('' for none) from the first 64 bytes, or throws to refuse the file.
async function storeRaw(dataDir,req,name,extOf){
 const declared=Number(req.headers['content-length']);
 if(declared>MAX_VIDEO_BYTES)throw error(`${name} is ${mb(declared)}; the limit is ${MAX_VIDEO_BYTES/1073741824} GB.`,413);
 const dir=attachmentDir(dataDir);await fs.mkdir(dir,{recursive:true,mode:0o700});
 const tmp=path.join(dir,`upload-${randomUUID()}.tmp`),out=createWriteStream(tmp,{mode:0o600}),hash=createHash('sha256');
 let size=0,head=Buffer.alloc(0);
 try{
  for await(const chunk of req){
   size+=chunk.length;
   if(size>MAX_VIDEO_BYTES)throw error(`${name} is over the ${MAX_VIDEO_BYTES/1073741824} GB limit.`,413);
   if(head.length<64)head=Buffer.concat([head,chunk.subarray(0,64-head.length)]);
   hash.update(chunk);
   if(!out.write(chunk))await new Promise((ok,fail)=>{out.once('drain',ok);out.once('error',fail);});
  }
  await new Promise((ok,fail)=>{out.end(ok);out.once('error',fail);});
  if(!size)throw error(`${name} is empty.`);
  const ext=extOf(head,name);
  const id=hash.digest('hex'),file=path.join(dir,ext?`${id}.${ext}`:id);
  if(await exists(file))await fs.rm(tmp,{force:true});else await replaceFile(tmp,file);
  return {id,name,bytes:size,path:file};
 }catch(e){out.destroy();await fs.rm(tmp,{force:true}).catch(()=>{});throw e.status?e:error(`Could not store ${name}: ${e.message}`,500);}
}
// Answers {id, name, bytes, path, ref}: ref is the line the composer adds for it. `name` is the file's own name as shown to the agent.
export async function storeVideo(dataDir,req,rawName){
 const name=pdfName(rawName).slice(0,300);
 if(!name)throw error('The video needs a name.');
 const v=await storeRaw(dataDir,req,name,head=>{
  const ext=videoExt(head);
  if(!ext)throw error(`${name} is not a video this companion recognizes (MP4, MOV, WebM, MKV or AVI).`,415);
  return ext;
 });
 return {...v,ref:videoRef(v)};
}
// Any other file, unchecked: stored under its own extension (lowercased) so the agent's tools can tell its type.
export async function storeFile(dataDir,req,rawName){
 const name=pdfName(rawName).slice(0,300);
 if(!name)throw error('The file needs a name.');
 const f=await storeRaw(dataDir,req,name,(head,n)=>/\.([A-Za-z0-9]{1,10})$/.exec(n)?.[1].toLowerCase()||'');
 return {...f,ref:fileRef(f)};
}
// The lines that hand a stored upload to the agent; the composer adds them to the draft once the upload is done.
export const videoRef=v=>`Attached video: ${v.name} (${mb(v.bytes||0)}) — ${v.path}`;
export const fileRef=f=>`Attached file: ${f.name} (${mb(f.bytes||0)}) — ${f.path}`;

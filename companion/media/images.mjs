// Chat and tool-result images: size and format checks, token estimates, and the per-companion tool-image store
// (content-addressed files under the data dir, pruned to a byte cap, backed by OMP's blob store).
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { error, replaceFile } from '../core/util.mjs';
const MAX_IMAGE_BYTES=5*1024*1024;
export const IMAGE_EXT={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif'};
// Prompt cost estimates: ~4 characters per text token; images as Anthropic bills them, (w×h)/750 after its
// 1568px / 1.15 MP downscale (the costliest common provider). The dashboard (composer/images.js) uses the same formula.
export const textTokens=t=>Math.ceil(String(t||'').length/4);
const imageTokens=(w,h)=>{if(!(w>0&&h>0))return 1600;const k=Math.min(1,1568/Math.max(w,h),Math.sqrt(1.15e6/(w*h)));return Math.ceil(w*h*k*k/750);};
// Pixel size from the file header; null when the header can't be read (costed as the 1600-token maximum).
const imageSize=({mimeType,data})=>{try{return pixelSize(mimeType,Buffer.from(data,'base64'));}catch{return null;}};
function pixelSize(mimeType,b){
 try{
  if(mimeType==='image/png')return [b.readUInt32BE(16),b.readUInt32BE(20)];
  if(mimeType==='image/gif')return [b.readUInt16LE(6),b.readUInt16LE(8)];
  if(mimeType==='image/webp'){const k=b.toString('ascii',12,16);
   if(k==='VP8X')return [1+b.readUIntLE(24,3),1+b.readUIntLE(27,3)];
   if(k==='VP8L'){const v=b.readUInt32LE(21);return [1+(v&0x3fff),1+((v>>>14)&0x3fff)];}
   if(k==='VP8 ')return [b.readUInt16LE(26)&0x3fff,b.readUInt16LE(28)&0x3fff];}
  if(mimeType==='image/jpeg')for(let i=2;i+9<b.length;){
   if(b[i]!==0xff||b[i+1]===0xff){i++;continue;}const m=b[i+1];
   if(m>=0xc0&&m<=0xcf&&m!==0xc4&&m!==0xc8&&m!==0xcc)return [b.readUInt16BE(i+7),b.readUInt16BE(i+5)];
   i+=m===0x01||(m>=0xd0&&m<=0xd8)?2:2+b.readUInt16BE(i+2);}
 }catch{}
 return null;
}
export const imagesTokens=images=>images.reduce((n,i)=>n+imageTokens(...(imageSize(i)||[])),0);
// Image bytes as chat attachments accept them: a header matching the PNG, JPEG, WebP or GIF type, at most 5 MB.
function imageBytesValid(mimeType,bytes){
 const valid=mimeType==='image/png' ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
  :mimeType==='image/jpeg' ? bytes[0]===255&&bytes[1]===216&&bytes[2]===255
  :mimeType==='image/webp' ? bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'
  :mimeType==='image/gif'&&['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6));
 return !!bytes.length&&bytes.length<=MAX_IMAGE_BYTES&&valid;
}
// An image content part as chat attachments accept it (see imageBytesValid), sent as base64.
// Returns the decoded bytes, or the reason it was refused.
function checkImage(image){const data=image?.data;
 if(image?.type!=='image'||!Object.hasOwn(IMAGE_EXT,image.mimeType)||typeof data!=='string'||data.length>Math.ceil(MAX_IMAGE_BYTES/3)*4||!data.length||data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))return {problem:'Use a PNG, JPEG, WebP or GIF image up to 5 MB.'};
 const bytes=Buffer.from(data,'base64');
 if(!imageBytesValid(image.mimeType,bytes))return {problem:'Image data does not match its file type or exceeds 5 MB.'};
 return {bytes};
}
// Images in a tool result (read of a .png/.jpg), at most 8: live results carry base64 ({mimeType,bytes} once checked);
// OMP's session files reference its blob store instead ("blob:sha256:<hex>" → {mimeType,blob}), checked when copied.
const imagePart=c=>{
 const blob=Object.hasOwn(IMAGE_EXT,c.mimeType)&&typeof c.data==='string'&&/^blob:sha256:([0-9a-f]{64})$/.exec(c.data)?.[1];
 return blob?{mimeType:c.mimeType,blob}:{mimeType:c.mimeType,bytes:checkImage(c).bytes};};
export const toolImages=content=>Array.isArray(content)?content.filter(c=>c?.type==='image').slice(0,8).map(imagePart).filter(i=>i.blob||i.bytes):[];
// The images of a prompt (sent from the panel, or read from a transcript), stored as tool images are ({mimeType,id,w,h,size}),
// so the lightbox shows each at the size the model got while the message keeps only its small preview. One ref per image,
// in order (a message's previews are matched by index), or none at all when any of them can't be stored.
export function promptImages(content,stash){
 if(!stash||!Array.isArray(content))return [];
 const parts=content.filter(c=>c?.type==='image').map(imagePart);
 return parts.length&&parts.length<=20&&parts.every(i=>i.blob||i.bytes)?stash(parts):[];
}
// ---- images on tool cards ----
// Image files by extension: the ones the card shows, and other image formats an engine can read, which the card names
// as not shown (the same PNG/JPEG/WebP/GIF allowlist chat attachments use).
const FILE_TYPES={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',jpe:'image/jpeg',webp:'image/webp',gif:'image/gif'};
const OTHER_IMAGE=/\.(svgz?|bmp|ico|icns|tiff?|heic|heif|avif|jxl|psd|tga|dds|exr|hdr)$/i;
// What engines put in a read's output in place of an image: Antigravity CLI's "Showing binary file of type image/jpeg",
// OMP's "Read image file [image/png]". Shown nowhere once the card shows the image (or says why it can't).
const PLACEHOLDER=/^\s*(?:Showing binary file of type image\/[\w.+-]+|Read image file \[image\/[\w.+-]+\])\.?\s*$/i;
const placeholderOnly=t=>{const lines=String(t||'').split('\n').filter(l=>l.trim());return lines.length>0&&lines.every(l=>PLACEHOLDER.test(l));};
const stripPlaceholders=t=>String(t||'').split('\n').filter(l=>!PLACEHOLDER.test(l)).join('\n').trim();
const toolArgs=t=>{if(t?.args&&typeof t.args==='object')return t.args;try{const v=JSON.parse(t?.args);return v&&typeof v==='object'?v:{};}catch{return {};}};
// The image file a tool card read: a read (or any tool whose output is an engine's image placeholder) of a path with an
// image extension. Read's line-range suffix ("x.png:1-20") is dropped. '' for anything else.
export function imageReadPath(tool){
 if(tool?.name!=='read'&&!(typeof tool?.result==='string'&&tool.result.length<400&&placeholderOnly(tool.result)))return '';
 const a=toolArgs(tool),raw=[a.path,a.file_path,a.file,a.filePath,a.absolute_path].find(v=>typeof v==='string'&&v.trim());
 if(!raw||/^[a-z][\w+.-]+:\/\//i.test(raw))return '';
 const p=raw.trim().replace(/(?<=[^\\/]):\d+(?:-\d*)?$/,'');
 return Object.hasOwn(FILE_TYPES,path.extname(p).slice(1).toLowerCase())||OTHER_IMAGE.test(p)?p:'';
}
// A finished tool card's images, set on `tool` (a toolRecord with its result): those its result carries, stored by ID
// (stash: stashImages), else for an image read whose result carries none (Antigravity CLI never sends the bytes; a
// transcript may have dropped them) the file it read, if still readable (stash.fromFile). One that can't be shown sets
// tool.imageIssue to why. Either way the engine's image placeholder leaves the output; any other text stays.
// cwd resolves a relative path.
export function cardImages(tool,content,stash,cwd){
 if(!stash||!tool)return;
 const found=toolImages(content),file=imageReadPath(tool);
 delete tool.imageIssue;
 if(found.length){if(file&&found.length===1)found[0].name=path.basename(file);tool.images=stash(found);}
 // An SVG read as text shows its text; only a binary read of a format the card can't show says so.
 else if(file&&tool.status!=='error'&&stash.fromFile&&(Object.hasOwn(FILE_TYPES,path.extname(file).slice(1).toLowerCase())||!tool.result||placeholderOnly(tool.result))){
  const abs=path.isAbsolute(file)?file:cwd?path.resolve(cwd,file):'';
  const r=abs?stash.fromFile(abs):{issue:'The image’s location is not known, so it can’t be shown.'};
  if(r.images)tool.images=r.images;else tool.imageIssue=r.issue;
 }
 else return;
 if(typeof tool.result==='string'){const t=stripPlaceholders(tool.result);if(t)tool.result=t;else delete tool.result;}
}
export function chatImages(body){
 if(body.images===undefined)return [];
 if(!Array.isArray(body.images)||!body.images.length)throw error('Attach at least one image.');
 const images=body.images.map(image=>{const {problem}=checkImage(image);if(problem)throw error(problem);return {type:'image',mimeType:image.mimeType,data:image.data};});
 // preview: one data URL or one per image; stored on the message as-is.
 const previews=body.preview===undefined?[]:[].concat(body.preview);
 if(previews.length>images.length||previews.some(p=>!imagePreview(p)))throw error('Invalid image preview.');
 return images;
}
// A small JPEG/PNG data URL the dashboard shows for an attached image (attachImage), at most 1 MB.
const imagePreview=p=>typeof p==='string'&&p.length<=1024*1024&&/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(p);
// The dashboard's UPLOAD_MAX: base64 image data and previews one composer can hold, under the 48 MB request cap.
const DRAFT_IMAGES_MAX=45*1024*1024;
// The images attached in a composer draft, as attachImage made them: an image as chat attachments accept it (checkImage),
// its preview, a name unique in the draft and its token estimate. Each gets an ID from its view and content, so saving
// the same attachments again (say after a failed send) names the same file.
export function draftImages(list,key){
 if(!Array.isArray(list))throw error('Draft images must be a list.');
 const names=new Set();let bytes=0;
 return list.map(a=>{
  const {problem}=checkImage(a?.image);if(problem)throw error(problem);
  if(!imagePreview(a.preview))throw error('Invalid image preview.');
  if(typeof a.name!=='string'||!a.name||a.name.length>300||names.has(a.name))throw error('Each draft image needs its own name (maximum 300 characters).');
  if(!Number.isInteger(a.tokens)||a.tokens<0||a.tokens>1e6)throw error('Invalid image token estimate.');
  names.add(a.name);bytes+=a.image.data.length+a.preview.length;
  if(bytes>DRAFT_IMAGES_MAX)throw error(`Draft images must stay under ${DRAFT_IMAGES_MAX/1048576} MB together.`);
  const entry={image:{type:'image',mimeType:a.image.mimeType,data:a.image.data},preview:a.preview,name:a.name,tokens:a.tokens};
  return {id:createHash('sha256').update(key).update('\0').update(JSON.stringify(entry)).digest('hex'),entry};
 });
}
export function createToolImages(ctx){
 const {options,dataDir}=ctx;
 // Defined by modules created after this one: called through ctx once they exist.
 const agentDir=(...args)=>ctx.agentDir(...args);
 // Tool-result images (say a read of a .jpg) are files named by their content hash; messages keep only {mimeType,id} and
 // what the card's caption says (pixel size w×h, byte size, file name) when known, so /api/state polls and workspace.json
 // stay small. The folder holds at most toolImageCap bytes: least recently stored go first.
 // Images from OMP's session files are copied from its blob store, which names them by the same SHA-256.
 const toolImageDir=path.join(dataDir,'tool-images'),toolImageCap=options.toolImageCap??256*1024*1024;
 const imageWrites=new Map();let pruneTimer;
 const store=(id,mimeType,bytes,blob,file)=>{if(!imageWrites.has(id))imageWrites.set(id,saveImage(id,mimeType,bytes,blob,file).catch(e=>console.error('Could not store a tool image:',e.message)).finally(()=>imageWrites.delete(id)));};
 const stashImages=list=>list.map(({mimeType,bytes,blob,name})=>{
  const id=(blob||createHash('sha256').update(bytes).digest('hex'))+'.'+IMAGE_EXT[mimeType];
  store(id,mimeType,bytes,blob);
  const size=bytes&&pixelSize(mimeType,bytes);
  return {mimeType,id,...(size&&size[0]>0&&size[1]>0?{w:size[0],h:size[1]}:{}),...(bytes?{size:bytes.length}:{}),...(name?{name:String(name).slice(0,200)}:{})};});
 // file: an image file the card read (fromFile), read again only if the stored copy was pruned and it still has this content.
 async function saveImage(id,mimeType,bytes,blob,file){
  const out=path.join(toolImageDir,id),t=new Date();
  try{await fs.utimes(out,t,t);return;}catch(e){if(e.code!=='ENOENT')throw e;}
  if(blob){bytes=await ompBlob(blob,mimeType);if(!bytes)return;}
  if(!bytes&&file){bytes=await fs.readFile(file).catch(()=>null);if(!bytes||!imageBytesValid(mimeType,bytes)||createHash('sha256').update(bytes).digest('hex')!==id.split('.')[0])return;}
  if(!bytes)return;
  await fs.mkdir(toolImageDir,{recursive:true,mode:0o700});
  const tmp=`${out}.${process.pid}.tmp`;await fs.writeFile(tmp,bytes,{mode:0o600});await replaceFile(tmp,out);
  clearTimeout(pruneTimer);pruneTimer=setTimeout(()=>pruneImages().catch(e=>{if(e.code!=='ENOENT')console.error('Could not prune tool images:',e.message);}),500);pruneTimer.unref?.();
 }
 // The image file a read named, for a card whose result carried no image (cardImages): {images} stored as stashImages
 // stores them, or {issue} saying why none is shown. Read synchronously (at most 5 MB, an image read at a time); a file
 // unchanged since (same size and time) is not read again, so transcripts re-imported on every poll only stat it.
 const fileReads=new Map();
 function fromFile(file){
  const ext=path.extname(file).slice(1).toLowerCase(),mimeType=FILE_TYPES[ext];
  if(!mimeType)return {issue:`${ext.toUpperCase()} images aren’t shown here: only PNG, JPEG, WebP and GIF are.`};
  let st;try{st=statSync(file);}catch{st=null;}
  if(!st?.isFile()){fileReads.delete(file);return {issue:'The file has been moved or deleted since it was read.'};}
  if(st.size>MAX_IMAGE_BYTES)return {issue:`The image is ${(st.size/1048576).toFixed(1)} MB; only images up to 5 MB are shown here.`};
  const key=st.size+':'+st.mtimeMs,hit=fileReads.get(file);
  if(hit?.key===key){fileReads.delete(file);fileReads.set(file,hit);for(const i of hit.images||[])store(i.id,i.mimeType,null,null,file);return hit.images?{images:hit.images}:{issue:hit.issue};}
  let bytes;try{bytes=readFileSync(file);}catch{return {issue:'The file could not be read.'};}
  // A file named for one format holding another (a PNG saved as .jpg) shows as what it holds.
  const actual=[mimeType,...Object.keys(IMAGE_EXT)].find(m=>imageBytesValid(m,bytes));
  const r=!bytes.length?{issue:'The file is empty.'}:actual?{images:stashImages([{mimeType:actual,bytes,name:path.basename(file)}])}:{issue:`The file is not a valid ${ext.toUpperCase()} image.`};
  fileReads.set(file,{key,...r});
  for(const k of fileReads.keys()){if(fileReads.size<=500)break;fileReads.delete(k);}
  return r;
 }
 stashImages.fromFile=fromFile;
 // The image OMP's blob store holds under a SHA-256, if it is still there (OMP's cleanup sweeps unreferenced blobs) and valid.
 async function ompBlob(hex,mimeType){
  const source=path.join(agentDir(),'blobs',hex);
  try{if((await fs.stat(source)).size>MAX_IMAGE_BYTES)return null;const bytes=await fs.readFile(source);return imageBytesValid(mimeType,bytes)?bytes:null;}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
 }
 async function pruneImages(){
  const files=[];
  for(const name of await fs.readdir(toolImageDir)){if(imageWrites.has(name.split('.').slice(0,2).join('.')))continue;try{const st=await fs.stat(path.join(toolImageDir,name));files.push({name,size:st.size,at:st.mtimeMs});}catch{}}
  let total=files.reduce((n,f)=>n+f.size,0);files.sort((a,b)=>a.at-b.at);
  for(const f of files){if(total<=toolImageCap)break;await fs.rm(path.join(toolImageDir,f.name),{force:true}).catch(()=>{});total-=f.size;}
 }
 // A session the panel saved before its image reads showed their images (an Antigravity CLI card saying "Showing binary
 // file of type image/jpeg"): each such card, once per companion run, gets the file it read (cardImages). True when a
 // card changed, for the caller to save the session.
 const backfilled=new WeakSet();
 function backfillImages(s){
  let changed=false;
  for(const m of s?.messages||[]){const t=m?.tool;
   if(!t||t.images||t.imageIssue||t.status!=='done'||backfilled.has(t))continue;
   backfilled.add(t);
   if(!imageReadPath(t))continue;
   cardImages(t,null,stashImages,s.cwd);if(t.images||t.imageIssue)changed=true;}
  return changed;
 }
return {toolImageDir,toolImageCap,imageWrites,stashImages,ompBlob,backfillImages};
}

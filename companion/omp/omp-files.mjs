// Which transcripts an omp process has open right now, asked of the operating system: OMP keeps the file it writes open
// for appending, so its own open files say which session it is on, whatever it was started with and however long it has
// been silent. Only files open for appending count: an omp that reads another session's transcript does not have it open.
//  - Windows: the process's handle table (ntdll, through bun:ffi). Only handles with exactly the access an append-only
//    file has are looked at: asking a pipe for its name can hang.
//  - Linux: /proc/<pid>/fd and the flags in /proc/<pid>/fdinfo. macOS: lsof.
import * as fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { sameStart } from '../cli/cli-live-common.mjs';

const O_ACCMODE=3,O_APPEND=0o2000;
const isTranscript=f=>/\.jsonl$/i.test(f);

let win;
async function windowsReader(){
 if(win!==undefined)return win;
 win=null;
 if(!process.versions.bun)return win;
 try{
  const {dlopen}=await import('bun:ffi');
  const nt=dlopen('ntdll.dll',{NtQueryInformationProcess:{args:['u64','i32','ptr','u32','ptr'],returns:'u32'}}).symbols;
  const k=dlopen('kernel32.dll',{
   OpenProcess:{args:['u32','i32','u32'],returns:'u64'},CloseHandle:{args:['u64'],returns:'i32'},GetCurrentProcess:{args:[],returns:'u64'},
   DuplicateHandle:{args:['u64','u64','u64','ptr','u32','i32','u32'],returns:'i32'},GetFileType:{args:['u64'],returns:'u32'},
   GetFinalPathNameByHandleW:{args:['u64','ptr','u32','u32'],returns:'u32'},GetProcessTimes:{args:['u64','ptr','ptr','ptr','ptr'],returns:'i32'},
  }).symbols;
  const QUERY_AND_DUP=0x440,HANDLE_INFORMATION=51,LENGTH_MISMATCH=0xC0000004,SAME_ACCESS=2,FILE_TYPE_DISK=1;
  // FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA | FILE_APPEND_DATA, without FILE_READ_DATA and FILE_WRITE_DATA.
  const ACCESS_BITS=0x117,APPEND_ONLY=0x114;
  const need=new Uint32Array(1),dup=new BigUint64Array(1),created=new BigUint64Array(1),other=new BigUint64Array(3),name=new Uint16Array(32768),self=k.GetCurrentProcess();
  let buf=new Uint8Array(64*1024);
  win=({pid,start})=>{
   const p=k.OpenProcess(QUERY_AND_DUP,0,pid);if(!p)return null;
   try{
    // A later process on the same PID.
    if(/^\d+$/.test(String(start||''))&&k.GetProcessTimes(p,created,other.subarray(0,1),other.subarray(1,2),other.subarray(2,3))&&!sameStart(String(created[0]),start))return null;
    let status;while((status=nt.NtQueryInformationProcess(p,HANDLE_INFORMATION,buf,buf.length,need))===LENGTH_MISMATCH&&buf.length<16*1024*1024)buf=new Uint8Array(buf.length*2);
    if(status)return null;
    // A count and a reserved word, then 40 bytes a handle: the handle at 0, its granted access at 24.
    const view=new DataView(buf.buffer),count=Number(view.getBigUint64(0,true)),out=[];
    for(let i=0;i<count;i++){
     const at=16+i*40;if((view.getUint32(at+24,true)&ACCESS_BITS)!==APPEND_ONLY)continue;
     if(!k.DuplicateHandle(p,view.getBigUint64(at,true),self,dup,0,0,SAME_ACCESS))continue;
     try{
      if(k.GetFileType(dup[0])!==FILE_TYPE_DISK)continue;
      const len=k.GetFinalPathNameByHandleW(dup[0],name,name.length,0);if(!len||len>=name.length)continue;
      const f=Buffer.from(name.buffer,0,len*2).toString('utf16le').replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\/,'');
      if(isTranscript(f))out.push(f);
     }finally{k.CloseHandle(dup[0]);}
    }
    return out;
   }finally{k.CloseHandle(p);}
  };
 }catch(e){console.error('OMP live: open files cannot be read:',e.message);}
 return win;
}
async function linuxFiles(pid){
 let fds;try{fds=await fs.readdir(`/proc/${pid}/fd`);}catch{return null;}
 const out=[];
 await Promise.all(fds.map(async fd=>{
  try{
   const f=await fs.readlink(`/proc/${pid}/fd/${fd}`);if(!isTranscript(f))return;
   const flags=parseInt(/^flags:\s*([0-7]+)/m.exec(await fs.readFile(`/proc/${pid}/fdinfo/${fd}`,'utf8'))?.[1]||'0',8);
   if((flags&O_ACCMODE)!==0&&flags&O_APPEND)out.push(f);
  }catch{}
 }));
 return out;
}
// One lsof for all of them: a p line per process, then an f, a (r, w or u) and n line per file. lsof exits with 1 when
// one of the processes is gone, with the others still listed.
function macFiles(pids){
 return new Promise(resolve=>execFile('lsof',['-w','-p',pids.join(','),'-Ffan'],{timeout:5000,maxBuffer:16*1024*1024,env:{...process.env,LC_ALL:'en_US.UTF-8'}},(e,out)=>{
  const map=new Map();let files=null,access='';
  for(const l of String(out||'').split('\n')){const v=l.slice(1);
   if(l[0]==='p'){files=[];map.set(Number(v),files);}
   else if(l[0]==='f')access='';
   else if(l[0]==='a')access=v.trim();
   else if(l[0]==='n'&&files&&(access==='w'||access==='u')&&isTranscript(v))files.push(v);}
  resolve(map);
 }));
}
// procs: [{pid, start}]. pid -> the transcripts it has open for writing; a pid that is missing could not be asked.
export async function openTranscripts(procs){
 const map=new Map();if(!procs.length)return map;
 if(process.platform==='win32'){const read=await windowsReader();if(read)for(const p of procs){const files=read(p);if(files)map.set(p.pid,files);}return map;}
 if(process.platform==='linux'){await Promise.all(procs.map(async p=>{const files=await linuxFiles(p.pid);if(files)map.set(p.pid,files);}));return map;}
 if(process.platform==='darwin')return macFiles(procs.map(p=>p.pid));
 return map;
}

// A single-use, short-lived subprotocol ticket keeps credentials out of URLs, logs and caches.
// Each subscriber advances only after its own write. A reconnect presents its last applied cursors.
import { createHash, randomBytes } from 'node:crypto';
import { sessionRoutes } from '../routes/sessions.mjs';
import { httpFailure } from './http-errors.mjs';
import { error } from '../core/util.mjs';

function frame(op,data=Buffer.alloc(0)){
 const n=data.length,h=Buffer.alloc(n<126?2:n<65536?4:10);
 h[0]=128|op;
 if(n<126)h[1]=n;
 else if(n<65536){h[1]=126;h.writeUInt16BE(n,2);}
 else{h[1]=127;h.writeBigUInt64BE(BigInt(n),2);}
 return Buffer.concat([h,data]);
}

// Client traffic is a small JSON subscription and control frames, never transcript bodies.
function receive(socket,head,subscribe){
 let buf=Buffer.alloc(0),parts=[],size=0;
 function read(chunk){
  buf=buf.length?Buffer.concat([buf,chunk]):chunk;
  while(buf.length>=2){
   const op=buf[0]&15,fin=!!(buf[0]&128);
   let n=buf[1]&127,p=2;
   if(buf[0]&112||!(buf[1]&128)||n===127||(op>=8&&(!fin||n>125)))return socket.destroy();
   if(n===126){if(buf.length<4)return;n=buf.readUInt16BE(2);p=4;}
   if(n+size>4096)return socket.destroy();
   if(buf.length<p+4+n)return;
   const data=Buffer.from(buf.subarray(p+4,p+4+n));
   for(let i=0;i<n;i++)data[i]^=buf[p+i%4];
   buf=buf.subarray(p+4+n);
   if(op===8)return socket.end(frame(8));
   if(op===9){socket.write(frame(10,data));continue;}
   if(op===10)continue;
   if(op!==(parts.length?0:1)||parts.length>=32)return socket.destroy();
   parts.push(data);size+=n;
   if(!fin)continue;
   try{subscribe(JSON.parse(Buffer.concat(parts).toString()));}
   catch{return socket.destroy();}
   parts=[];size=0;
  }
 }
 socket.on('data',read);
 if(head?.length)read(head);
}

const cursor=v=>v?.epoch?v.epoch+'.'+v.rev:'';
const changed=v=>v?.top||v?.order||v?.orderEdit||v?.messages||v?.changed?.length;
export function createStream(ctx){
 const tickets=new Map(),clients=new Set();
 const state=sessionRoutes(ctx)['GET /api/state'];
 function issueStreamTicket(req){
  for(const [id,t] of tickets)if(t.until<Date.now())tickets.delete(id);
  if(tickets.size>=512)throw error('Too many pending streams.',429);
  const id=randomBytes(24).toString('base64url');
  tickets.set(id,{device:req.device,peer:req.socket.remoteAddress,until:Date.now()+15000});
  return id;
 }
 let scheduled;
 function stateChanged(){
  if(scheduled||!clients.size)return;
  scheduled=setTimeout(()=>{scheduled=null;for(const refresh of clients)refresh();},80);
 }
 async function streamUpgrade(req,socket,head,srv){
  socket.on('error',()=>socket.destroy());
  try{
   await ctx.checkOrigin(req,srv);
   const proto=req.headers['sec-websocket-protocol']||'',key=req.headers['sec-websocket-key']||'';
   if(!/^omp\.v2\.[\w-]{32}$/.test(proto)||req.headers['sec-websocket-version']!=='13'||!/^websocket$/i.test(req.headers.upgrade)||!/^([A-Za-z0-9+/]{22})==$/.test(key))throw error('WebSocket required.',400);
   const id=proto.slice(7),ticket=tickets.get(id);tickets.delete(id);
   if(!ticket||ticket.peer!==req.socket.remoteAddress||ticket.until<Date.now()||!ctx.access.active(ticket.device))throw error('Invalid ticket.',401);
   if(ctx.closing)throw error('Closing.',503);
   const accept=createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
   socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${proto}\r\n\r\n`);
   ctx.access.watch(ticket.device,socket);
   let view,busy=false,pending=false,previous='',last=Date.now();
   async function refresh(){
    if(!view||socket.destroyed||ctx.closing)return;
    if(busy||socket.writableNeedDrain){pending=true;return;}
    busy=true;pending=false;
    try{
     const sub=view,url=new URL('http://localhost/api/state');
     for(const k of ['session','store','since','limit','od'])url.searchParams.set(k,sub[k]);
     let answer;
     await state({req,url,tagged:body=>{answer=JSON.parse(body);}});
     if(sub!==view||socket.destroyed)return;
     if(!ctx.access.active(ticket.device))return socket.destroy();
     const extra=JSON.stringify([answer.btw,answer.tx?.hasMore,answer.tx?.historyIncomplete]);
     if(!sub.force&&!changed(answer.sx)&&!changed(answer.tx)&&extra===previous)return;
     previous=extra;
     if(sub.force&&Number.isSafeInteger(sub.request))answer.request=sub.request;
     sub.force=false;
     socket.write(frame(1,Buffer.from(JSON.stringify(answer))));
     sub.store=cursor(answer.sx);sub.since=cursor(answer.tx);
    }catch(e){httpFailure(e);socket.destroy();}
    finally{busy=false;if(pending&&!socket.destroyed)setImmediate(refresh);}
   }
   // Background file changes and new terminal turns have no companion save event.
   const timer=setInterval(()=>{
    if(Date.now()-last>45000)return socket.destroy();
    if(!socket.writableNeedDrain)socket.write(frame(9));
    void refresh();
   },5000);
   timer.unref();
   clients.add(refresh);
   socket.on('data',()=>{last=Date.now();});
   socket.on('drain',()=>{if(pending)void refresh();});
   socket.once('close',()=>{clients.delete(refresh);clearInterval(timer);});
   receive(socket,head,m=>{
    if(typeof m?.session!=='string'||m.session.length>256)throw error('Invalid session.');
    view={session:m.session,store:String(m.store||''),since:String(m.since||''),limit:Math.max(1,Math.min(200,Number(m.limit)||80)),od:1,force:true,request:m.request};
    void refresh();
   });
  }catch(e){const {status}=httpFailure(e);socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`);}
 }
 return {streamUpgrade,issueStreamTicket,stateChanged};
}

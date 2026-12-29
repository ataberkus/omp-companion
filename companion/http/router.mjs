// HTTP API dispatch: Host/Origin and token checks, CORS, gzip, the JSON body, then the route tables in routes/.
import { sendsWork } from '../usage/budget.mjs';
import { httpFailure } from './http-errors.mjs';
import { protocol, protocolRoutes, failureCode } from '../core/protocol.mjs';
import { gzip } from 'node:zlib';
import { error } from '../core/util.mjs';
import { acceptsGzip, varyEncoding, tagMatches } from './compress.mjs';
import { searchMessageRoutes } from '../routes/search-messages.mjs';
import { crossEngineRoutes } from '../routes/cross-engine.mjs';
import { sessionRoutes } from '../routes/sessions.mjs';
import { historyRoutes } from '../routes/history.mjs';
import { workspaceRoutes } from '../routes/workspace.mjs';
import { settingsRoutes } from '../routes/settings.mjs';
import { toolRoutes } from '../routes/tools.mjs';
import { systemRoutes } from '../routes/system.mjs';
import { claudeRoutes } from '../routes/claude.mjs';
import { agyRoutes } from '../routes/agy.mjs';
import { codexRoutes } from '../routes/codex.mjs';
import { storeFile, storeVideo } from '../media/videos.mjs';
export function createRouter(ctx){
 const {serveStatic,checkOrigin,digest,access}=ctx;
 const routes={...protocolRoutes(ctx),...ctx.turnRoutes,...crossEngineRoutes(ctx),...ctx.automations.routes,...ctx.budget.routes,...ctx.webPushRoutes,...searchMessageRoutes(ctx),...ctx.worktreeRoutes,...access.routes,...sessionRoutes(ctx),...historyRoutes(ctx),...workspaceRoutes(ctx),...settingsRoutes(ctx),...toolRoutes(ctx),...systemRoutes(ctx),...claudeRoutes(ctx),...agyRoutes(ctx),...codexRoutes(ctx)};
 async function onRequest(req,res,srv){
 // Big JSON (the viewed session's messages, transcripts, settings) goes out gzipped when the client accepts it; zlib runs off the event loop.
 // Level 2 under Bun (the desktop app's runtime), 1 under Node: Bun's level 1 made bodies 28-45% larger than Node's (a
 // 2.7 MB first poll: 1095 vs 853 KB), and its level 2 matches Node's 1 for less CPU. Loopback replies are compressed
 // too: tailscale serve, SSH tunnels and reverse proxies all arrive from 127.0.0.1. The desktop window itself (loopback,
 // Host 127.0.0.1 or localhost, nothing forwarded) keeps level 1: bytes cost it nothing, and level 2 took ~10 ms longer.
 const local=/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host||'')&&/^(::ffff:)?127\.|^::1$/.test(req.socket?.remoteAddress||'')&&!req.headers['x-forwarded-for']&&!req.headers.forwarded;
 // q=0 refuses gzip (compress.mjs). Bodies big enough to compress say they vary by Accept-Encoding, so a cache or proxy
 // between (tailscale serve, a reverse proxy) never hands a gzipped reply to a client that refused it.
 const gzipOk=acceptsGzip(req.headers['accept-encoding']),zipped=body=>body.length>=1024;
 const send=(status,headers,body)=>{if(!zipped(body)){res.writeHead(status,headers);res.end(body);return;}headers={...headers,Vary:varyEncoding(res)};if(!gzipOk){res.writeHead(status,headers);res.end(body);return;}gzip(body,{level:process.versions.bun&&!local?2:1},(e,z)=>{if(res.headersSent)return;res.writeHead(status,e?headers:{...headers,'Content-Encoding':'gzip'});res.end(e?body:z);});};
 const json=(value,status=200)=>{req.auditResult?.(value);send(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'},JSON.stringify(value));};
 // Polled JSON with an ETag: unchanged, a bodiless 304. Each encoding has its own validator, as for static files: the
 // gzipped reply's tag is derived from the plain one, so a tag kept from one encoding never validates the other.
 const tagged=body=>{const plain=`"${digest(body)}"`,tag=zipped(body)&&gzipOk?`"${digest(plain+'gzip')}"`:plain,vary=zipped(body)?{Vary:varyEncoding(res)}:{};
  if(tagMatches(req.headers['if-none-match'],tag)){res.writeHead(304,{ETag:tag,'Cache-Control':'no-store',...vary});res.end();return;}
  send(200,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',ETag:tag},body);};
  try{
   res.setHeader('X-OMP-Protocol',String(protocol.version));
   res.setHeader('X-OMP-Capabilities',protocol.capabilities.join(','));
   const {origin,host}=await checkOrigin(req,srv),port=srv.address()?.port;
   if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type, X-OMP-Protocol, X-OMP-Capabilities, X-OMP-Budget, If-None-Match');res.setHeader('Access-Control-Expose-Headers','X-OMP-Protocol, X-OMP-Capabilities, X-OMP-Role, ETag');res.setHeader('Access-Control-Allow-Private-Network','true');}
   if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
   const url=new URL(req.url,`http://127.0.0.1:${port}`);
   if(!url.pathname.startsWith('/api/')){await serveStatic({req,res,url,host});return;}
   const hook=/^\/api\/hooks\/([0-9a-f-]{36})$/.exec(url.pathname);
   if(hook){json(await ctx.automations.webhook(req,hook[1]),202);return;}
   await access.authenticate(req,url,res,routes);
   if(!access.active(req.device))throw error('This device was revoked.',401);
   if(req.method==='GET'&&/^\/api\/sessions\/[^/]+\/messages$/.test(url.pathname)){await routes['GET /api/sessions/:id/messages']({req,res,url,json});return;}
   if(req.method==='GET'&&routes['GET '+url.pathname]){await routes['GET '+url.pathname]({req,res,url,send,json,tagged});return;}
   if(req.method!=='POST')throw error('Route not found.',404);
   // A video or other raw upload goes up as its raw bytes (?name= its file name), streamed to disk: no JSON, no 48 MB cap (videos.mjs).
   if(url.pathname==='/api/video'){json(await storeVideo(ctx.dataDir,req,url.searchParams.get('name')||''));return;}
   if(url.pathname==='/api/upload'){json(await storeFile(ctx.dataDir,req,url.searchParams.get('name')||''));return;}
   if(!String(req.headers['content-type']).startsWith('application/json'))throw error('JSON body required.',415);
  const cap=url.pathname==='/api/quick-start'||url.pathname==='/api/omp-sessions/resume'||url.pathname==='/api/claude-sessions/resume'||url.pathname==='/api/agy-sessions/resume'||url.pathname==='/api/codex-sessions/resume'||url.pathname==='/api/enhance'||url.pathname==='/api/draft'||/^\/api\/sessions\/[^/]+\/command$/.test(url.pathname)?48*1024*1024:256*1024;
   const buffers=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>cap)throw error(cap>256*1024?'This message is too large to upload: text and images together must stay under 48 MB. Remove some images and try again.':'Request body too large.',413);buffers.push(chunk);}let body;try{body=JSON.parse(Buffer.concat(buffers).toString());}catch{throw error('Invalid JSON.');}
   if(!body||typeof body!=='object'||Array.isArray(body))throw error('JSON object required.');
   if(!access.active(req.device))throw error('This device was revoked.',401);
   req.auditBody(body);
   const route=routes['POST '+url.pathname]??(/^\/api\/sessions\/[^/]+\/command$/.test(url.pathname)?routes['POST /api/sessions/:id/command']:undefined);
   // Sessions are being handed to the next companion: a change made now would be lost.
   if(ctx.handingOver)throw error('The companion is restarting. Try again in a few seconds.',503);
   // Runners in the session host see the change (auto-approve, a model, launch options) at once.
   // Refuse before creating a session, admitting a prompt or starting any work.
   if(route&&sendsWork(url.pathname,body)&&ctx.budget.blocked()&&req.headers['x-omp-budget']!=='confirm')throw error('Spending limit reached or spend unavailable. Send this request anyway?',402);
   if(route){try{await route({req,res,url,body,send,json,tagged});}finally{if(ctx.hosts)for(const r of ctx.runners.values())r.sync?.();}return;}
   throw error('Route not found.',404);
  }catch(e){
   const {status,message}=httpFailure(e);
   if(res.headersSent){res.destroy();return;}
   if(!res.destroyed)json({error:message,code:failureCode(status)},status);
  }
}
 return {onRequest};
}

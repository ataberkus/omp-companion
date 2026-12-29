// HTTP routes for this PC: screen sharing status and tickets, shutdown, automatic shutdown and restart, Apple push registration.
import { randomBytes } from 'node:crypto';
import * as os from 'node:os';
import { tailnetAddress } from '../http/network.mjs';
import { now, error } from '../core/util.mjs';
const NO_RESTART='Restart works when the companion runs from start.bat or the desktop app, which start it again. Stop it and start it yourself.';
export function systemRoutes(ctx){
 const {options,canRestart,autoShutdown,autoShutdownView,checkAutoShutdown,autoRestart,autoRestartView,checkAutoRestart,screenSupported,screenTickets,screenOff,shutdownPc,prepareRestart,instance,appVersion,push}=ctx;
 return {
   // A dashboard waiting out a restart or an app update polls this instead of the whole state: the instance id changes
   // with a new companion, and appVersion says whether an update changed the version.
   'GET /api/instance':async({json})=>{json({instance,appVersion});return;},
   'GET /api/tailscale':async({req,json})=>{
    const ts=ctx.tailscaleLookup?await ctx.tailscaleLookup():null;
    const port=req.socket?.localPort||null;
    const ifaces=(options.networkInterfaces||os.networkInterfaces)();
    const ipv4s=[],ipv6s=[],lan=[];
    for(const list of Object.values(ifaces))for(const n of list||[]){
     if(!n||n.internal)continue;
     if(tailnetAddress(n.address)){if(n.family==='IPv6'||n.family===6)ipv6s.push(n.address);else ipv4s.push(n.address);}
     else if((n.family==='IPv4'||n.family===4)&&!lan.includes(n.address))lan.push(n.address);
    }
    for(const ip of ts?.ips||[]){if(ip.includes(':')){if(!ipv6s.includes(ip))ipv6s.push(ip);}else if(!ipv4s.includes(ip))ipv4s.push(ip);}
    const tailnetUrls=[];
    if(ts?.name&&port)tailnetUrls.push(`http://${ts.name}:${port}`);
    for(const ip of ipv4s)if(port)tailnetUrls.push(`http://${ip}:${port}`);
    for(const ip of ipv6s)if(port)tailnetUrls.push(`http://[${ip}]:${port}`);
    json({port,host:req.headers.host||'',tailscale:ts,tailnetUrls,lanUrls:port?lan.map(ip=>`http://${ip}:${port}`):[]});return;
   },
   'GET /api/screen':async({json})=>{json({supported:screenSupported,enabled:ctx.screenOn,desktop:Boolean(options.desktop),viewer:ctx.viewer&&{address:ctx.viewer.address,since:ctx.viewer.since,input:{...ctx.viewer.input}}});return;},
   'POST /api/screen/ticket':async({req,json})=>{
    if(!screenSupported)throw error('Screen sharing works when the companion runs on Windows.',409);
    if(!ctx.screenOn)throw screenOff();
    for(const [k,t] of screenTickets)if(t.expires<Date.now())screenTickets.delete(k);
    if(screenTickets.size>=20)throw error('Too many screen requests. Try again in a minute.',429);
    const ticket=randomBytes(32).toString('hex');screenTickets.set(ticket,{device:req.device,expires:Date.now()+30000,address:req.socket.remoteAddress});json({ticket});return;
   },
   // Pauses and saves sessions first, like a quit: the OS may kill this process before any signal handler runs.
   // If the OS refuses, the panel keeps working and the paused sessions can be continued.
   'POST /api/shutdown':async({json})=>{await shutdownPc();json({ok:true});return;},
   // Arms or cancels "Shut down PC when all work is done"; arming while nothing is working shuts down right away.
   'POST /api/shutdown/auto':async({body,json})=>{
    if(typeof body.on!=='boolean')throw error('Choose on or off.');
    if(autoShutdown.firing&&!body.on)throw error('The PC is already shutting down.',409);
    if(body.on&&autoRestart.firing)throw error('The companion is restarting.',409);
    if(body.on)Object.assign(autoRestart,{on:false,since:null});
    if(body.on&&!autoShutdown.on)Object.assign(autoShutdown,{on:true,since:now(),error:null});else if(!body.on)Object.assign(autoShutdown,{on:false,since:null});
    checkAutoShutdown();json(autoShutdownView());return;
   },
   // The dashboard's ⋯ menu (also on a phone): the desktop app checks for a newer release and, when there is one,
   // downloads, installs and restarts into it without asking. options.appUpdate is the shell's channel; the companion
   // started by start.bat has none. The reply says what the shell found, before the app restarts.
   'POST /api/app-update':async({json})=>{
    if(!options.appUpdate)throw error('App updates install from the OMP Control Room app, which restarts into the new version. Open the dashboard in the app, or install a newer version by hand.',409);
    json(await options.appUpdate().catch(e=>{throw e.status?e:error(e.message,500);}));return;
   },
   // options.restart (start.bat's loop, see the entry point below, or the desktop app's host) prepares the relaunch and returns the step that stops
   // this process; it runs once the reply is sent. Sessions are paused and saved first, as on quit; the IDs of those that
   // were working go to options.restart, so the next companion resumes them.
   'POST /api/restart':async({res,json})=>{
    if(!options.restart)throw error(NO_RESTART,409);
    const relaunch=await prepareRestart();json({ok:true});if(relaunch)res.once('finish',()=>void relaunch());return;
   },
   // Keep sessions running while the companion restarts (session-handover.mjs). Turned on, it holds from the next start of
   // the companion on: sessions already running live inside this one.
   'POST /api/session-host':async({body,json})=>{
    if(typeof body.on!=='boolean')throw error('Choose on or off.');
    if(!ctx.sessionHostView())throw error('This companion cannot keep sessions running through a restart.',409);
    ctx.store.sessionHost=body.on;
    await ctx.persist([]);json(ctx.sessionHostView());return;
   },
   // Arms or cancels "Restart companion when all work is done". It and the automatic shutdown replace each other.
   'POST /api/restart/auto':async({body,json})=>{
    if(typeof body.on!=='boolean')throw error('Choose on or off.');
    if(!canRestart)throw error(NO_RESTART,409);
    if(autoShutdown.firing)throw error('The PC is already shutting down.',409);
    if(autoRestart.firing&&!body.on)throw error('The companion is already restarting.',409);
    if(body.on)Object.assign(autoShutdown,{on:false,since:null});
    if(body.on&&!autoRestart.on)Object.assign(autoRestart,{on:true,since:now(),error:null});else if(!body.on)Object.assign(autoRestart,{on:false,since:null});
    checkAutoRestart();json(autoRestartView());return;
   },
   // The iPhone app registers its APNs device token here (push.mjs): {token, environment, hostRef, redact, name}, or
   // {token, remove:true} to stop. configured says whether this companion has an APNs key and can push at all.
   'POST /api/push/register':async({req,body,json})=>{json(await push.register(body,req.device.id));return;},
 };
}

// OMP Control Room companion: the entry point (`node companion/server.mjs`, `bun companion/server.mjs`, start.bat)
// and createCompanion(), which wires the modules beside this file into one companion per call. The domain code
// lives in those modules; this file keeps the public API (createCompanion, internals and the helpers re-exported below).
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { ompHost } from './omp/omp.mjs';
import { exec, syncFile } from './core/util.mjs';
import { createToolImages } from './media/images.mjs';
import { todoPhases } from './sessions/session-views.mjs';
import { treeView } from './sessions/transcript.mjs';
import { addInstallDirs, shutdownCommand, restartHandoff, editorUrl } from './core/system.mjs';
import { gitDiffFiles } from './workspaces/git.mjs';
import { launchOptions, launchArgs, agySessionArgs, AGY_PROMPT, AGY_TOOLS, claudeSessionArgs, claudePermissionMode, CLAUDE_MODEL_RE, CLAUDE_PERMISSION_MODES } from './sessions/launch.mjs';
import { ENHANCE_OVERLAY, ENHANCE_SYSTEM, ENHANCE_GUARD, ENHANCE_CLAUDE_GUARD, ENHANCE_MODES } from './enhance/enhance-prompts.mjs';
import { createEnhance, claudeEnhanceSelector, enhanceModel, enhanceArgs, enhanceInput, stepLabel, cleanEnhanced, ENHANCE_TIMEOUT_MS } from './enhance/enhance.mjs';
import { createScreen, screenCommands } from './media/screen.mjs';
import { createOriginCheck, tailnetAddress, tailscaleKeeper, tailscaleSelf, portBusy } from './http/network.mjs';
import { updateOmp, installOmp, defaultDataDir, startupUpdate } from './omp/update.mjs';
import { createCliJobs } from './cli/cli-tools.mjs';
import { createWorkspaces } from './workspaces/workspaces.mjs';
import { createWorktreeSetup } from './workspaces/worktree-setup.mjs';
import { createMessageSearch } from './sessions/message-search.mjs';
import { createAutomations } from './automations/automations.mjs';
import { createCrossEngine } from './sessions/cross-engine.mjs';
import { createBudget } from './usage/budget.mjs';
import { createWebPush } from './notifications/web-push.mjs';
import { createTurns } from './sessions/turns.mjs';
import { createStorage } from './storage/storage.mjs';
import { openStore } from './storage/store.mjs';
import { createDrafts } from './storage/drafts.mjs';
import { createPush } from './notifications/push.mjs';
import { createMessages } from './core/messages.mjs';
import { createSlashCommands } from './omp/slash-commands.mjs';
import { createAccounts } from './omp/accounts.mjs';
import { createRateLimit } from './http/rate-limit.mjs';
import { createSchedule } from './automations/schedule.mjs';
import { createRunner } from './sessions/runner.mjs';
import { createSessionCommand } from './sessions/session-command.mjs';
import { createSettings } from './storage/settings.mjs';
import { createPlugins } from './omp/plugins.mjs';
import { createSync } from './sessions/sync.mjs';
import { createHistory } from './sessions/history.mjs';
import { createClaudeHistory } from './claude/claude-history.mjs';
import { createClaudeLive } from './claude/claude-live.mjs';
import { createAgyHistory } from './antigravity/agy-history.mjs';
import { createAgyLive } from './antigravity/agy-live.mjs';
import { openAgyInPanel } from './routes/agy.mjs';
import { createCodexHistory } from './codex/codex-history.mjs';
import { createCodexLive } from './codex/codex-live.mjs';
import { openCodexInPanel } from './routes/codex.mjs';
import { stopCodexUtility } from './codex/codex-cli.mjs';
import { createOmpLive } from './omp/omp-live.mjs';
import { createSpend } from './usage/spend.mjs';
import { busySessions, createLifecycle } from './sessions/lifecycle.mjs';
import { createHandover, openSessionHost } from './session-host/session-handover.mjs';
import { createStatic } from './routes/static.mjs';
import { createAccess } from './http/access.mjs';
import { createStream } from './http/stream.mjs';
import { createRouter } from './http/router.mjs';
export { addInstallDirs, busySessions, installOmp, portBusy, startupUpdate, tailnetAddress, tailscaleKeeper, tailscaleSelf, updateOmp };
addInstallDirs();
// Pure helpers, exported for tests.
export const internals={launchOptions,launchArgs,agySessionArgs,AGY_PROMPT,AGY_TOOLS,claudeSessionArgs,claudePermissionMode,CLAUDE_MODEL_RE,CLAUDE_PERMISSION_MODES,treeView,todoPhases,claudeEnhanceSelector,enhanceModel,enhanceArgs,enhanceInput,stepLabel,cleanEnhanced,ENHANCE_TIMEOUT_MS,ENHANCE_OVERLAY,ENHANCE_SYSTEM,ENHANCE_GUARD,ENHANCE_MODES,gitDiffFiles,editorUrl,shutdownCommand,restartHandoff,screenCommands};
// options.onStage(name): each startup step as it begins (files, sessions, setup, cleanup, save), for the desktop host's
// startup progress. options.deferStart: the caller runs start() once it listens (the desktop host after ready, the server
// entry below); otherwise createCompanion runs it before it resolves. start() is everything that may load OMP's SDK
// (warming it, resuming sessions, an automatic resume that is due, the live watchers' lease probe): none of that holds
// up the dashboard.
export async function createCompanion(options={}){
 const stage=name=>options.onStage?.(name);
 // OMP_WEB_PASSWORD: a password you choose becomes the connection token, so the same Bearer check enforces it. It is never served in the page.
 const password=options.password??process.env.OMP_WEB_PASSWORD??'';
 if(password&&!/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(password))throw new Error('OMP_WEB_PASSWORD must be printable ASCII without leading or trailing spaces (browsers cannot send other characters in the Authorization header).');
 // The workspace lock must be held when migrating a shared token.
 let token;
 // OMP_WEB_NO_TOKEN=1 embeds the token in the served page: any device that can reach the port gets full control. A password turns it off.
 const exposeToken=!password&&(options.exposeToken??process.env.OMP_WEB_NO_TOKEN==='1');
 // OMP_WEB_PUBLIC_HOSTS: extra host names (a Tailscale MagicDNS name, say) accepted in Host and Origin by exact match on the port.
 const publicHosts=(options.publicHosts||String(process.env.OMP_WEB_PUBLIC_HOSTS||'').split(',')).map(h=>h.trim().toLowerCase()).filter(Boolean);
 for(const h of publicHosts)if(!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(h))throw new Error(`OMP_WEB_PUBLIC_HOSTS: "${h}" is not a host name (give names like pc.tailnet.ts.net, without scheme or port).`);
 const dataDir=options.dataDir||defaultDataDir();
 // OMP_BIN may point at the native executable or a source checkout's cli.ts. Sessions run OMP in-process (its SDK: the
 // checkout's, else the newest SDK copy startupUpdate installed in dataDir, else the bundled @oh-my-pi/pi-coding-agent);
 // the CLI still runs updates, usage, enhance and the Tools page.
 const ompEntry=options.ompCommand||process.env.OMP_BIN||'omp',ompSource=/\.ts$/i.test(ompEntry);
 const ompExecutable=ompSource?'bun':ompEntry,ompPrefix=ompSource?[path.resolve(ompEntry)]:[];
 const execOmp=(args,opts)=>exec(ompExecutable,[...ompPrefix,...args],opts);
 const omp=options.omp||ompHost(ompEntry,{dataDir});
 stage('files');
 await fs.mkdir(dataDir,{recursive:true,mode:0o700});
 // One system prompt file per Enhance mode and tests/smoke setting, plus videoReview for the mode it changes (video);
 // enhance-system.md is `full` with all off.
 const enhanceOverlay=path.join(dataDir,'enhance-overlay.yml'),enhanceGuard=path.join(dataDir,'enhance-guard.mjs'),enhanceClaudeGuard=path.join(dataDir,'enhance-claude-guard.mjs');
 const enhanceSystemFile=(m,{tests=false,smoke=false,videoReview=false}={})=>path.join(dataDir,`enhance-system${m==='full'?'':`-${m}`}${tests?'-tests':''}${smoke?'-smoke':''}${videoReview&&ENHANCE_MODES[m].videoReview?'-review':''}.md`);
 await syncFile(enhanceOverlay,ENHANCE_OVERLAY);await syncFile(enhanceGuard,ENHANCE_GUARD);await syncFile(enhanceClaudeGuard,ENHANCE_CLAUDE_GUARD);
 for(const m of Object.keys(ENHANCE_MODES))for(const tests of [false,true])for(const smoke of [false,true])for(const videoReview of ENHANCE_MODES[m].videoReview?[false,true]:[false])
  await syncFile(enhanceSystemFile(m,{tests,smoke,videoReview}),ENHANCE_MODES[m].system({tests,smoke,videoReview}));
 // Retired modes no longer need generated system prompts. Only remove the variants we wrote.
 await fs.rm(path.join(dataDir,'enhance-system-notest.md'),{force:true});
 for(const m of ['design','game'])for(const tests of [false,true])for(const smoke of [false,true])
  await fs.rm(enhanceSystemFile(m,{tests,smoke}),{force:true});
 // Shared state of this companion. Each module below adds its functions (and getters for state it owns); a module
 // calls one created after it through ctx. Kept per companion: tests run several in one process.
 // tailnetToken: what the page gets over Tailscale instead of a login; it is accepted only from there, so the password or
 // token itself is never in a page.
 const ctx={options,password,token,exposeToken,tailnetToken:randomBytes(32).toString('hex'),publicHosts,dataDir,ompEntry,ompSource,ompExecutable,ompPrefix,execOmp,omp,enhanceOverlay,enhanceSystemFile,enhanceGuard,enhanceClaudeGuard};
 const use=api=>Object.defineProperties(ctx,Object.getOwnPropertyDescriptors(api));
 stage('sessions');
 use(await openStore(ctx));
 try{ctx.access=await createAccess(ctx);token=ctx.token;}
 catch(e){ctx.closeStore();throw e;}
 use(createWebPush(ctx));
 use(await createDrafts(ctx));
 use(await createPush(ctx));
 ctx.canRestart=typeof options.restart==='function';
 await openSessionHost(ctx);
 const allowedOrigins=new Set(options.allowedOrigins||String(process.env.OMP_ALLOWED_ORIGINS||'').split(',').filter(Boolean));
 const runners=new Map();const launches=new Map();const locks=new Map();ctx.closing=false;ctx.pausing=0;
 // A new id per process: a dashboard that asked for a restart knows the new companion answers once this changes.
 const instance=randomUUID(),canRestart=ctx.canRestart,canAppUpdate=typeof options.appUpdate==='function';
 // Only the current thought is live; completed messages remain in OMP's transcript.
 const subagentThoughts=new Map();
 const tailscaleLookup=()=>((options.tailscale||tailscaleSelf)().catch(()=>null));
 Object.assign(ctx,{allowedOrigins,runners,launches,locks,instance,canRestart,canAppUpdate,appVersion:options.appVersion||'',subagentThoughts,tailscaleLookup});
 stage('setup');
 use(createToolImages(ctx));
 use(createMessages(ctx));
 use(createSlashCommands(ctx));
 use(createAccounts(ctx));
 use(createRateLimit(ctx));
 use(createSchedule(ctx));
 use(createTurns(ctx));
 use(createRunner(ctx));
 use(createSessionCommand(ctx));
 use(createSettings(ctx));
 use(createPlugins(ctx));
 use(createEnhance(ctx));
 use(createWorkspaces(ctx));
 use(createWorktreeSetup(ctx));
 use(createStorage(ctx));
 use(createSync(ctx));
 use(createHistory(ctx));
use(createClaudeHistory(ctx));
use(createClaudeLive(ctx));use(createOmpLive(ctx));
use(createAgyHistory(ctx));
use(createAgyLive(ctx));
ctx.openAgyInPanel=(id,opts)=>openAgyInPanel(ctx,id,opts);
use(createCodexHistory(ctx));
use(createCodexLive(ctx));
ctx.openCodexInPanel=(id,opts)=>openCodexInPanel(ctx,id,opts);
use(createSpend(ctx));
 use(createCliJobs(ctx));
 use(createOriginCheck(ctx));
 use(createScreen(ctx));
 use(createStatic(ctx));
 use(createLifecycle(ctx));
 use(createHandover(ctx));
 use(createStream(ctx));
 ctx.budget=createBudget(ctx);
 ctx.crossEngine=createCrossEngine(ctx);
 ctx.automations=createAutomations(ctx);
 ctx.messageSearch=createMessageSearch(ctx);
 use(createRouter(ctx));
 const {store,persist,saveNow,commandProbes,armResume,resumeAfterRestart,restartWhenIdle,cliProcs,stopAllEnhance,refreshTimer,accountTimer,setScreen,dropViewer,onRequest,pauseSessions,onUpgrade}=ctx;
 // serve(): one more listener for this companion (the desktop app's tailnet address), sharing its sessions, token and screen;
 // Host/Origin follow the address each listener is bound to. close() closes every one.
 // Each listener tracks every socket it accepted, upgraded ones included: closeAllConnections() skips a socket handed to
 // 'upgrade', so a refused screen WebSocket whose phone went offline (no FIN ever comes) kept server.close() waiting forever.
 const servers=new Set(),sockets=new WeakMap();
 const serve=()=>{const srv=createServer((req,res)=>onRequest(req,res,srv)),open=new Set();sockets.set(srv,open);srv.on('connection',s=>{open.add(s);s.once('close',()=>open.delete(s));});srv.on('upgrade',(req,socket,head)=>req.url==='/api/stream'?ctx.streamUpgrade(req,socket,head,srv):onUpgrade(req,socket,head,srv));servers.add(srv);return srv;};
 const server=serve();
 // closeServer(srv): stops one listener and ends all its connections; resolves once it is closed (at once if it was not listening).
 // HTTP connections go at once (closeAllConnections). An upgraded one (the screen viewer's close frame may still be on its
 // way) is ended and destroyed once that is flushed, at the latest after 2 s, the same limit as the screen's own close.
 // unserve(srv): the same for a listener the desktop host replaces, which also leaves close()'s set.
 const endSocket=s=>{if(s.destroyed)return;if(s.writableFinished)return void s.destroy();s.once('finish',()=>s.destroy());if(!s.writableEnded)s.end();setTimeout(()=>s.destroy(),2000).unref();};
 const closeServer=srv=>new Promise(r=>{if(srv.listening)srv.close(()=>r());else r();srv.closeAllConnections();for(const s of sockets.get(srv)||[])endSocket(s);});
 const unserve=srv=>{servers.delete(srv);return closeServer(srv);};
 // The screen viewer goes first. Resolves with the IDs of the visible sessions it paused (pauseSessions): the desktop app's
 // update quit hands them to the new version to resume. onProgress: see pauseSessions.
 let closing;
 const close=(onProgress,{update=false,canDetach=true}={})=>closing??=(async()=>{
  // Continue accepting agent events through the detach barrier. The host buffers all later events.
  let handed=!!ctx.handingOver;
  // canDetach may be a question for the shell, asked once the spare worker is gone: it can be running from the app's own files.
  if(update&&ctx.keepsSessions()&&!handed){
   try{await ctx.hosts.releaseSpare();if(typeof canDetach==='function'?await canDetach():canDetach){await ctx.detachSessions();handed=true;onProgress?.({done:1,total:1});}}
   catch{console.error('Live update handoff failed. Working sessions will pause and resume after the update.');}
  }
  ctx.closing=true;
  ctx.messageSearch.close();
  await ctx.automations.close();
  await ctx.budget.close();
  await ctx.closeSetups();
  await ctx.migrate();
  ctx.claudeLive.stop();ctx.agyLive.stop();ctx.codexLive.stop();stopCodexUtility();ctx.ompLive.stop();
  clearInterval(refreshTimer);clearTimeout(accountTimer);dropViewer(1001,'The companion is closing.');
  for(const c of cliProcs.values())c.kill();
  clearTimeout(ctx.saveTimer);
  const enhanceStops=stopAllEnhance(),probeStops=[...commandProbes].map(r=>r.kill());
  const sessionStops=handed?Promise.resolve([]):pauseSessions(onProgress);
  try{
   await Promise.all([...servers].map(closeServer));
   const paused=await sessionStops;
   await Promise.all(probeStops);await enhanceStops;await ctx.branchRun;await ctx.storageRun;await ctx.flushHeads(true);
   return paused;
  }finally{
   await ctx.hosts?.shutdown();
   await ctx.closeTurns(handed);
   await ctx.flushSpend();
   await saveNow();
   // Flushed to disk without holding the thread, so closing the store has little left to write.
   await ctx.checkpoint();
  }
 })().finally(ctx.closeStore);
 // Folder copies the companion was making when it stopped: unfinished, so removed (workspaces.mjs recoverCopies).
 stage('cleanup');
 await ctx.recoverCopies().catch(e=>console.error('Folder copy cleanup failed:',e.message));
 stage('save');
 // Before the first save, which would write them down as paused.
 const interrupted=await ctx.attachSessions();
 await persist();
 for(const s of ctx.damaged)void ctx.lock(s.id,()=>ctx.restoreTranscript(s)).catch(e=>console.error(`Session ${s.id} was not restored from OMP's file:`,e.message));
 let started;
 const start=()=>started??=(async()=>{
  // Loads OMP ahead of the first session so opening one does not pay for the import (its files are read ahead first).
  await ctx.budget.start();
  if(ctx.closing)return;
  // Without its index only search fails; sessions still load, resume and send.
  try{ctx.messageSearch.start();}catch(e){console.error('Message search could not start:',e.message);}
  void ctx.migrate().catch(e=>console.error("Migration stopped:",e.code||"unavailable"));
  if(!ctx.hosts || !options.omp)ctx.omp.warm?.();
  // Draft sessions (Enhance on New session) stay: their text, attachments and enhance result are in the companion's
  // drafts (drafts.mjs), and only a send or an explicit discard ends one. One a crash cut off mid first send (its
  // transcript has the prompt) is no draft any more; one discarded whose worktree or folder copy Windows still held
  // (hidden, `discarding`) has its removal finished.
  for(const s of store.sessions.filter(x=>x.draft)){if(ctx.closing)return;await (s.discarding?ctx.discardDraft(s):ctx.draftSent(s)).catch(e=>console.error('Draft check failed:',e.message));}
  if(ctx.closing)return;
  // Worktrees and folder copies of deleted sessions that Windows still held when the last run stopped (workspaces.mjs
  // deleteWorktree): removed in the background from now on.
  ctx.retryRemovals(true);
  // An automatic resume (rate limit, lost connection) saved before a restart: re-armed; one already due fires right away.
  for(const s of store.sessions)if(s.rateLimitResume||s.connectionResume)armResume(s);
  // Prompts scheduled in a session no OMP runs for now: shown, and sent when due.
  for(const s of store.sessions)if(s.scheduled){ctx.showSchedule(s);ctx.armSchedule(s);}
  // Claude Code sessions open in a terminal (claude-live.mjs): watched from now on, stopped by close().
 ctx.automations.start();
 ctx.claudeLive.start();ctx.agyLive.start();ctx.codexLive.start();ctx.ompLive.start();
  // Sessions that were working when the last companion restarted or the desktop app updated (options.resume, from the restart
  // or update note) carry on; an automatic resume is re-armed above instead. Normal starts, quits and crash recovery pass none, so they stay paused.
  {const resume=new Set([...(Array.isArray(options.resume)?options.resume:[]),...interrupted]);
   for(const s of store.sessions)if(resume.has(s.id)&&s.status==='paused'&&!s.hidden&&!s.rateLimitResume&&!s.connectionResume)void resumeAfterRestart(s).catch(e=>console.error('Automatic resume failed:',e.message));}
 })();
 if(!options.deferStart)await start();
// closeScreen: the desktop host rebinds a listener (LAN toggle, tailnet), and a device that lost access must not keep watching; the viewer reconnects if still allowed.
// flush: runs any batched save now and resolves once everything changed so far is on disk.
return {migrate:ctx.migrate,server,serve,closeServer,unserve,store,token,password:Boolean(password),start,close,flush:saveNow,setScreen,restartWhenIdle,closeScreen:()=>dropViewer(1001,'The companion changed its network access.')};
}
const mainEntry=process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url);
// Sessions run OMP's SDK, which needs Bun: started by Node, the companion runs itself under Bun with the same arguments
// and passes Bun's exit code on (start.bat's restart code included). Ctrl+C reaches both; the child does the shutdown.
if(mainEntry&&!process.versions.bun){
 const child=spawn('bun',[fileURLToPath(import.meta.url),...process.argv.slice(2)],{stdio:'inherit'});
 process.on('SIGINT',()=>{});process.on('SIGTERM',()=>child.kill('SIGTERM'));
 child.on('error',e=>{console.error(e.code==='ENOENT'?'\nThe companion needs Bun to run OMP sessions, and bun was not found on PATH. Install it from https://bun.sh and try again.\n':`\nCould not start Bun: ${e.message}\n`);process.exit(1);});
 child.on('exit',(code,signal)=>process.exit(code??(signal?1:0)));
}
if(mainEntry&&process.versions.bun){
 const port=Number(process.env.OMP_WEB_PORT||4545);const host=process.env.OMP_WEB_HOST||'127.0.0.1';const wild=host==='0.0.0.0'||host==='::';
 const inUse=`\nPort ${port} is already in use: the companion is probably already running at http://127.0.0.1:${port}/\nClose it, or set OMP_WEB_PORT to use another port.\n`;
 // Probe before createCompanion: it pauses running sessions and saves workspace.json, which would clobber the live companion's state.
 if(await portBusy(port)){console.error(inUse);process.exit(1);}
 // start.bat sets OMP_WEB_RESTART_EXIT and starts the companion again when it exits with that code (Restart companion).
 const restartExit=Number(process.env.OMP_WEB_RESTART_EXIT)||0;
 const handoffFile=path.join(process.env.OMP_WEB_DATA_DIR||path.join(os.homedir(),'.omp-web'),'restart.json');
 let handoff=null;
 if(restartExit){handoff=restartHandoff(await fs.readFile(handoffFile,'utf8').catch(()=>''),Date.now());await fs.rm(handoffFile,{force:true});}
 // A restart skips the OMP update check (Settings has one-click omp update), while still syncing a newer SDK.
 const update=await startupUpdate(handoff?{skipCli:true}:{});
 const app=await createCompanion({
  // start() runs once it listens: loading OMP and resuming sessions never hold up the first page.
  deferStart:true,
  ...(handoff?.token&&!process.env.OMP_WEB_PASSWORD?{token:handoff.token}:{}),
  // Sessions that were working when the restart began; start() resumes those it still has.
  ...(handoff?.resume?{resume:handoff.resume}:{}),
  ...(restartExit?{restart:async resume=>{
   // A password is the token, so only the generated token is handed over (createCompanion keeps it in connection-token too).
   await fs.mkdir(path.dirname(handoffFile),{recursive:true,mode:0o700});
   await fs.writeFile(handoffFile,JSON.stringify({at:Date.now(),...(app.password?{}:{token:app.token}),...(resume?.length?{resume}:{})}),{mode:0o600});
   // Exit with the restart code even if close() fails, so start.bat still starts the companion again.
   return async()=>{try{await app.close();}finally{process.exit(restartExit);}};
  }}:{}),
  // Remote control should never be silent on the PC itself: who is viewing, and when the viewer reads this PC's clipboard.
  onScreen:v=>console.log(v?`Screen: ${v.address} is now viewing and controlling this PC (mouse, keyboard and clipboard).`:'Screen: the viewer disconnected.'),
  onScreenNote:text=>console.log(`Screen: ${text}`),
 });
 update?.sdkLate?.then(r=>r.status==='installed'&&app.restartWhenIdle());
 app.server.listen(port,host,async()=>{
  app.start().catch(e=>console.error('Starting the companion\'s background work failed:',e.message));
  // Credentials are entered separately so a copied URL never grants access.
  const link=`http://${wild?'127.0.0.1':host}:${port}/`;
  const lan=wild?Object.values(os.networkInterfaces()).flat().filter(n=>n.family==='IPv4'&&!n.internal).map(n=>`http://${n.address}:${port}/`):[];
  const extra=String(process.env.OMP_WEB_PUBLIC_HOSTS||'').split(',').map(h=>h.trim().toLowerCase()).filter(Boolean).map(h=>`http://${h}:${port}/`);
  // This PC's MagicDNS name works without OMP_WEB_PUBLIC_HOSTS while the companion listens on its tailnet address.
  const ts=wild||tailnetAddress(host)?await tailscaleSelf():null;
  const tailnet=ts?.name&&(wild||ts.ips.includes(host))?[`http://${ts.name}:${port}/`]:[];
  const auth=app.password?'Password required (OMP_WEB_PASSWORD).\n':process.env.OMP_WEB_NO_TOKEN!=='1'?`Connection token: ${app.token}\n`:'No token required: anyone who can reach this port has full control.\n';
  const screen=process.env.OMP_WEB_SCREEN!=='1'?'':process.platform==='win32'?'Screen sharing is on (OMP_WEB_SCREEN=1): the password or token also lets a device see and control this PC.\n':'OMP_WEB_SCREEN is ignored: screen sharing works on Windows only.\n';
  console.log(`\nOMP Control Room\n\nOpen: ${link}\n${lan.map(l=>`LAN:  ${l}\n`).join('')}${tailnet.map(l=>`Tailscale: ${l}\n`).join('')}${extra.map(l=>`Host: ${l}\n`).join('')}${auth}${screen}\nYour provider credentials remain in OMP. Keep this process running.\n`);
  // After a restart the dashboard that asked for it reconnects by itself, so no second browser tab.
  if(!process.env.OMP_WEB_NO_OPEN&&!handoff){const [cmd,args]=process.platform==='win32'?['rundll32',['url.dll,FileProtocolHandler',link]]:process.platform==='darwin'?['open',[link]]:['xdg-open',[link]];execFile(cmd,args,{windowsHide:true},()=>{});}
 });
 app.server.on('error',e=>{console.error(e.code==='EADDRINUSE'?inUse:`\nThe companion could not start: ${e.message}\n`);process.exit(1);});
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{await app.close();process.exit(0);});
}

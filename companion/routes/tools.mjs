// HTTP routes for the Tools page (including its Disk space pane), Enhance prompt and Spend page.
import { error } from '../core/util.mjs';
import { ENHANCE_MODES, enhanceMode } from '../enhance/enhance-prompts.mjs';
import { cliCatalog } from '../cli/cli-tools.mjs';
export function toolRoutes(ctx){
 const {spend,enhanceJobs,stopEnhance,cliJobs,cliProcs,startEnhance,runCli,cliRev,bumpCliRev,storageView,scanStorage,removeWorktrees,cleanWorktrees,clearAttachments,store,persist}=ctx;
 return {
   // revs=1: each job carries its revision, and one named in have=<id>.<rev>,… comes back as {id,rev,unchanged:true};
   // catalog=0 leaves out the tools, which only change with the companion. Without revs=1, the reply as before.
   'GET /api/cli':async({url,json})=>{const q=url.searchParams;if(q.get('revs')!=='1'){json({tools:cliCatalog(),jobs:cliJobs});return;}
    const have=new Set((q.get('have')||'').split(',').filter(Boolean));
    json({...(q.get('catalog')==='0'?{}:{tools:cliCatalog()}),jobs:cliJobs.map(j=>{const rev=cliRev(j);return have.has(j.id+'.'+rev)?{id:j.id,rev,unchanged:true}:{...j,rev};})});return;},
   // A finished job answers every read until it is dropped (ENHANCE_KEEP_MS): a reply lost on the way (a phone suspended
   // mid-request, a Tailscale reconnect) is read again, not answered with 404.
   'GET /api/enhance':async({url,json})=>{const job=enhanceJobs.get(url.searchParams.get('id'));if(!job)throw error('Enhance not found.',404);
    json({id:job.id,status:job.status,step:job.step,model:job.model,mode:job.mode,...(job.status==='done'?{text:job.text}:{}),...(job.error?{error:job.error}:{})});return;},
   'GET /api/spend':async({url,json})=>{try{json(await spend(url.searchParams.get('sync')==='1'));}catch(e){throw error(`Could not read OMP usage stats: ${String(e.stderr||e.message).trim()}`,502);}return;},
   'POST /api/cli':async({body,json})=>{json(await runCli(body),202);return;},
   'POST /api/cli/stop':async({body,json})=>{const job=cliJobs.find(j=>j.id===body.id);if(!job)throw error('Command not found.',404);const child=cliProcs.get(job.id);if(child){job.stopped=true;bumpCliRev(job);child.kill();}json(job);return;},
   'POST /api/enhance':async({body,json})=>{json(await startEnhance(body),202);return;},
   'POST /api/enhance/stop':async({body,json})=>{const job=enhanceJobs.get(body.id);if(!job)throw error('Enhance not found.',404);await stopEnhance(job);json({status:job.status});return;},
   // Settings › Enhance: any of mode (a key of ENHANCE_MODES; the old `notest` is `full`), tests, smoke and videoReview (booleans).
   'POST /api/enhance-mode':async({body,json})=>{
    const mode=body.mode==null?store.enhanceMode:enhanceMode(body.mode);
    if(!Object.hasOwn(ENHANCE_MODES,mode))throw error('Unknown enhance mode.');
    for(const k of ['tests','smoke','videoReview'])if(body[k]!=null&&typeof body[k]!=='boolean')throw error(`${k} must be true or false.`);
    store.enhanceMode=mode;if(body.tests!=null)store.enhanceTests=body.tests;if(body.smoke!=null)store.enhanceSmoke=body.smoke;if(body.videoReview!=null)store.enhanceVideoReview=body.videoReview;
    await persist([]);json({mode:store.enhanceMode,tests:store.enhanceTests,smoke:store.enhanceSmoke,videoReview:store.enhanceVideoReview});return;},
   // Disk space: GET returns what the last scan or cleanup found (and the one running); the POSTs start one in the background.
   'GET /api/storage':async({json})=>{json(storageView());return;},
   'POST /api/storage/scan':async({json})=>{json(scanStorage(),202);return;},
   'POST /api/storage/remove':async({body,json})=>{json(removeWorktrees(body),202);return;},
   'POST /api/storage/clean':async({body,json})=>{json(cleanWorktrees(body),202);return;},
   'POST /api/storage/clear-attachments':async({json})=>{json(await clearAttachments());return;},
 };
}

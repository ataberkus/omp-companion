import { error, resolveDir } from '../core/util.mjs';
import { modelUsage } from '../sessions/session-views.mjs';
import { addAntigravityCliUsage } from '../antigravity/antigravity-usage.mjs';
import { terminalGuard } from './guard.mjs';

export const omp = {
  id: 'omp', name: 'OMP', sessionKey: 'sessionFile',
  capabilities: {
    goal: true, loop: true, advisor: true, preferences: true, fast: true, rpcPlanGuard: true, accountPinning: true, providerLogin: true, dynamicUsage: true,
    shell: true, copyText: true, voice: true, queueCommand: true, rename: true, transcriptEntries: true, reportsCost: true,
  },
  host: ctx => ctx.omp,
  choice: (ctx, body) => ctx.modelChoice(body),
  configure(ctx, s, { selector, thinking }) {
    if (selector) s.modelSelector = selector;
    if (thinking) s.thinkingChoice = thinking;
  },
  async activate(ctx, s) { delete s.engine; s.model = 'OMP default'; delete s.provider; },
  historyModel: (ctx, model) => model || 'OMP default',
  usage: (ctx, s) => ompUsage(ctx, s.provider, s.model, s),
  async commands(ctx, path) { return ctx.discoverCommands(await resolveDir(path)); },
  announced: list => list,
  async needsSync(ctx, s) { return await ctx.fileMoved(s) || ctx.needsBackfill(s); },
  async sync(ctx, s) {
    const moved = await ctx.fileMoved(s);
    if (moved) await ctx.syncFromFile(s);
    if (ctx.needsBackfill(s)) await ctx.backfillEntries(s, () => ctx.fileEntries(s.sessionFile));
  },
  command(ctx, s, body) { if (s.sessionFile) terminalGuard(ctx, s, body, this); },
};

export async function ompUsage({ execOmp }, provider,model,s={}){if(!provider||!model)throw error('Select a model before checking /usage.');
  try{const {stdout}=await execOmp(['usage','--json'],{cwd:s.cwd,timeout:20000,maxBuffer:8*1024*1024,windowsHide:true});const data=JSON.parse(stdout);
   // OMP has no antigravity-cli usage provider; the Cloud Code Assist quota its CLI shows is fetched here instead,
   // with the access token from OMP's own `token` command (so the companion keeps no OAuth client credentials).
   if(provider==='antigravity-cli')await addAntigravityCliUsage(data,{execOmp});
   return modelUsage(data,provider,model);}
  catch(e){throw error(`Could not read provider usage: ${String(e.stderr||e.message).trim()}`,502);}
 }

import { error } from '../core/util.mjs';
import { THINKING } from '../sessions/transcript.mjs';
import { cliEngine } from './cli.mjs';
import { createAgyRunner, AGY_COMMANDS, agyTodoReminder, AGY_PERMISSION_MODES, agyPermissionMode } from '../antigravity/agy-runner.mjs';
import { AGY_MODEL_RE } from '../sessions/launch.mjs';
import { agyUsageReport } from '../antigravity/agy-cli.mjs';
import { antigravityCliReports } from '../antigravity/antigravity-usage.mjs';

export const agy = cliEngine({
  id: 'agy', model, setModel, usage,
  host: ctx => ctx.agyHost||createAgyRunner({lastTodos:id=>ctx.agyLastTodos?.(id)??null}),
  modelPattern: AGY_MODEL_RE, commands: AGY_COMMANDS, reminder: agyTodoReminder,
  modes: AGY_PERMISSION_MODES, mode: agyPermissionMode,
  name: 'Antigravity CLI', article: 'an', provider: 'antigravity-cli', sessionKey: 'agySessionId',
  defaultModel: 'gemini-4-carbon', providerPrefix: /^antigravity-cli\//, initialMode: 'default',
  sync: 'syncAgySession', defaultEffort: true, compactInstructions: true, withdrawQuestion: true,
  signIn: 'Antigravity CLI signs in on its own: run `agy` once in a terminal to sign in.',
  capabilities: { panelTitle: true, reportsCost: false },
  async reset(ctx, s, runner) {
    if (runner?.alive) await runner.kill();
    delete s.agyTodoReminder; delete s.agyTodosSeen;
  },
});

function model(body, d) {
  const raw=typeof body.model==='string'?body.model.trim().replace(/^antigravity-cli\//,'').replace(/:(off|minimal|low|medium|high|xhigh|max)$/,''):'';
  if(raw&&!AGY_MODEL_RE.test(raw))throw error('Invalid Antigravity model.');
  return raw||d.model||'gemini-4-carbon';
}

async function setModel(ctx, s, body) {
  const { runners, notice } = ctx;
  const raw=typeof body.model==='string'?body.model.trim().replace(/^antigravity-cli\//,''):'';
  const thinking=typeof body.thinking==='string'&&body.thinking?body.thinking:'';
  if(raw&&!AGY_MODEL_RE.test(raw))throw error('Invalid Antigravity model.');
  if(thinking&&thinking!=='default'&&!THINKING.includes(thinking))throw error('Invalid thinking level.');
  const runner=runners.get(s.id),live=runner?.alive&&!runner.stopping;
  if(raw){s.agyModel=raw;s.model=raw;s.provider='antigravity-cli';if(live)await runner.setModel(raw,thinking==='default'?undefined:thinking||s.thinkingChoice).catch(e=>notice(s,'warning',e.message));}
  if(thinking==='default'){delete s.thinkingChoice;delete s.thinking;if(live)await runner.setThinkingLevel('medium').catch(()=>{});}
  else if(thinking){s.thinkingChoice=thinking;s.thinking=thinking;if(live)await runner.setThinkingLevel(thinking).catch(()=>{});}
}

async function agyUsageGroup({ execOmp }){
 const direct=await agyUsageReport().catch(()=>null);
 if(direct){
  const accounts=(direct.accounts||[]).map(a=>({
   name:a.account||'Antigravity CLI',
   fetchedAt:new Date().toISOString(),
   notes:[],
   limits:(a.windows||[]).map(w=>({
    label:w.label,
    status:w.status,
    fraction:w.amount?.usedFraction,
    summary:`${Math.round(w.amount?.remaining??0)}% remaining`,
    resetsAt:w.resetsAt,
    resetLabel:w.resetsAt?'Resets':undefined,
    notes:[],
   })),
  }));
  return {provider:'antigravity-cli',label:'Antigravity CLI',accounts};
 }
 const r=await antigravityCliReports({execOmp}).catch(()=>null);
 const rep=r?.reports?.[0];
 if(rep){
  const accounts=(rep.accounts||[]).map(a=>({
   name:a.account||'Antigravity CLI',
   fetchedAt:new Date().toISOString(),
   notes:[],
   limits:(a.windows||[]).map(w=>({
    label:w.label,
    status:w.status,
    fraction:w.amount?.usedFraction,
    summary:w.amount?.remaining!==undefined?`${Math.round(w.amount.remaining)}% remaining`:'Remaining quota unavailable',
    resetsAt:w.resetsAt,
    resetLabel:w.resetsAt?'Resets':undefined,
    notes:[],
   })),
  }));
  return {provider:'antigravity-cli',label:'Antigravity CLI',accounts};
 }
 return {provider:'antigravity-cli',label:'Antigravity CLI',accounts:[{name:'Antigravity CLI',notes:[],limits:[],unavailable:'Antigravity quota unavailable. Check `agy` sign-in.'}]};
}
async function usage(ctx, s) {
  return { provider: 'antigravity-cli', model: s.model || s.agyModel || 'gemini-4-carbon', providers: [await agyUsageGroup(ctx)] };
}

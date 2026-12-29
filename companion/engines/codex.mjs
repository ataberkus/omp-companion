import { error } from '../core/util.mjs';
import { THINKING } from '../sessions/transcript.mjs';
import { cliEngine } from './cli.mjs';
import { createCodexRunner, CODEX_COMMANDS, codexTodoReminder, codexModeLabel } from '../codex/codex-runner.mjs';
import { CODEX_MODEL_RE, CODEX_PERMISSION_MODES, codexPermissionMode } from '../sessions/launch.mjs';
import { codexUsage, CODEX_EFFORTS } from '../codex/codex-cli.mjs';

export const codex = cliEngine({
  id: 'codex', model, setModel, usage,
  host: ctx => ctx.codexHost||createCodexRunner({lastTodos:id=>ctx.codexLastTodos?.(id)??null}),
  modelPattern: CODEX_MODEL_RE, commands: CODEX_COMMANDS, reminder: codexTodoReminder,
  modes: CODEX_PERMISSION_MODES, mode: codexPermissionMode,
  name: 'Codex CLI', provider: 'codex-cli', sessionKey: 'codexThreadId',
  defaultModel: '', providerPrefix: /^(codex-cli|codex)\//, initialMode: 'acceptEdits',
  sync: 'syncCodexSession', defaultEffort: true, withdrawQuestion: true, keepBtw: true, planYolo: true,
  signIn: 'Codex CLI signs in on its own: run `codex login` in a terminal, then press Re-check in Settings › Codex CLI.',
  capabilities: { renameOnRequest: true, panelTitle: true, accountUsage: true, reportsCost: true, panelSubagents: true },
  effort(body) {
    const t = typeof body.thinking === 'string' ? body.thinking.trim() : '';
    if (t && !CODEX_EFFORTS.includes(t) && !THINKING.includes(t)) throw error('Invalid effort.');
    return t;
  },
  modeLabel: codexModeLabel,
  async reset(ctx, s, runner) {
    if (runner?.alive) await runner.kill();
    delete s.codexRollout; delete s.codexTodoReminder; delete s.codexTodosSeen;
    delete s.codexHandoff; delete s.codexCostMicros; s.subagentList = [];
  },
});

function model(body, d) {
  const raw=typeof body.model==='string'?body.model.trim().replace(/^(codex-cli|codex|openai)\//,'').replace(/:(none|off|minimal|low|medium|high|xhigh|max|ultra|persistent)$/,''):'';
  if(raw&&!CODEX_MODEL_RE.test(raw))throw error('Invalid Codex model.');
  return raw||d.model||'';
}

async function setModel(ctx, s, body) {
  const { runners, notice } = ctx;
  const raw=typeof body.model==='string'?body.model.trim().replace(/^(codex-cli|codex|openai)\//,''):'';
  // model 'default' goes back to Codex's own default (Settings › Codex CLI, else config.toml, else model/list's).
  const toDefault=raw==='default';
  // thinking 'default' clears the session's own effort: Settings › Codex CLI › Default effort, else Codex's default.
  const thinking=typeof body.thinking==='string'&&body.thinking?body.thinking:'';
  if(raw&&!toDefault&&!CODEX_MODEL_RE.test(raw))throw error('Invalid Codex model.');
  if(thinking&&thinking!=='default'&&!THINKING.includes(thinking)&&!CODEX_EFFORTS.includes(thinking))throw error('Invalid effort.');
  const runner=runners.get(s.id),live=runner?.alive&&!runner.stopping;
  // Applies from the next turn: Codex takes model and effort with each turn/start.
  if(toDefault){const d=ctx.codexDefaults?.()?.model||'';s.codexModel=d;s.model=d;s.provider='codex-cli';}
  else if(raw){s.codexModel=raw;s.model=raw;s.provider='codex-cli';}
  if(thinking==='default'){delete s.thinkingChoice;delete s.thinking;}
  else if(thinking){s.thinkingChoice=thinking;s.thinking=thinking;}
  if(live)await runner.setModel(toDefault?'default':raw||null,thinking==='default'?'':thinking||undefined).catch(e=>notice(s,'warning',e.message));
}

// Codex CLI's 5-hour and weekly windows: asked of Codex (account/rateLimits/read), else the newest a Codex session reported.
async function codexUsageGroup(store, s){
 const rep=await codexUsage().catch(()=>null)||[s,...store.sessions].map(x=>x?.codexRate).filter(Boolean).reduce((a,b)=>!a||new Date(b.at||0)>new Date(a.at||0)?b:a,null);
 if(!rep)return {provider:'codex-cli',label:'Codex CLI',accounts:[{name:'Codex CLI',notes:[],limits:[],unavailable:'Codex quota unavailable. Check `codex login status`; an API-key sign-in has no plan windows.'}]};
 const accounts=(rep.accounts||[]).map(a=>({name:a.account||'Codex CLI',fetchedAt:new Date(rep.at||Date.now()).toISOString(),notes:[],
  limits:(a.windows||[]).map(w=>({label:w.label,status:w.status,fraction:w.amount?.usedFraction,
   summary:w.amount?.unit==='credits'?`${w.amount.remaining} credits left`:`${Math.round(w.amount?.remaining??0)}% remaining · ${Math.round(w.amount?.used??0)}% used`,
   resetsAt:w.resetsAt,resetLabel:w.resetsAt?'Resets':undefined,notes:[]}))}));
 return {provider:'codex-cli',label:'Codex CLI',accounts};
}
async function usage(ctx, s) {
  return { provider: 'codex-cli', model: s.model || s.codexModel || '', providers: [await codexUsageGroup(ctx.store, s)] };
}

import { error } from '../core/util.mjs';
import { THINKING } from '../sessions/transcript.mjs';
import { cliEngine } from './cli.mjs';
import { createClaudeRunner, CLAUDE_COMMANDS } from '../claude/claude-runner.mjs';
import { claudeTodoReminder } from '../claude/claude-tools.mjs';
import { CLAUDE_MODEL_RE, CLAUDE_PERMISSION_MODES, claudePermissionMode } from '../sessions/launch.mjs';
import { ompUsage } from './omp.mjs';

export const claude = cliEngine({
  id: 'claude', model, setModel, usage,
  host: ctx => ctx.claudeHost||createClaudeRunner({prefs:()=>ctx.store?.claude,history:{claudeFileFor:id=>ctx.claudeFileFor?.(id),claudeProjectsDir:()=>ctx.claudeProjectsDir?.()}}),
  modelPattern: CLAUDE_MODEL_RE, commands: CLAUDE_COMMANDS, reminder: claudeTodoReminder,
  modes: CLAUDE_PERMISSION_MODES, mode: claudePermissionMode,
  name: 'Claude Code', provider: 'anthropic', sessionKey: 'claudeSessionId',
  defaultModel: 'sonnet', providerPrefix: /^anthropic\//, initialMode: 'default',
  sync: 'syncClaudeSession', dynamicCommands: true, timestampTodos: true, compactInstructions: true,
  signIn: 'Claude Code signs in on its own: run "claude" once in a terminal to log in.',
  capabilities: { rename: true, panelTitle: true, rpcPlanGuard: true, reportsCost: true, panelSubagents: true },
  async reset(ctx, s) { const runner = await ctx.start(s); await runner.newSession(); },
});

function model(body, d) {
  const raw=typeof body.model==='string'?body.model.trim().replace(/^anthropic\//,'').replace(/:(off|minimal|low|medium|high|xhigh|max)$/,''):'';
  if(raw&&!CLAUDE_MODEL_RE.test(raw))throw error('Invalid Claude model: use opus, sonnet, haiku or a full model id.');
  return raw||d.model||'sonnet';
}

async function setModel(ctx, s, body) {
  const { runners, notice } = ctx;
  const raw=typeof body.model==='string'?body.model.trim().replace(/^anthropic\//,''):'';
  // thinking 'default' clears the session's own level: Settings › Claude Code › Default effort, else Claude's default.
  const thinking=typeof body.thinking==='string'&&body.thinking?body.thinking:'';
  if(raw&&!CLAUDE_MODEL_RE.test(raw))throw error('Invalid Claude model: use opus, sonnet, haiku or a full model id.');
  if(thinking&&thinking!=='default'&&!THINKING.includes(thinking))throw error('Invalid thinking level.');
  const runner=runners.get(s.id),live=runner?.alive&&!runner.stopping;
  // Applies from the next turn: Claude switches between turns, a running one keeps its model.
  if(raw){s.claudeModel=raw;s.model=raw;s.provider='anthropic';if(live)await runner.setModel('anthropic',raw).catch(e=>notice(s,'warning',e.message));}
  if(thinking==='default'){delete s.thinkingChoice;delete s.thinking;if(live)await runner.setThinking();}
  else if(thinking){s.thinkingChoice=thinking;s.thinking=thinking;if(live)await runner.setThinking(thinking);}
}

 // Claude Code's own quota windows (its rate_limit_event, saved on the session as claudeRate) as a usage group like OMP's.
 // The quota is the account's, so a session that has not had a reply yet (or a history row) shows the newest any Claude
 // session reported. resetsAt is ms, as OMP's groups have it (web and iOS read a number).
 const CLAUDE_WINDOWS={five_hour:'5-hour window',seven_day:'Weekly window',seven_day_opus:'Weekly window (Opus)',seven_day_sonnet:'Weekly window (Sonnet)'};
 function claudeUsageGroup(store, s){
  const r=[s,...store.sessions].map(x=>x?.claudeRate).filter(Boolean).reduce((a,b)=>!a||new Date(b.at||0)>new Date(a.at||0)?b:a,null);
  if(!r)return {provider:'claude-code',accounts:[{name:'Claude Code',notes:[],limits:[],unavailable:'no quota reported yet; Claude Code reports it with each reply'}]};
  const windows=r.windows&&Object.keys(r.windows).length?Object.entries(r.windows):[[r.type||'limit',{utilization:r.utilization,resetsAt:r.resetsAt?r.resetsAt/1000:undefined,status:r.status}]];
  const limits=windows.map(([k,w])=>{
   const fraction=typeof w?.utilization==='number'?w.utilization:undefined,at=Number(w?.resetsAt)>0?Number(w.resetsAt)*1000:undefined;
   return {label:CLAUDE_WINDOWS[k]||String(k).replace(/_/g,' '),detail:w?.status&&w.status!=='allowed'?String(w.status).replace(/_/g,' '):'',fraction,
    summary:fraction!==undefined?`${(Math.max(0,1-fraction)*100).toFixed(1)}% remaining · ${(fraction*100).toFixed(1)}% used`:'Remaining quota unavailable',resetsAt:at,resetLabel:at?'Resets':undefined,notes:[]};
  });
  return {provider:'claude-code',accounts:[{name:'Claude Code subscription',fetchedAt:new Date(r.at||Date.now()).toISOString(),notes:[],limits}]};
 }
async function usage(ctx, s) {
  const own = claudeUsageGroup(ctx.store, s), model = s.model || s.claudeModel || 'sonnet';
  try {
    const u = await ompUsage(ctx, 'anthropic', model, s);
    return { ...u, providers: [own, ...u.providers] };
  } catch (e) {
    return { provider: 'anthropic', model, providers: [own, { provider: 'anthropic', accounts: [], unavailable: String(e.message).replace(/^Could not read provider usage: /, 'OMP usage unavailable: ') }] };
  }
}

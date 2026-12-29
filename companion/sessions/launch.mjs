// Launch options a session starts OMP with (approval mode, role models, flags): validation and OMP arguments.
import { error, resolveDir } from '../core/util.mjs';
export const MODEL_RE=/^[\w.~@+-]+\/[\w.~@:+\/-]+$/;
// A Claude Code session's model: an alias (opus, sonnet, haiku) or a full id (claude-sonnet-5-5, claude-opus-5-5[1m] is not
// accepted: brackets would not survive every shell Claude Code hands it to).
export const CLAUDE_MODEL_RE=/^[\w.:-]{1,80}$/;
export const CLAUDE_MODELS=['opus','sonnet','haiku'];
// Options that only OMP reads: a Claude Code, Antigravity CLI or Codex CLI session never stores or passes them.
export const OMP_ONLY_LAUNCH=['smol','slow','plan','prewalk','prewalkInto','noLsp','noPty','noSkills','noRules','noExtensions','noTitle','noTools','skills'];
// Per-session OMP launch flags. Values are passed as `--flag=value`, so a value can never be read as another flag.
const APPROVAL_MODES=['always-ask','write','yolo'];
const LAUNCH_BOOLS={prewalk:'--prewalk',planYolo:'--plan-yolo',noTools:'--no-tools',noLsp:'--no-lsp',noPty:'--no-pty',noSkills:'--no-skills',noRules:'--no-rules',noExtensions:'--no-extensions',noTitle:'--no-title'};
const LAUNCH_MODELS={smol:'--smol',slow:'--slow',plan:'--plan',prewalkInto:'--prewalk-into',planYoloInto:'--plan-yolo-into'};
// engine 'claude' | 'agy': tool rules (`Bash(git log:*)`) are allowed and OMP-only options are dropped. engine 'codex':
// OMP-only options and tool rules are dropped (Codex CLI has no per-tool allow list; its approval mode decides).
export async function launchOptions(v,{engine}={}){
 if(v===undefined||v===null)return undefined;
 if(typeof v!=='object'||Array.isArray(v))throw error('Invalid launch options.');
 const o={};const list=(value,name,re,max)=>{const items=(Array.isArray(value)?value:String(value??'').split(',')).map(x=>String(x).trim()).filter(Boolean);if(items.length>max||items.some(x=>x.length>200||!re.test(x)))throw error(`Invalid ${name}.`);return items;};
 if(v.approvalMode){if(!APPROVAL_MODES.includes(v.approvalMode))throw error('Approval mode must be always-ask, write or yolo.');o.approvalMode=v.approvalMode;}
 for(const k of Object.keys(LAUNCH_BOOLS))if(v[k]===true)o[k]=true;else if(v[k]!==undefined&&v[k]!==false)throw error(`${k} must be true or false.`);
 for(const k of Object.keys(LAUNCH_MODELS))if(v[k]){if(typeof v[k]!=='string'||!MODEL_RE.test(v[k].trim()))throw error(`Invalid ${k} model.`);o[k]=v[k].trim();}
 if(v.tools){const t=list(v.tools,'tool list',engine==='claude'||engine==='agy'?/^[\w-]+(?:\([^()\r\n]{1,180}\))?$/:/^[\w-]+$/,80);if(t.length)o.tools=t;}
 if(v.skills){const t=list(v.skills,'skill patterns',/^[\w*?.:@\/-]+$/,40);if(t.length)o.skills=t;}
 if(v.maxTime){const t=String(v.maxTime).trim();if(!/^\d{1,6}[smh]?$/.test(t))throw error('Max time looks like 600, 10m or 1h.');o.maxTime=t;}
 if(v.addDirs){const dirs=Array.isArray(v.addDirs)?v.addDirs:String(v.addDirs).split('\n');const out=[];for(const d of dirs.map(x=>String(x).trim()).filter(Boolean).slice(0,10))out.push(await resolveDir(d));if(out.length)o.addDirs=out;}
 for(const k of ['systemPrompt','appendSystemPrompt'])if(typeof v[k]==='string'&&v[k].trim()){if(v[k].length>8000)throw error('System prompts are limited to 8,000 characters here.');o[k]=v[k].trim();}
 else if(v[k]!==undefined&&typeof v[k]!=='string')throw error(`${k} must be text.`);
 if(engine==='claude'||engine==='agy'||engine==='codex')for(const k of [...OMP_ONLY_LAUNCH,'planYoloInto'])delete o[k];
 if(engine==='codex')delete o.tools;
 return Object.keys(o).length?o:undefined;
}
// `--plan-yolo` forces plan mode at start, so it only applies to a session's first launch.
export function launchArgs(o,first){
 if(!o)return [];const a=[];
 if(o.approvalMode)a.push('--approval-mode='+o.approvalMode);
 for(const [k,f] of Object.entries(LAUNCH_BOOLS))if(o[k]&&(k!=='planYolo'||first))a.push(f);
 for(const [k,f] of Object.entries(LAUNCH_MODELS))if(o[k]&&(k!=='planYoloInto'||first&&o.planYolo)&&(k!=='prewalkInto'||o.prewalk))a.push(`${f}=${o[k]}`);
 if(o.tools)a.push('--tools='+o.tools.join(','));if(o.skills)a.push('--skills='+o.skills.join(','));if(o.maxTime)a.push('--max-time='+o.maxTime);
 for(const d of o.addDirs||[])a.push('--add-dir='+d);
 if(o.systemPrompt)a.push('--system-prompt='+o.systemPrompt);if(o.appendSystemPrompt)a.push('--append-system-prompt='+o.appendSystemPrompt);
 return a;
}
// The Antigravity CLI refuses a request that carries OMP's own system prompt: the account tier answers `⚠ API error
// (attempt 1): RESOURCE_EXHAUSTED (code 429)` for its text, not its size (the same prompt sent through a plain ACP client
// fails, while a short one and every other provider's answer pass). A session on an antigravity-cli model therefore sends
// the companion's own prompt, and a built-in tool set instead of the default one: the MCP/xd tool-route docs that come with
// the full set (`# xd:// Tool Devices`, `# Internal URLs`) hit the same refusal, `--tools` leaves them out.
// The agent keeps file and shell tools plus subagent delegation and waiting. Explicit skills still work, but the
// prompt omits the skills list, the MCP tool catalogue and plan-mode extras.
export const AGY_PROMPT='You are an autonomous coding agent working in the user\u2019s repository. Read the code before you change it, keep every change small and in the style of the file around it, and use bash for commands and tests. Verify a change with the project\u2019s own checks before you report it. Finish with a short report of what changed and what still needs attention, in the language the user writes in.';
export const AGY_TOOLS=['read','write','edit','bash','grep','glob','task','wait'];
export function agySessionArgs(selector,launch){
 if(!/^antigravity-cli\//.test(selector||''))return [];
 // A system prompt or tool list the user chose for this session wins; a prompt alone still needs the tool list trimmed.
 // `--no-tools` stays tool-less rather than being given a list back.
 const tools=launch?.tools||launch?.noTools?[]:[`--tools=${AGY_TOOLS.join(',')}`];
 return [...(launch?.systemPrompt?[]:[`--system-prompt=${AGY_PROMPT}`]),...tools];
}

// Claude Code's flags for a session's launch options. OMP's approval modes map to Claude's permission modes; plan-yolo
// (plan first) opens the first launch in Claude's plan mode. maxTime is the companion's own per-turn timer
// (claude-runner.mjs), never a flag; OMP-only options are not passed. `mode`: a permission mode chosen in the session
// (Shift+Tab), which wins over the launch's approval mode.
export const CLAUDE_PERMISSION_MODES=['default','acceptEdits','plan','bypassPermissions'];
const CLAUDE_APPROVAL={'always-ask':'default',write:'acceptEdits',yolo:'bypassPermissions'};
export function claudePermissionMode(o,first,mode){
 if(CLAUDE_PERMISSION_MODES.includes(mode))return mode;
 if(o?.planYolo&&first)return 'plan';
 return CLAUDE_APPROVAL[o?.approvalMode]||'';
}
export function claudeSessionArgs(o,first,mode){
 const a=[],perm=claudePermissionMode(o,first,mode);
 if(perm)a.push('--permission-mode='+perm);
 if(o?.tools?.length)a.push('--allowedTools='+o.tools.join(','));
 for(const d of o?.addDirs||[])a.push('--add-dir='+d);
 if(o?.systemPrompt)a.push('--system-prompt='+o.systemPrompt);
 if(o?.appendSystemPrompt)a.push('--append-system-prompt='+o.appendSystemPrompt);
 return a;
}
// Antigravity CLI (`agy`) models, efforts and permission modes (mirrors Claude Code's launch mapping).
export const AGY_MODEL_RE=/^[\w.:-]{1,80}$/;
export const AGY_MODELS=[
 {id:'gemini-4-carbon',label:'Gemini 4 Carbon',efforts:['low','medium','high']},
 {id:'gemini-4-hydrogen',label:'Gemini 4 Hydrogen',efforts:['low','medium','high','xhigh']},
 {id:'gemini-4-neon',label:'Gemini 4 Neon',efforts:['low','medium','high']},
 {id:'gemini-4-argon',label:'Gemini 4 Argon',efforts:['low','medium','high']},
 {id:'gemini-3.8-flash',label:'Gemini 3.8 Flash',efforts:['low','medium','high']},
 {id:'claude-opus-5-5',label:'Claude Opus 5.5',efforts:['low','medium','high']},
 {id:'claude-sonnet-5-5',label:'Claude Sonnet 5.5',efforts:['low','medium','high']},
 {id:'gpt-oss-120b-medium',label:'GPT-OSS 120B (Medium)',efforts:[]},
];
export const AGY_EFFORTS=['low','medium','high','xhigh'];
export const AGY_PERMISSION_MODES=CLAUDE_PERMISSION_MODES;
export function agyPermissionMode(o,first,mode){
 if(AGY_PERMISSION_MODES.includes(mode))return mode;
 if(o?.planYolo&&first)return 'plan';
 return CLAUDE_APPROVAL[o?.approvalMode]||'';
}
// Codex CLI (`codex`) models and permission modes. The panel's four modes (shared with Claude Code, so Shift+Tab and the
// mode menu are the same everywhere) map onto Codex's approval policy and sandbox in codex-runner.mjs: default = Ask
// (untrusted: anything not known safe asks first), acceptEdits = Auto (on-request in the workspace sandbox, Codex's own
// default), plan = Plan (plan collaboration mode, read-only sandbox), bypassPermissions = Full access (no sandbox, every
// approval answered by the companion except what the git guard refuses).
export const CODEX_MODEL_RE=/^[\w.:\/-]{1,120}$/;
export const CODEX_PERMISSION_MODES=CLAUDE_PERMISSION_MODES;
export function codexPermissionMode(o,first,mode){
 if(CODEX_PERMISSION_MODES.includes(mode))return mode;
 if(o?.planYolo&&first)return 'plan';
 return CLAUDE_APPROVAL[o?.approvalMode]||'';
}
// "10m" -> 600000 ms (launchOptions' maxTime: seconds without a unit).
export const maxTimeMs=t=>{const m=/^(\d+)([smh]?)$/.exec(String(t||''));return m?Number(m[1])*({'':1,s:1,m:60,h:3600}[m[2]])*1000:0;};

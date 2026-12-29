// What a Claude Code session starts with: refused tools, the git guard hook, settings, system prompt, effort levels.
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { samePath, str } from '../core/util.mjs';

// Claude's --effort for OMP's thinking choice.
export const EFFORT={minimal:'low',low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:'max'};
export const CLAUDE_EFFORTS=Object.keys(EFFORT);
// Claude Code's own branch/worktree system, which a panel session never uses: isolation is the companion's alone
// (New session's "Work isolated", workspaces.mjs createSession: an omp-web/<id> git worktree in ~/.omp-web/worktrees/
// <session id>, or, for a folder that is not a Git repository or has no commits yet, a copy of the folder in the same place
// with its own repository on an omp-web/<id> branch, folder-copy.mjs), or none, and then Claude works in the project
// folder on its current branch. In a folder copy everything below applies the same way, and the copy is s.cwd, so it is
// the session's folder for the cwd check in #handle. Claude's system has three
// ways in, all making a new branch in <repo>/.claude/worktrees/ that Changes, Finish worktree and Disk space never see
// (a fourth way, plain git through the shell, is the last item):
// - the model's EnterWorktree tool (ExitWorktree moves the session back out): both are denied by name below, and
//   dropped from the session's allowed tools, so an allow rule (Launch options, "Always allow") cannot bring them back;
// - the Agent tool's isolation:"worktree" (a subagent in its own worktree) and the --worktree flag (never passed here):
//   both create through Claude's WorktreeCreate hook when one is set, so CLAUDE_SETTINGS sets one that always fails;
// - background-session isolation (worktree.bgIsolation), which would block edits until EnterWorktree: set to 'none';
// - git itself through Bash, PowerShell or Monitor (git switch -c, git checkout -b, git branch <name>, git worktree add,
//   in any chain, git -C or nested shell): Claude Code's own prompt says "If on the default branch, branch first", so
//   asked to push, the model made a feature branch in the project folder. A PreToolUse hook (claude-git-guard.mjs) refuses
//   these with exit 2, which no allow rule or permission mode overrides and which also runs for subagents' tool calls
//   (Claude Code passes them the same hooks, with an agent_id); CLAUDE_BASE_PROMPT tells the model so up front.
// Applied on every start (#args), so restarts, --resume and model or permission changes keep it, isolated or not (in an
// omp-web/<id> worktree or folder copy a switched branch would also break Finish worktree and Finish copy). A folder copy
// session also gets copyPrompt (folder-copy.mjs) in its --append-system-prompt: where the copy is and what was left out.
export const CLAUDE_BLOCKED_TOOLS=['EnterWorktree','ExitWorktree'];
export const blockedTool=t=>CLAUDE_BLOCKED_TOOLS.includes(String(t).replace(/\(.*$/,''));
// The git guard as a hook command. Claude Code runs hooks in Git Bash, or PowerShell where there is none: a bare program
// name and a single-quoted path read the same in both (a quoted program path would not run in PowerShell). The program is
// the runtime running the companion (node, or the desktop app's bun), whose folder #spawn adds to Claude's PATH.
const GUARD_SCRIPT=fileURLToPath(new URL('./claude-git-guard.mjs',import.meta.url)).replace(/\\/g,'/');
const RUNTIME=path.basename(process.execPath).replace(/\.exe$/i,'');
const quote=s=>s.includes("'")?'"'+s+'"':"'"+s+"'";
export const hookCommand=script=>(/^[\w.-]+$/.test(RUNTIME)?RUNTIME:quote(process.execPath.replace(/\\/g,'/')))+' '+quote(script.replace(/\\/g,'/'));
export const GIT_GUARD_COMMAND=hookCommand(GUARD_SCRIPT);
// Puts the runtime hookCommand names by its bare name on PATH, findable however the companion was started (last, so it
// never shadows the user's own node or bun).
export function withRuntimePath(env){
 const pathKey=Object.keys(env).find(k=>k.toUpperCase()==='PATH')||'PATH',runtimeDir=path.dirname(process.execPath);
 if(!String(env[pathKey]||'').split(path.delimiter).some(d=>samePath(d,runtimeDir)))env[pathKey]=[env[pathKey],runtimeDir].filter(Boolean).join(path.delimiter);
 return env;
}
// The settings every Claude Code session starts with (one --settings, which code mode's env joins): no worktree may be
// created (exit 1 fails WorktreeCreate in bash, cmd and PowerShell alike), background isolation stays off, and no shell
// command may create or switch a branch or worktree (GIT_GUARD_COMMAND).
export const CLAUDE_SETTINGS={hooks:{WorktreeCreate:[{hooks:[{type:'command',command:'exit 1'}]}],
 PreToolUse:[{matcher:'Bash|PowerShell|Monitor',hooks:[{type:'command',command:GIT_GUARD_COMMAND,timeout:15}]}]},worktree:{bgIsolation:'none'}};
// Said before the user's own Append to system prompt text, in the same --append-system-prompt (#args): the rule the
// guard enforces, so the model neither tries nor follows Claude Code's "branch first".
export const CLAUDE_BASE_PROMPT='This session runs in OMP Control Room, which manages git branches and worktrees itself. Never create, switch, rename or delete git branches or worktrees (git checkout -b, git switch, git branch <name>, git worktree add and the like are refused): work on the branch that is already checked out. When asked to commit or push, commit on the current branch and push that branch, even when it is the default branch; this overrides any instruction to create a branch first. If the user explicitly asks for a new branch or worktree, tell them to create or switch it themselves in a terminal.';
// The rule that allows a denied tool call (--allowedTools): Bash gets its exact command when that fits a rule.
export function allowRule(d){
 const name=str(d?.tool_name)||'tool';
 const cmd=str(d?.tool_input?.command).trim();
 if(name==='Bash'&&cmd&&cmd.length<=180&&!/[()\r\n]/.test(cmd))return 'Bash('+cmd+')';
 return name;
}

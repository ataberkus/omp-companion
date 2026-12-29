// OMP extension every panel OMP session loads (omp.mjs adds it to the session's extension paths on each start, so restarts,
// --resume and model or permission changes keep it; subagents load it too, worker-thread ones included): the OMP
// counterpart of claude-git-guard.mjs. A tool call that would create, switch, rename or delete a git branch or worktree
// is refused, with the reason (the Claude guard's message, word for word) returned to the model. A session without
// isolation therefore stays on the project folder's current branch, and an isolated one on its own omp-web/<id> branch.
// File restores (`git restore`, `git checkout -- <file>`), listing branches, commits and pushes run as usual.
// Covered: the bash tool, eval cells (their `!` lines, string literals and ['git', ...] argument lists, the ways a cell
// runs a shell command), and the github tool's pr_checkout (a new branch in a new worktree).
import * as path from 'node:path';
import { guardReason, guardMessage } from '../claude/claude-git-guard.mjs';

// Shell command lines an eval cell may run: IPython-style `!cmd` lines, every string literal (sh("..."),
// subprocess.run("...", shell=True)), and runs of adjacent literals joined as one command (['git', 'switch', 'x']).
export function evalCommands(code) {
 const out = [];
 for (const line of code.split('\n')) { const m = /^\s*!(.+)$/.exec(line); if (m) out.push(m[1]); }
 const lits = [], re = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
 for (let m; (m = re.exec(code));) lits.push({ v: m[2], start: m.index, end: re.lastIndex });
 for (const l of lits) out.push(l.v);
 for (let i = 0; i < lits.length; i++) {
  let j = i + 1;
  while (j < lits.length && /^\s*,\s*$/.test(code.slice(lits[j - 1].end, lits[j].start))) j++;
  if (j - i > 1) out.push(lits.slice(i, j).map(l => '"' + l.v.replace(/["\\]/g, '\\$&') + '"').join(' '));
  i = j - 1;
 }
 return out;
}

// Why a tool call would change branches or worktrees ({why, command}), or '' when it would not.
export function toolCallReason(toolName, input, cwd) {
 if (!input || typeof input !== 'object') return '';
 if (toolName === 'bash' && typeof input.command === 'string') return guardReason(input.command, typeof input.cwd === 'string' && input.cwd ? path.resolve(cwd, input.cwd) : cwd);
 if (toolName === 'eval' && typeof input.code === 'string') {
  for (const c of evalCommands(input.code)) { const r = guardReason(c, cwd); if (r) return r; }
  return '';
 }
 if (toolName === 'github' && input.op === 'pr_checkout') return { why: 'check out a pull request on a new branch in a new worktree', command: 'github op: pr_checkout' };
 return '';
}

export default function ompGitGuard(pi) {
 pi.on('tool_call', (event, ctx) => {
  const r = toolCallReason(event?.toolName, event?.input, ctx?.cwd || process.cwd());
  return r ? { block: true, reason: guardMessage(r) } : undefined;
 });
}

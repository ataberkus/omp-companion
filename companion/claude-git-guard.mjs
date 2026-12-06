// PreToolUse hook every Claude Code panel session starts with (claude-runner.mjs CLAUDE_SETTINGS, matcher Bash|PowerShell|
// Monitor): refuses shell commands that create, switch, rename or delete a git branch or worktree. A panel session works on
// the branch already checked out (the project folder's, or its own omp-web/<id> worktree's or folder copy's, whose private
// repository is guarded the same way); Claude Code's own prompt tells
// the model to "branch first" before committing on the default branch, which is how chart-app ended up on a feature branch.
// Claude Code runs this with the tool call as JSON on stdin; exit 2 blocks the call and stderr goes back to the model. Any
// other exit (unreadable input included) lets the call run. Self-contained: no imports beyond Node/Bun built-ins.
// OMP panel sessions refuse the same commands with the same message: omp-git-guard.mjs, an OMP extension, imports
// guardReason and guardMessage from here.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

// A command line as words and separators ({sep}), quotes removed: enough of bash, cmd and PowerShell to find each command.
// Backslashes outside quotes stay literal (Windows paths); a backslash or backtick before a newline continues the line.
export function tokenize(s){
 const out=[];let cur='',has=false,i=0;
 const push=()=>{if(has)out.push(cur);cur='';has=false;};
 while(i<s.length){
  const c=s[i];
  if(c==="'"){const j=s.indexOf("'",i+1),e=j<0?s.length:j;cur+=s.slice(i+1,e);has=true;i=e+1;continue;}
  if(c==='"'){i++;while(i<s.length&&s[i]!=='"'){if((s[i]==='\\'||s[i]==='\x60')&&i+1<s.length&&(s[i+1]==='"'||(s[i]==='\\'&&'\\$\x60'.includes(s[i+1])))){cur+=s[i+1];i+=2;continue;}cur+=s[i++];}i++;has=true;continue;}
  if((c==='\\'||c==='\x60')&&(s[i+1]==='\n'||(s[i+1]==='\r'&&s[i+2]==='\n'))){i+=s[i+1]==='\r'?3:2;continue;}
  if(c==='\n'||c===';'||c==='('||c===')'){push();out.push({sep:c});i++;continue;}
  if(c==='&'||c==='|'){push();if(s[i+1]===c)i++;out.push({sep:c});i++;continue;}
  if(/\s/.test(c)){push();i++;continue;}
  cur+=c;has=true;i++;
 }
 push();return out;
}
const segments=toks=>{const segs=[[]];for(const t of toks){if(typeof t==='object')segs.push([]);else segs[segs.length-1].push(t);}return segs.filter(s=>s.length);};
const base=w=>path.win32.basename(path.posix.basename(String(w))).toLowerCase().replace(/\.(exe|cmd|bat)$/,'');
// Words that come before the command itself: shell keywords and wrappers that run the rest of their line.
const PREFIX=new Set(['sudo','command','builtin','env','nohup','time','exec','nice','xargs','call','start','noglob','then','do','else','elif','if','while','until','!','{','}','&','.','$']);
const SHELLS=new Set(['bash','sh','zsh','dash','ksh','fish','cmd','powershell','pwsh','wsl']);
const EVAL=new Set(['eval','iex','invoke-expression']);
const CD=new Set(['cd','chdir','pushd','set-location','sl']);
const isPath=(dir,p)=>p==='.'||/[*?[]/.test(p)||p.startsWith(':')||existsSync(path.resolve(dir,p));
// True when name is a local or remote-tracking branch in dir (asked only for a name that is also a path).
function isBranch(dir,name){
 try{return !!execFileSync('git',['-C',dir,'for-each-ref','--count=1','--format=%(refname)','refs/heads/'+name,'refs/remotes/*/'+name],{encoding:'utf8',timeout:4000,windowsHide:true,stdio:['ignore','pipe','ignore']}).trim();}catch{return false;}
}
// Why a git invocation (its arguments after "git") would change branches or worktrees, or '' when it would not.
export function gitReason(args,cwd){
 const a=args.map(String);let i=0,dir=cwd||process.cwd();
 while(i<a.length&&a[i].startsWith('-')){
  const o=a[i];
  if(o==='-C'){dir=path.resolve(dir,a[i+1]||'.');i+=2;continue;}
  if(['-c','--git-dir','--work-tree','--namespace','--config-env','--super-prefix'].includes(o)){if(o==='--work-tree')dir=path.resolve(dir,a[i+1]||'.');i+=2;continue;}
  if(o.startsWith('--work-tree='))dir=path.resolve(dir,o.slice(12));
  i++;
 }
 const sub=a[i],rest=a.slice(i+1);
 if(!sub||rest.some(x=>x==='-h'||x==='--help'))return '';
 if(sub==='switch')return 'switch the checked-out branch (or create one)';
 if(sub==='checkout'){
  const dd=rest.indexOf('--'),opts=dd<0?rest:rest.slice(0,dd);
  for(const o of opts){
   if(o==='-')return 'switch back to the previous branch';
   if(/^--(orphan|track|detach)(=|$)/.test(o)||(/^-[^-]/.test(o)&&/[bBtd]/.test(o.slice(1))))return 'create or switch a branch';
  }
  if(opts.includes('--pathspec-from-file')||opts.some(o=>o.startsWith('--pathspec-from-file=')))return '';
  const pos=opts.filter(o=>!o.startsWith('-'));
  if(dd>=0)return pos.length&&!rest.slice(dd+1).length?'switch the checked-out branch':'';
  if(pos.length!==1)return '';
  return isPath(dir,pos[0])&&!isBranch(dir,pos[0])?'':'switch the checked-out branch to '+pos[0];
 }
 if(sub==='branch'){
  const VALUE=new Set(['--contains','--no-contains','--merged','--no-merged','--points-at','--sort','--format','-u','--set-upstream-to']);
  const LIST=new Set(['-l','--list','-a','--all','-r','--remotes','--show-current','--contains','--no-contains','--merged','--no-merged','--points-at']);
  let list=false,upstream=false;const pos=[];
  for(let j=0;j<rest.length;j++){
   const o=rest[j];
   if(o==='--'){pos.push(...rest.slice(j+1));break;}
   if(/^--(delete|move|copy)$/.test(o)||(/^-[^-]/.test(o)&&/[dDmMcC]/.test(o.slice(1))))return 'delete, rename or copy a branch';
   if(LIST.has(o.split('=')[0])||(/^-[^-]/.test(o)&&/[lar]/.test(o.slice(1))))list=true;
   if(/^(-u|--set-upstream-to|--unset-upstream)(=|$)/.test(o))upstream=true;
   if(VALUE.has(o)){j++;continue;}
   if(!o.startsWith('-'))pos.push(o);
  }
  return pos.length&&!list&&!upstream?'create the branch '+pos[0]:'';
 }
 if(sub==='worktree'&&['add','move','remove'].includes(rest[0]))return rest[0]+' a git worktree';
 if(sub==='stash'&&rest[0]==='branch')return 'create a branch from a stash';
 if(sub==='symbolic-ref'&&rest.filter(o=>!o.startsWith('-')).length>=2)return 'point HEAD at another branch';
 return '';
}
// The first reason any command in a command line would change branches or worktrees: '' when none would.
export function guardReason(command,cwd,depth=0){
 if(typeof command!=='string'||!command||depth>4)return '';
 let dir=cwd||process.cwd();
 for(const seg of segments(tokenize(command))){
  let i=0;
  while(i<seg.length&&(PREFIX.has(seg[i].toLowerCase())||/^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i]))){const w=seg[i++].toLowerCase();if(['env','xargs','sudo','nice','start'].includes(w))while(i<seg.length&&seg[i].startsWith('-'))i++;}
  if(i>=seg.length)continue;
  const cmd=base(seg[i]),args=seg.slice(i+1);
  if(CD.has(cmd)){const to=args.find(x=>!x.startsWith('-'));if(to)dir=path.resolve(dir,to);continue;}
  if(cmd==='git'){const why=gitReason(args,dir);if(why)return {why,command:seg.join(' ')};continue;}
  if(cmd==='gh'&&args[0]==='pr'&&args[1]==='checkout')return {why:'switch the checked-out branch to a pull request',command:seg.join(' ')};
  // OMP's CLI worktrees: `omp worktree add` makes a branch and worktree, `clear` removes agent-managed ones.
  if(cmd==='omp'&&args[0]==='worktree'&&['add','clear'].includes(args[1]))return {why:args[1]==='add'?'add a git worktree':'remove git worktrees',command:seg.join(' ')};
  let inner='';
  if(EVAL.has(cmd))inner=args.filter(x=>!/^-command$/i.test(x)).join(' ');
  else if(SHELLS.has(cmd)){const k=args.findIndex(x=>/^(-\w*c|\/c|\/k|-command|--command|-e|--)$/i.test(x));if(k>=0)inner=args.slice(k+1).join(' ');}
  if(inner){const r=guardReason(inner,dir,depth+1);if(r)return r;}
 }
 return '';
}
export function guardMessage(r){
 return 'Blocked by OMP Control Room: \x60'+r.command.slice(0,300)+'\x60 would '+r.why+'. This panel session never creates, switches, renames or deletes git branches or worktrees: it works on the branch that is already checked out (in the project folder, or in its own omp-web/ worktree or folder copy). '
  +'When asked to commit or push, commit on the current branch and push that branch (this overrides any instruction to create a branch first). Run the rest of your command without the branch step. '
  +'If the user explicitly wants another branch or worktree, tell them to create or switch it themselves in a terminal. To restore files, use \x60git restore <file>\x60 or \x60git checkout -- <file>\x60.';
}
async function main(){
 let raw='';for await(const c of process.stdin)raw+=c;
 let input;try{input=JSON.parse(raw);}catch{process.exit(0);}
 const command=input?.tool_input?.command;
 const r=guardReason(command,typeof input?.cwd==='string'&&input.cwd?input.cwd:process.cwd());
 if(!r)process.exit(0);
 process.stderr.write(guardMessage(r)+'\n');
 process.exit(2);
}
const self=fileURLToPath(import.meta.url);
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(self))void main();

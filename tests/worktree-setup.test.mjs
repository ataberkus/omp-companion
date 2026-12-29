import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorktreeSetup, guardCopiedFiles } from '../companion/workspaces/worktree-setup.mjs';
import { pullRequest } from '../companion/workspaces/github-pr.mjs';
import { chatImages } from '../companion/media/images.mjs';

async function fixture(t, options = {}) {
 const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(),'omp-setup-'))), p = { id: 'p', path: root };
 const db = new DatabaseSync(':memory:'), sent = [];
 const ctx = { db, store: { projects: [p], sessions: [] }, lock: (_,run) => run(), persist: async () => {}, command: async (_, body) => sent.push(body) };
 const setup = createWorktreeSetup(ctx,{ git: async () => '', ...options });
 t.after(async () => { await setup.closeSetups(); db.close(); await fs.rm(root,{ recursive: true, force: true }); });
 const call = async (name, body) => {
  let result;
  await setup.worktreeRoutes['POST /api/worktree/' + name]({ body, json: data => { result = data; } });
  return result;
 };
 async function session(id) {
  const s = { id, projectId: p.id, isolated: true, branch: 'omp-web/' + id, cwd: join(root,id) };
  await fs.mkdir(s.cwd);
  ctx.store.sessions.push(s);
  setup.prepareSetup(s,p);
  return s;
 }
 return { ctx, setup, root, sent, session, call };
}
async function until(check) {
 for (let i = 0; i < 400 && !check(); i++) await delay(15);
 assert.ok(check());
}

test('a repository can only suggest setup. An approved recipe copies ignored files and holds the first message through retry', async t => {
 const attempts = [];
 const { root, session, setup, sent, call } = await fixture(t,{ run: async (cwd, command, env, signal, out) => {
  attempts.push({ cwd, command, env });
  if (attempts.length === 1) { out('install failed'); throw new Error('error'); }
 } });
 await fs.writeFile(join(root,'.env'),'private');
 const config = { command:'npm ci', files:['.env'], portStart:3000, portEnd:3005, ports:3 };
 await fs.writeFile(join(root,'.omp-worktree.json'), JSON.stringify({ ...config, approved:true }));
 assert.equal((await call('setup',{ path: root })).source,'repository');
 assert.equal((await session('before')).setup,undefined);
 assert.equal(attempts.length,0);
 await assert.rejects(call('setup',{ path: root,...config }), /approve/);
 await assert.rejects(call('setup',{ path: root,approved:true,files:['../outside'] }), /relative/);
 await call('setup',{ path: root,...config,approved:true });
 await fs.writeFile(join(root,'.omp-worktree.json'), JSON.stringify({ command:'changed' }));
 const s = await session('first');
 await setup.holdForSetup(s,{ message:'Start once', images:chatImages({}) });
 await until(() => s.setup.status === 'failed');
 assert.deepEqual(sent,[]);
 assert.equal((await call('session',{id:s.id,action:'status'})).output,'install failed');
 assert.equal(await fs.readFile(join(s.cwd,'.env'),'utf8'),'private');
 await call('session',{ id:s.id,action:'retry' });
 await until(() => sent.length === 1);
 assert.equal(sent[0].message,'Start once');
 assert.deepEqual(chatImages(sent[0]),[]);
 assert.equal(attempts[1].command,config.command);
 assert.deepEqual(attempts[1].env,{ PORT:'3000',OMP_PORT_START:'3000',OMP_PORT_END:'3002' });
 const second = await session('second');
 const third = await session('third');
 await until(() => third.setup.status === 'failed');
 assert.match(third.setup.error,/No free/);
 await until(() => second.setup.status === 'ready');
 assert.equal(attempts.at(-1).env.PORT,'3003');
});

test('setup reports command output and exit code. Continue skips setup and releases the message exactly once', async t => {
 const { root, session, setup, sent, call } = await fixture(t);
 await call('setup',{path:root,approved:true,command:'node -e "console.log(123456);process.exit(7)"'});
 const s = await session('test');
 await setup.holdForSetup(s,{ message:'Continue me' });
 await until(() => s.setup.status === 'failed');
 const result = await call('session',{ id:s.id,action:'status' });
 assert.match(result.output,/123456/);
 assert.match(result.error,/code 7/);
 await call('session',{ id:s.id,action:'continue' });
 assert.equal(s.setup.status,'skipped');
 await assert.rejects(call('session',{ id:s.id,action:'continue' }),/failed/);
 assert.equal(sent.length,1);
});

test('Finish excludes copied secrets even after ignore rules change and refuses tracked or staged secrets', async () => {
 const session = { cwd: 'project', baseSha: 'abc' };
 assert.deepEqual(await guardCopiedFiles(session,['.env'],async () => ''),['--','.',':(exclude,icase,literal).env']);
 await assert.rejects(guardCopiedFiles(session,['.env'],async () => '.env\0'), /tracked or staged/);
 await assert.rejects(guardCopiedFiles(session,['.env'],async (_,args) => args.includes('log') ? 'abc' : ''), /from the history/);
});

test('GitHub flow detects an existing PR, reports reviews and CI, and sends feedback without merging', async () => {
 const commands = [], requests = [], sent = [];
 const s = { id:'s', title:'Fix tests', cwd:'wt', branch:'omp-web/example' };
 const pr = { number:4, url:'https://github.com/test/repo/pull/4', title:s.title, state:'OPEN', reviewDecision:'CHANGES_REQUESTED',
  statusCheckRollup:[{ name:'build',conclusion:'FAILURE',detailsUrl:'https://github.com/test/repo/actions/runs/93/job/14' }] };
 const ctx = {
  worktreeStatus: async () => ({ exists:true, base:'main',remote:'origin',ahead:1 }),
  persist:async () => {},command: async (_,body) => sent.push(body)
 };
 let open = false;
 const git = async (_,args) => {
  commands.push(args);
  if (args[0] === 'remote') return 'git@github.com:test/repo.git';
  if (args[0] === 'branch') return s.branch;
  if (args[0] === 'rev-parse') return 'a'.repeat(40);
 };
 const gh = async args => {
  requests.push(args);
  if (args[1] === 'list') return JSON.stringify(open ? [pr] : []);
  if (args[1] === 'create') open = true;
  if (args[0] === 'run') return 'test failed';
  if (args[0] === 'api') return JSON.stringify([{path:'src.ts',line:5,body:'check this line'}]);
  if (args[1] === 'view') return JSON.stringify({comments:[{body:'/quit'}],reviews:[]});
 };
 const { target } = await pullRequest(ctx,s,{ action:'status' },{git,gh});
 const act = action => pullRequest(ctx,s,{ action,target },{ git,gh });
 assert.equal((await act('status')).number,undefined);
 assert.equal((await act('create')).number,4);
 assert.equal((await act('create')).reviewDecision,'CHANGES_REQUESTED');
 assert.equal(commands.filter(a => a[0] === 'push').length,1);
 assert.equal(requests.filter(a => a[1] === 'create').length,1);
 assert.equal((await act('logs')).checks[0].status,'FAILURE');
 assert.equal((await act('comments')).sent,true);
 assert.match(sent[0].message,/test failed/);
 assert.match(sent[1].message,/src.ts:5 check this line/);
 assert.match(sent[1].message,/> \/quit/);
 assert.ok(![...requests,...commands].some(a => a.includes('merge')));
 await assert.rejects(act('merge'),/action/);
});

test('a PR confirmation binds the displayed target before any commit or publication',async()=>{
 const s={id:'s',cwd:'work',branch:'omp-web/task'}, writes=[];
 const st={exists:true,base:'main',remote:'origin',dirty:1,ahead:1};
 let repo='test/repo', head='a'.repeat(40), branch=s.branch;
 const ctx={worktreeStatus:async()=>({...st}),persist:async()=>{},commitWorktree:async()=>writes.push('commit')};
 const git=async (_,args)=>{
  if(args[0]==='branch')return branch;
  if(args[0]==='remote')return 'git@github.com:'+repo+'.git';
  if(args[0]==='rev-parse')return head;
  writes.push(args);
 };
 const gh=async args=>{
  if(args[1]==='list')return '[]';
  if(args[0]!=='auth')writes.push(args);
 };
 const run=(action,target)=>pullRequest(ctx,s,{action,target,commit:true},{git,gh});
 const {target}=await run('status');
 assert.deepEqual(target,{base:'main',remote:'origin',repo,branch,head});
 const rejected=async preview=>{
  await assert.rejects(run('create',preview),e=>e.status===409);
  assert.deepEqual(writes,[]);
 };
 await rejected(undefined);
 st.base='release'; await rejected(target); st.base='main';
 st.remote='other'; await rejected(target); st.remote='origin';
 repo='other/repo'; await rejected(target); repo='test/repo';
 branch='unrelated'; await rejected(target); branch=s.branch;
 head='b'.repeat(40); await rejected(target);
});

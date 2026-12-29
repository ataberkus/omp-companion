import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as tick } from 'node:timers/promises';
import { createCrossEngine } from '../companion/sessions/cross-engine.mjs';
import { engineById } from '../companion/engines/index.mjs';
import { enhanceArgs } from '../companion/enhance/enhance.mjs';

async function fixture(t) {
 const dir = await mkdtemp(join(tmpdir(), 'omp-comparison-'));
 t.after(() => rm(dir, { force:true, recursive:true }));
 const source = { id:'origin', title:'Source', cwd:dir, status:'paused', projectId:'p', messages:[{id:'first',role:'user',text:'Build a demo'}] };
 const store = { sessions:[source], projects:[{id:'p',path:dir}] };
 const prompts = [], removed = [], reviews = [];
 const ctx = {
  store, budget:{blocked:()=>false}, async lock(id, fn) { return fn(); },
  async persist() {}, scheduleSave() {}, cancelResume() {},
  modelChoice:() => ({selector:'',thinking:''}),
  append(s,role,text) { const m = {id:randomUUID(),role,text}; s.messages.push(m); return m; },
  async createSession(project, options) {
   const child = { id:randomUUID(), title:options.title, cwd:await mkdtemp(join(project.path,'trial-')), isolated:options.isolate,
    messages:[], status:'paused', createdAt:new Date().toISOString() };
   store.sessions.push(child);
   return child;
  },
  async command(s, body) {
   if (body.type === 'engine') return engineById(body.engine).activate(ctx,s);
   assert.equal(body.type,'prompt');
   prompts.push({id:s.id, ...body});
   s.messages.push({id:randomUUID(),role:'tool',tool:{files:[{path:join(s.cwd,'main'),diff:'+1|demo'}]}});
   s.status = 'review'; s.cost = 0.21;
  },
  async finishWorktree(s, action) {
   assert.equal(action,'delete');
   assert.ok(s.isolated);
   removed.push(s.id); s.worktreeRemoved = new Date().toISOString();
  },
  async startReadOnlyReview(s, engine, input) {
   reviews.push({id:s.id,engine:engine.id,input});
   return {id:randomUUID(),status:'done',text:'Check the error path',closed:Promise.resolve()};
  },
 };
 const svc = createCrossEngine(ctx);
 async function failure(error = 'Usage limit reached') {
  source.status = 'error'; source.error = error;
  svc.onFailure(source); svc.onFailure(source);
  await tick(); await tick();
 }
 return {svc,ctx,source,store,prompts,removed,reviews,failure};
}

test('the same task runs in isolated sessions, and only the selected comparison can be cleaned up', async t => {
 const {svc,store,prompts,removed} = await fixture(t);
 const body = {session:'origin',engines:['omp','claude','codex','agy'],task:'Implement the demo'};
 await assert.rejects(svc.compare({...body, engines:['omp','omp']}), /distinct/);
 await assert.rejects(svc.compare({...body,task:'/command'}), /plain text/);
 const {entries} = await svc.compare(body);
 assert.deepEqual(entries.map(e => e.engine),body.engines);
 assert.deepEqual(entries.map(e => e.error),Array(4).fill(undefined));
 assert.deepEqual(prompts.map(p => p.message),Array(4).fill(body.task));
 assert.equal(new Set(store.sessions.map(s => s.cwd)).size,5);
 assert.ok(store.sessions.slice(1).every(s => s.isolated));
 assert.deepEqual(entries.map(e => e.cost),[.21,.21,.21,undefined]);
 assert.ok(entries.every(e => e.elapsedMs >= 0 && e.files[0].diff === '+1|demo'));
 await assert.rejects(svc.compare(body), /existing comparison/);
 const choice = { session:'origin', winner:entries[2].id };
 await assert.rejects(svc.choose({...choice,winner:'origin'}), /current/);
 assert.equal((await svc.choose(choice)).winner,choice.winner);
 assert.deepEqual(removed, []);
 store.sessions[1].status = 'running';
 await assert.rejects(svc.choose({...choice,cleanup:true}), /Stop the other/);
 assert.deepEqual(removed, []);
 store.sessions[1].status = 'review';
 await svc.choose({...choice,cleanup:true});
 await svc.choose({...choice,cleanup:true});
 assert.deepEqual(removed,entries.filter(e => e.id !== choice.winner).map(e => e.id));
});

test('send review findings once and only while the reviewed diff is current', async t => {
 const {ctx,svc,source,prompts,reviews} = await fixture(t);
 source.setup = { status:'ready' };
 ctx.protectFiles = async () => [];
 ctx.copiedFiles = () => ['private/key.txt'];
 const files = [{path:'main',diff:'edit1'},{path:'.env',diff:'secret'},{path:join(source.cwd,'PRIVATE','Key.txt'),diff:'copied secret'}];
 source.messages.push({role:'tool',tool:{files}});
 const req = {session:'origin',engine:'claude'};
 await assert.rejects(svc.review({...req,engine:'omp'}), /different engine/);
 const reviewId = (await svc.review(req)).id;
 await tick();
 assert.match(reviews[0].input,/edit1/);
 assert.doesNotMatch(reviews[0].input,/secret|Build a demo/);
 files[0].diff = 'edited later';
 await assert.rejects(svc.requestChanges({...req,reviewId}), /changed after review/);
 assert.equal(prompts.length,0);
 const second = await svc.review(req);
 await tick();
 await svc.requestChanges({...req,reviewId:second.id});
 await assert.rejects(svc.requestChanges({...req,reviewId:second.id}), /cannot be sent/);
 assert.equal(prompts.length,1);
 assert.match(prompts[0].message,/Check the error path/);
 const args = enhanceArgs({images:[],review:true,guard:'guard.mjs'});
 assert.ok(args.includes('--no-tools') && !args.includes('-e'), 'OMP refuses --no-tools together with an extension');
});

test('quota transfer is off by default and a one-time transfer pauses before paid usage', async t => {
 const {svc,source,prompts,failure} = await fixture(t);
 await failure();
 assert.equal(source.engine,undefined);
 const request = {session:'origin',engine:'claude'};
 await svc.quotaHandoff(request);
 await failure('429 too many requests');
 assert.equal(source.engine,undefined);
 await failure();
 assert.equal(source.engine,'claude');
 assert.equal(source.quotaHandoff,undefined);
 assert.deepEqual(source.quotaPending,{engine:'claude',lastId:'first'});
 assert.equal(prompts.length,0);
 assert.match(source.messages.at(-1).text,/No prompt sent/);
 await assert.rejects(svc.quotaHandoff({...request,approve:true,lastId:'old'}),/no matching transfer/);
 await svc.quotaHandoff({...request,approve:true,lastId:'first'});
 await assert.rejects(svc.quotaHandoff({...request,approve:true}),/no matching transfer/);
 assert.equal(prompts.length,1);
 assert.match(prompts[0].message,/Build a demo/);
});

test('explicit advance consent cannot bypass a spending limit and applies only once', async t => {
 const {ctx,svc,source,prompts,failure} = await fixture(t);
 await svc.quotaHandoff({session:'origin',engine:'codex',allowMetered:true});
 ctx.budget.blocked = () => true;
 await failure('insufficient_quota');
 assert.equal(source.engine,undefined);
 assert.equal(prompts.length,0);
 assert.match(source.messages.at(-1).text,/spending limit/);
 ctx.budget.blocked = () => false;
 await failure('insufficient credits');
 assert.equal(source.engine,'codex');
 assert.equal(source.quotaHandoff,undefined);
 assert.equal(source.quotaPending,undefined);
 await failure();
 assert.equal(prompts.length,1);
 assert.ok(source.messages.some(m => /charges were approved/.test(m.text)));
});

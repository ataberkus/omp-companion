// Keep a durable high-water mark for each engine and hour. The Spend rollups
// catch up later, so the same reported charge is never added a second time.
import { engineFor, engines } from '../engines/index.mjs';
import { error } from '../core/util.mjs';

const hour = ms => Math.floor(ms/3600000)*3600000;
const types = new Set(['prompt','follow_up','steer','interrupt','edit_last','regenerate','send_follow_up','subagent_message','subagent_steer','btw','handoff','compact','plan_approve']);
const routes = new Set(['/api/enhance','/api/compare','/api/review','/api/review/changes']);
export function sendsWork(path, body) {
 if (routes.has(path)) return true;
 if (path==='/api/quota-handoff') return body.approve === true;
 if (path==='/api/worktree/pr') return ['logs','comments'].includes(body.action);
 if (path==='/api/worktree/session') return ['retry','continue'].includes(body.action);
 if (path.endsWith('/command')) return types.has(body.type);
 if (path==='/api/quick-start'||path==='/api/sessions'||path.endsWith('/resume')) return !!(body.prompt||body.message||body.images?.length||body.pdfs?.length);
 return false;
}
export function createBudget(ctx) {
 const {db} = ctx;
 db.exec(`CREATE TABLE IF NOT EXISTS budgets(id INTEGER PRIMARY KEY, daily REAL NOT NULL, monthly REAL NOT NULL);
 CREATE TABLE IF NOT EXISTS budget_hours(at INTEGER, engine TEXT, amount REAL NOT NULL, PRIMARY KEY(at,engine));`);
 let limits = db.prepare('SELECT daily,monthly FROM budgets WHERE id=1').get() || {daily:0,monthly:0};
 const increment = db.prepare('INSERT INTO budget_hours VALUES(?,?,?) ON CONFLICT(at,engine) DO UPDATE SET amount=amount+excluded.amount');
 const reconcile = db.prepare('INSERT INTO budget_hours VALUES(?,?,?) ON CONFLICT(at,engine) DO UPDATE SET amount=MAX(amount,excluded.amount)');
 const totals = db.prepare('SELECT TOTAL(CASE WHEN at>=? THEN amount ELSE 0 END) AS today,TOTAL(amount) AS month FROM budget_hours WHERE at>=? AND at<=?');
 const missing = new Set(Object.values(engines).filter(e=>!e.capabilities.reportsCost).map(e=>e.name));
 const enabled = () => limits.daily>0 || limits.monthly>0;
 let unavailable=false, loading, last, timer;
 function report() {
  const now = new Date(), midnight = new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();
  const sum = totals.get(midnight,new Date(now.getFullYear(),now.getMonth(),1).getTime(),+now);
  const day={limit:limits.daily,spent:sum.today},month={limit:limits.monthly,spent:sum.month};
  const reaches = fraction => [day,month].some(x=>x.limit>0 && x.spent>=x.limit*fraction);
  const unsafe = unavailable && enabled();
  return {day,month,warning:unsafe||reaches(0.8),blocked:unsafe||reaches(1),unknown:[...missing],unavailable};
 }
 const blocked = () => enabled() && report().blocked;
 function notify() {
  const status = report(), level = status.blocked ? 2 : status.warning ? 1 : 0;
  if (level !== last) {
   if (level) ctx.activity(null,level===2?'Budget reached. Automatic tasks are paused.':'80% of your spending limit has been reached.','warning');
   for (const runner of ctx.runners.values()) void runner.setBudgetBlocked?.(status.blocked).catch(()=>{});
   last=level;
  }
  ctx.stateChanged?.();
 }
 function charge(s,cost) {
  const engine = engineFor(s);
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost<0) { missing.add(engine.name); return; }
  if (cost>0) {
   try { increment.run(hour(Date.now()),engine.id,cost); }
   catch { unavailable=true; console.error('Could not persist the spending total. Automatic work is paused when limits are enabled.'); }
   if (enabled()) notify();
  }
 }
 function refresh() {
  if (loading) return loading;
  loading=(async()=>{
   try {
    const {rows}=await ctx.spend(false), now = new Date(), since = +new Date(now.getFullYear(),now.getMonth(),1);
    const buckets=new Map();
    for (const {at,model,cost} of rows) {
     if (at<since || !Number.isFinite(at) || !Number.isFinite(cost) || cost<=0) continue;
     const engine=({'claude-code':'claude',codex:'codex',agy:'agy'})[String(model).split('/')[0]] || 'omp';
     const id=hour(at)+'/'+engine;
     buckets.set(id,(buckets.get(id)||0)+cost);
    }
    for (const [id,amount] of buckets) {
     const [at,engine]=id.split('/');
     reconcile.run(Number(at),engine,amount);
    }
    unavailable=false;
   } catch { unavailable=true; }
   notify();
  })().finally(()=>{loading=null;});
  return loading;
 }
 function arm() {
  clearInterval(timer);
  if (enabled()) { timer=setInterval(refresh,60000); timer.unref(); }
 }
 return {
  blocked, charge, report, state:()=>enabled()?report():undefined,
  async start(){arm();if(enabled())await refresh();},
  async close(){clearInterval(timer);await loading;},
  routes:{
   'GET /api/budget':async ({json})=>{await refresh();json(report());},
   'POST /api/budget':async ({body,json})=>{
    const {daily,monthly}=body;
    if (![daily,monthly].every(n=>Number.isFinite(n)&&n>=0&&n<=1e9)) throw error('Enter daily and monthly limits in USD. Use zero to turn a limit off.');
    db.prepare('INSERT OR REPLACE INTO budgets VALUES(1,?,?)').run(daily,monthly);
    limits={daily,monthly};
    arm();await refresh();json(report());
   },
  },
 };
}

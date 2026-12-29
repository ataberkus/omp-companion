// Recurrence belongs to the companion so every engine gets the same catch-up
// behaviour. Only a saved prompt can run. HTTP hook deliveries carry no instructions.
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { engineFor } from '../engines/index.mjs';
import { error } from '../core/util.mjs';

const digest = value => createHash('sha256').update(value).digest();
const allowed = new Set(['pause','enable','rotate','revoke','delete','run']);
const minute = 60000;
export function createAutomations(ctx) {
 const { db, store } = ctx;
 db.exec(`CREATE TABLE IF NOT EXISTS automations(
  id TEXT PRIMARY KEY, session TEXT NOT NULL, engine TEXT NOT NULL, name TEXT NOT NULL,
  prompt TEXT NOT NULL, minutes INTEGER NOT NULL, due INTEGER, enabled INTEGER DEFAULT 1,
  last INTEGER, result TEXT, hook BLOB
 )`);
 // Remove the saved prompt and revoke any key when its conversation goes away.
 db.exec(`CREATE TRIGGER IF NOT EXISTS remove_tasks AFTER DELETE ON transcripts BEGIN
   DELETE FROM automations WHERE session=old.session;
 END;`);
 const get = db.prepare('SELECT * FROM automations WHERE id=?');
 const all = db.prepare('SELECT * FROM automations ORDER BY rowid DESC');
 const pending = db.prepare('SELECT id FROM automations WHERE enabled=1 AND due<=? ORDER BY due');
 const setStatus = db.prepare('UPDATE automations SET result=? WHERE id=?');
 const find = id => store.sessions.find(s => s.id === id && !s.deleted && !s._deleting && !s.worktreeRemoved && !s.hidden);
 const view = ({hook, ...row}) => ({...row,enabled:!!row.enabled,hasKey:!!hook});
 const running = new Set();
 let interval, ticking, stopped = false;

 async function execute(id, origin, token) {
  const task = get.get(id);
  if (origin === 'hook' && !(task?.hook && token && timingSafeEqual(digest(token),task.hook))) {
   await new Promise(r => setTimeout(r,350));
   throw error('Invalid or revoked webhook key.',401);
  }
  if (!task) throw error('Task not found.',404);
  if (running.has(id)) throw error('The task is already starting.',409);
  running.add(id);
  try {
   return await ctx.lock(task.session, async () => {
    const row = get.get(id), s = find(task.session);
    if (!row || !s || !row.enabled || stopped || ctx.closing || ctx.handingOver) throw error('This task is paused or its session is unavailable.',409);
    if (origin === 'hook' && (!row.hook || !timingSafeEqual(digest(token),row.hook))) throw error('Webhook revoked.',401);
    if (origin === 'schedule' && (!row.due || row.due > Date.now())) return;
    if (engineFor(s).id !== row.engine) throw error('The session changed engines. Create a new task for this engine.',409);
    if (ctx.budget.blocked()) { setStatus.run('Waiting for budget',id); throw error('Automatic work is paused by the spending limit.',origin==='manual'?409:402); }
    if (['running','queued'].includes(s.status) || s._task || s._bash || s.copying || s.uiRequests?.length ||
        s.queuedMessages?.length || (s.setup && !['ready','skipped'].includes(s.setup.status))) {
     setStatus.run('Waiting for the session',id);
     throw error('The session is busy.',409);
    }
    // Claim the occurrence before dispatch. After an interrupted send we do not
    // know whether the agent received it and must never replay it on startup.
    const now = Date.now(), step = row.minutes * minute;
    const due = origin === 'schedule' ? row.due + (Math.floor((now-row.due)/step)+1)*step : row.due;
    db.prepare("UPDATE automations SET due=?,last=?,result='Delivery unconfirmed' WHERE id=?").run(due,now,id);
    const who = {id:origin+':'+id};
    try {
     ctx.append(s,'system',`Automation · ${row.name} (${origin})`);
     await ctx.command(s,{type:'prompt',message:row.prompt});
     if (s.status==='error') throw error('The engine refused the task. Check the session.',409);
     setStatus.run('Sent',id);
     ctx.access.record(who,'automation/run',s.id,202);
     return {ok:true};
    } catch {
     setStatus.run('Check session before retrying',id);
     ctx.access.record(who,'automation/run',s.id,409);
     throw error('Could not verify delivery. Check the session before retrying.',409);
    }
   });
  } finally { running.delete(id); }
 }
 async function manage(body) {
  const {action} = body;
  if (action === 'create') {
   const s = find(body.sessionId);
   if (!s) throw error('Select an existing session.',404);
   if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length>100000) throw error('Save a prompt up to 100,000 characters.');
   const name = typeof body.name === 'string' ? body.name.trim() : '';
   if (!name || name.length>120) throw error('Enter a task name up to 120 characters.');
   const minutes = body.minutes;
   if (!Number.isSafeInteger(minutes) || minutes<0 || minutes>525600) throw error('Choose a whole number of minutes between 1 and 525600, or 0 for webhook only.');
   const due = minutes ? (body.first || Date.now()+minutes*minute) : null;
   if (minutes && (!Number.isSafeInteger(due) || due<=0 || due>8640000000000000)) throw error('Choose a start time.');
   const id = randomUUID();
   db.prepare('INSERT INTO automations(id,session,engine,name,prompt,minutes,due) VALUES(?,?,?,?,?,?,?)')
    .run(id,s.id,engineFor(s).id,name,body.prompt.trim(),minutes,due);
   return view(get.get(id));
  }
  const row = get.get(String(body.id));
  if (!row || !allowed.has(action)) throw error('Task or action not found.',404);
  if (action === 'run') return execute(row.id,'manual');
  if (action === 'delete') db.prepare('DELETE FROM automations WHERE id=?').run(row.id);
  else if (action === 'rotate' || action === 'revoke') {
   const key = action === 'rotate' ? 'hook_'+randomBytes(32).toString('base64url') : null;
   db.prepare('UPDATE automations SET hook=? WHERE id=?').run(key ? digest(key) : null,row.id);
   if (key) return {id:row.id,key};
  } else db.prepare('UPDATE automations SET enabled=? WHERE id=?').run(action==='enable'?1:0,row.id);
  return {ok:true};
 }
 async function tick() {
  if (stopped || ctx.closing || ticking) return;
  ticking = (async () => {
   for (const {id} of pending.all(Date.now())) {
    if (stopped || ctx.closing) break;
    try { await execute(id,'schedule'); }
    catch (e) { if (!e.status) console.error('Scheduled work could not start. Check the task and session.'); }
   }
  })();
  try { await ticking; } finally { ticking=null; }
 }
 return {
  start() { if (interval) return; interval = setInterval(tick,15000); interval.unref(); void tick(); },
  forget(id) { db.prepare('DELETE FROM automations WHERE session=?').run(id); },
  async close() { stopped=true; clearInterval(interval); await ticking; },
  async webhook(req, id) {
   if (req.method !== 'POST') throw error('Use POST.',405);
   const token = /^Bearer (hook_[\w-]{43})$/.exec(req.headers.authorization || '')?.[1];
   let size = 0;
   for await (const chunk of req) if ((size+=chunk.length)>262144) throw error('Webhook body too large.',413);
   return execute(id,'hook',token);
  },
  routes: {
   'GET /api/automations': ({json}) => json({tasks:all.all().filter(r => find(r.session)).map(view)}),
   'POST /api/automations': async ({body,json}) => json(await manage(body)),
  },
 };
}

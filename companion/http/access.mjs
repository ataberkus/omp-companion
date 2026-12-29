// Every API request enters here before dispatch, including raw uploads and the cookie used by a PDF tab.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { error, now, syncFile, text } from '../core/util.mjs';
import { loginBackoff } from './http-errors.mjs';

const randomToken = () => randomBytes(32).toString('hex');
const digest = (key, value) => createHmac('sha256', key).update(value).digest('hex');
const matches = (a, b) => {
 const supplied = Buffer.from(a), known = Buffer.from(b);
 return supplied.length === known.length && timingSafeEqual(supplied, known);
};

// GET /commands and /usage can start a runner. Settings, drafts, files, account data,
// downloads and screen control are private. New routes default to full access.
const readable = new Set([
 '/api/protocol', '/api/state', '/api/instance', '/api/activity', '/api/tailscale',
 '/api/search/messages', '/api/search/history',
 '/api/omp-sessions', '/api/background', '/api/transcript', '/api/search',
 ...['omp','claude','codex','agy'].flatMap(engine => ['/api/'+engine+'-sessions/preview','/api/'+engine+'-live'])
]);
function mayRead(method, path) {
 if (method === 'POST') return path === '/api/stream-ticket';
 return method === 'GET' && (readable.has(path) || /^\/api\/sessions\/[^/]+\/messages$/.test(path));
}

// Only protocol identifiers may reach the audit trail. In particular an unknown command,
// a history filename, a URL query and an arbitrary body field are never copied to it.
const commands = new Set(`abort abort_bash abort_retry advisor answer auto_approve bash branch branch_messages
 btw btw_cancel btw_history cancel_follow_up cancel_steer changes_worktree compact complete copy_cancel
 copy_text cycle_model cycle_thinking discard edit_follow_up edit_last edit_steer editor_text_applied
 engine export follow_up git_commit git_log handoff hide interrupt last_reply launch live_audio login
 login_cancel login_providers model navigate_tree new_session permission_mode plan_approve plan_mode
 plan_review predict_word predict_word_feedback pref prompt refine regenerate rename save send_follow_up
 set_label set_model stats steer stop_commands subagent_cancel subagent_message subagent_steer
 switch_session todos tree worktree_finish worktree_status`.split(/\s+/));

export async function createAccess(ctx) {
 const { db, password, options, dataDir } = ctx;
 db.exec(`
  CREATE TABLE IF NOT EXISTS devices (
   id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('full','read')),
   digest TEXT UNIQUE, lastSeen TEXT, revoked INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS device_audit (
   id INTEGER PRIMARY KEY, at TEXT, deviceId TEXT, action TEXT, sessionId TEXT, status INTEGER
  );
 `);
 const add = db.prepare('INSERT OR IGNORE INTO devices(id,name,role,digest) VALUES(?,?,?,?)');
 const register = (id,name,role,token) => add.run(id,name,role,token ? digest(ctx.token,token) : null);
 if (!password) {
  const file = join(dataDir,'connection-token');
  let saved = '';
  try { saved = (await readFile(file,'utf8')).trim(); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const prior = /^[a-f0-9]{64}$/.test(saved);
  // Keep an existing 1.x credential intact for rollback. Give the local desktop its own
  // secret so revoking the old shared credential never locks out the owner. A replayed
  // restart handoff cannot reinstate the legacy token after revocation.
  const seed = db.prepare("SELECT value FROM meta WHERE key='ownerSeed'").get()?.value;
  if (!prior) {
   saved = !seed && options.token || randomToken();
   await syncFile(file,saved);
   if (seed) db.exec("UPDATE devices SET revoked=1,digest=NULL WHERE digest IS NOT NULL");
  }
  const ownerSeed = seed || randomToken();
  ctx.token = seed === 'direct' || (!seed && !prior) ? saved : digest(ownerSeed,saved);
  if (!seed) {
   if (prior) register('legacy','Shared connection token (1.x)','full',saved);
   db.prepare("INSERT INTO meta VALUES('ownerSeed',?)").run(prior ? ownerSeed : 'direct');
  }
 } else ctx.token = password;
 register('owner',password ? 'Password' : 'This computer','full');
 register('tailnet','Tailscale','full');
 const devices = new Map(), keys = new Map(), sockets = new Map();
 function load() {
  keys.clear(); devices.clear();
  for (const {digest: key, ...row} of db.prepare('SELECT id,name,role,lastSeen,digest FROM devices WHERE revoked=0').all()) {
   const device = {...row, revocable:!!key};
   devices.set(device.id,device);
   if (key) keys.set(key,device);
  }
 }
 load();
 const slowFailure = loginBackoff();
 const seen = db.prepare('UPDATE devices SET lastSeen=? WHERE id=?');
 const insert = db.prepare('INSERT INTO device_audit(at,deviceId,action,sessionId,status) VALUES(?,?,?,?,?)');
 const active = device => !!device && devices.has(device.id);
 function watch(device,connection) {
  if (!active(device)) { connection.destroy(); return; }
  if (!device.revocable) return;
  let open = sockets.get(device.id);
  if (!open) sockets.set(device.id,open=new Set());
  open.add(connection);
  connection.once('close',()=>{
   open.delete(connection);
   if (!open.size) sockets.delete(device.id);
  });
 }
 function record(device, action, session, status) {
  const result = insert.run(now(),device.id,action,session || null,status);
  if (Number(result.lastInsertRowid)%256 === 0) db.exec('DELETE FROM device_audit WHERE id<=(SELECT max(id) FROM device_audit)-10000');
 }
 function audit(req,res,url,routes) {
  const path = url.pathname;
  const command = /^\/api\/sessions\/([^/]+)\/command$/.exec(path);
  const known = routes[req.method+' '+path] || path==='/api/video' || path==='/api/upload';
  const route = command ? 'session command' : known ? path.slice(5) : 'unknown';
  const valid = id => typeof id==='string' && ctx.store.sessions.some(s=>s.id===id) ? id : null;
  let session = valid(command?.[1]), action = route;
  req.auditBody = body => {
   if (command && commands.has(body.type)) action = body.type;
   if (route==='web-push' && ['status','subscribe','unsubscribe','test'].includes(body.action)) action += '/' + body.action;
   if (route==='worktree/setup') action += body.approved===true ? '/save' : '/read';
   if ((route==='worktree/pr'||route==='worktree/session') && ['status','create','logs','comments','retry','continue'].includes(body.action)) action += '/' + body.action;
   session ||= valid(body.sessionId) || valid(body.id) || valid(typeof body.key==='string' && body.key.startsWith('s:') && body.key.slice(2));
  };
  req.auditResult = data => { session ||= valid(data?.id) || valid(data?.sessionId); };
  res.once('finish',()=>{
   if (ctx.closing || (req.method==='GET' && !['attachment','tool-image','devices'].includes(route) && res.statusCode<400)) return;
   try { record(req.device,action,session,res.statusCode); }
   catch { console.error('Could not write the device audit entry. Check workspace database permissions and free space.'); }
  });
 }
 async function authenticate(req,url,res,routes) {
  const header = req.headers.authorization || '';
  let token = header.startsWith('Bearer ') ? header.slice(7) : '';
  // A stale cookie in a shared browser must never override a caller's explicit bearer.
  const cookie = !header && req.method==='GET' && url.pathname==='/api/attachment' && /(?:^|;\s*)omp_attach=([^;]*)/.exec(req.headers.cookie||'')?.[1];
  if (cookie) try { token = decodeURIComponent(cookie); } catch {}
  let device;
  if (token) {
   if (matches(token,ctx.token)) device=devices.get('owner');
   else if (matches(token,ctx.tailnetToken) && await ctx.fromTailnet(req)) device=devices.get('tailnet');
   else device=keys.get(digest(ctx.token,token));
  }
  if (!active(device)) {
   if ((header||cookie) && !await slowFailure(res)) throw error('Too many failed sign-in attempts. Try again later.',429);
   throw error(password ? 'Wrong password.' : 'Invalid connection token.',401);
  }
  req.device=device;
  res.setHeader('X-OMP-Role',device.role);
  watch(device,res);
  if (!device.lastSeen || Date.now()-Date.parse(device.lastSeen)>30000) {
   device.lastSeen=now();
   seen.run(device.lastSeen,device.id);
  }
  audit(req,res,url,routes);
  if (device.role!=='full' && !mayRead(req.method,url.pathname)) throw error('This device has read-only access.',403);
  return device;
 }
 const routes = {
  'GET /api/devices': async ({req,json}) => {
   const audit=db.prepare('SELECT at,deviceId,action,sessionId,status FROM device_audit ORDER BY id DESC LIMIT 100').all();
   json({current:req.device.id,devices:[...devices.values()].filter(d=>d.id!=='tailnet'||d.lastSeen),audit});
  },
  'POST /api/devices': async ({body,json}) => {
   const name=text(body.name,'Device name',80), role=body.role;
   if (!['full','read'].includes(role)) throw error('Choose full or read-only access.');
   if (devices.size>=256) throw error('Revoke an unused device before pairing another.',409);
   const token=randomToken(), id=randomUUID();
   register(id,name,role,token);
   load();
   json({device:devices.get(id),token},201);
  },
  'POST /api/devices/revoke': async ({req,body,json}) => {
   const device=devices.get(body.id);
   if (!device?.revocable) throw error('Choose a paired device.',404);
   if (device.id===req.device.id) throw error('Revoke this device from another device.',409);
   db.prepare('UPDATE devices SET revoked=1,digest=NULL WHERE id=?').run(device.id);
   load();
   for (const connection of sockets.get(device.id)||[]) connection.destroy();
   for (const [ticket,value] of ctx.screenTickets) if (value.device?.id===device.id) ctx.screenTickets.delete(ticket);
   ctx.webPush?.revoke(device.id);
   await ctx.push?.revoke?.(device.id);
   json({ok:true});
  }
 };
 return { authenticate, active, watch, record, routes };
}

// Apple push for OMP Control (ios/). A completed turn, failure or question reaches the phone even while the app is not
// running. Token-based APNs (a key from developer.apple.com → Keys) over HTTP/2. Off, silently, until configured:
//   APNS_KEY_ID, APNS_TEAM_ID, and APNS_KEY_FILE (path to the .p8) or APNS_KEY (its PEM text, "\n" allowed);
//   APNS_TOPIC defaults to the app's bundle ID, dev.omp.companion.
// The phone registers its device token with each companion it has paired (POST /api/push/register); they are kept in
// dataDir/push-devices.json, at most MAX_DEVICES, and dropped once Apple reports them gone.
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { connect, constants } from 'node:http2';
import { sign } from 'node:crypto';
import { now, error, replaceFile } from '../core/util.mjs';
const MAX_DEVICES=20;
const HOSTS={production:'https://api.push.apple.com',development:'https://api.sandbox.push.apple.com'};
// The iOS app's own wording for a Face ID–locked phone (NotificationManager.scheduleLocalNotification).
const COPY={question:{redacted:'A session needs input',title:t=>`${t} needs input`},plan:{redacted:'A plan is ready for review',title:t=>`Plan review: ${t}`},done:{redacted:'A Claude Code session finished',title:t=>`Claude Code finished in a terminal: ${t}`},'agy-done':{redacted:'An Antigravity CLI session finished',title:t=>`Antigravity CLI finished in a terminal: ${t}`},'codex-done':{redacted:'A Codex CLI session finished',title:t=>`Codex CLI finished in a terminal: ${t}`},'omp-done':{redacted:'An OMP session finished',title:t=>`OMP finished in a terminal: ${t}`},'omp-waiting':{redacted:'An OMP session is waiting for you',title:t=>`OMP is waiting for you: ${t}`}};
COPY.review={redacted:'A session is ready',title:t=>'Ready: '+t};
COPY.error={redacted:'A session failed',title:t=>'Error in '+t};
const activityStatus={question:'Waiting for input',review:'Finished',error:'Failed',plan:'Plan ready',stopped:'Stopped'};
const fallback={review:'Turn finished and ready for review',error:'Session failed',plan:'Plan ready for review',question:'Waiting for your answer'};

export function pushPayload(device,{sessionId,title,kind,detail,extra,action,workStartedAt},time=Date.now()) {
 if(device.activitySessionId) {
  if(device.activitySessionId!==sessionId||!activityStatus[kind])return null;
  if(device.activityStartedAt&&workStartedAt&&device.activityStartedAt!==workStartedAt)return null;
  const timestamp=Math.floor(time/1000);
  return {aps:{timestamp,event:'end','content-state':{status:activityStatus[kind]},'dismissal-date':timestamp+60}};
 }
 const copy=COPY[kind];
 if(!copy)return null;
 const alert=device.redact?{title:copy.redacted,body:'Unlock OMP Control to view.'}
  :{title:copy.title(String(title||'Session').slice(0,160)),body:String(detail||'').slice(0,300)||fallback[kind]||'Finished'};
 const payload={aps:{alert,sound:'default','thread-id':sessionId},sessionID:sessionId,hostID:device.hostRef,kind,...extra};
 if(action&&!device.redact) {
  payload.aps.category=action.category;
  payload.requestID=action.requestID;
  payload.notificationNonce=action.nonce;
 }
 return payload;
}

function loadConfig(env=process.env){
 const keyId=env.APNS_KEY_ID?.trim(),teamId=env.APNS_TEAM_ID?.trim(),file=env.APNS_KEY_FILE?.trim();
 let pem=env.APNS_KEY?.replace(/\\n/g,'\n').trim();
 if(!pem&&file){try{pem=readFileSync(file,'utf8').trim();}catch(e){console.error('[apns] APNS_KEY_FILE unreadable:',e.message);}}
 if(!keyId||!teamId||!pem)return null;
 return {keyId,teamId,pem,topic:env.APNS_TOPIC?.trim()||'dev.omp.companion'};
}
// The device token is gone for good: delete it rather than retry.
export const deadToken=r=>r.status===410||(r.status===400&&(r.reason==='BadDeviceToken'||r.reason==='DeviceTokenNotForTopic'));
export async function createPush(ctx,transport){
 const {dataDir}=ctx,file=path.join(dataDir,'push-devices.json');
 const config=transport?null:loadConfig(),configured=!!(transport||config);
 const pending=new Set(),ending=new Set();
 const devices=new Map();
 try{for(const d of JSON.parse(await fs.readFile(file,'utf8')).devices||[])if(/^[0-9a-f]{64,200}$/.test(d?.token)&&HOSTS[d.environment]&&typeof d.hostRef==='string')devices.set(d.token,d);}catch{}
 // Writes queue behind each other, so the file always holds the newest registry.
 let saving=Promise.resolve();
 const save=()=>saving=saving.then(async()=>{const tmp=`${file}.${process.pid}.tmp`;try{await fs.writeFile(tmp,JSON.stringify({devices:[...devices.values()]}),{mode:0o600});await replaceFile(tmp,file);}catch(e){await fs.rm(tmp,{force:true}).catch(()=>{});console.error('[apns] Could not save push devices:',e.message);}});
 // Apple wants the provider token refreshed at most every 20 minutes and accepts it for an hour.
 let jwt=null;
 const providerToken=()=>{
  if(jwt&&Date.now()-jwt.at<40*60_000)return jwt.value;
  const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned=`${b64({alg:'ES256',kid:config.keyId})}.${b64({iss:config.teamId,iat:Math.floor(Date.now()/1000)})}`;
  const value=`${unsigned}.${sign('sha256',Buffer.from(unsigned),{key:config.pem,dsaEncoding:'ieee-p1363'}).toString('base64url')}`;
  jwt={value,at:Date.now()};return value;
 };
 // One HTTP/2 connection per environment, as Apple asks; closed after 5 idle minutes, reopened on demand.
 const sessions=new Map();
 const session=env=>{
  const open=sessions.get(env);if(open&&!open.closed&&!open.destroyed)return open;
  const s=connect(HOSTS[env]),drop=()=>{if(sessions.get(env)===s)sessions.delete(env);};
  s.on('error',e=>{console.error('[apns]',env,e.message);drop();});s.on('close',drop);s.on('goaway',drop);
  s.setTimeout(5*60_000,()=>s.close());s.unref();sessions.set(env,s);return s;
 };
 const send=transport||((env,token,payload,collapseId)=>new Promise((resolve,reject)=>{
  const activity=payload.aps.event==='end';
  const req=session(env).request({':method':'POST',':path':`/3/device/${token}`,authorization:`bearer ${providerToken()}`,'apns-topic':activity?config.topic+'.push-type.liveactivity':config.topic,'apns-push-type':activity?'liveactivity':'alert','apns-priority':'10','apns-expiration':String(Math.floor(Date.now()/1000)+86_400),'apns-collapse-id':collapseId.slice(0,64),'content-type':'application/json'});
  let status=0,text='';req.setEncoding('utf8');
  req.on('response',h=>{status=Number(h[':status']);});req.on('data',c=>{text+=c;});
  req.on('end',()=>{let reason=null;try{reason=text?JSON.parse(text).reason??null:null;}catch{reason=text.slice(0,100)||null;}
   // An expired or refused provider token: make a new one next time.
   if(status===403)jwt=null;resolve({status,reason});});
  req.on('error',reject);
  req.setTimeout(5000,()=>{req.close(constants.NGHTTP2_CANCEL);reject(new Error('APNs timeout'));});
  req.end(JSON.stringify(payload));
 }));
 // POST /api/push/register: {token, environment, hostRef, redact, name} adds or refreshes this phone; {token, remove:true} drops it.
 // hostRef is the phone's own id for this companion, echoed back as hostID so a tap opens the session on the right host.
 async function register(body,deviceId){
  const token=typeof body.token==='string'?body.token.trim().toLowerCase():'';
  if(!/^[0-9a-f]{64,200}$/.test(token))throw error('token must be the hex APNs device token.');
  if(body.remove===true){if(devices.delete(token))await save();return {ok:true,configured};}
  if(!Object.hasOwn(HOSTS,body.environment))throw error('environment must be development or production.');
  if(typeof body.hostRef!=='string'||!body.hostRef.trim()||body.hostRef.length>100)throw error('hostRef is required (maximum 100 characters).');
  if(body.name!=null&&(typeof body.name!=='string'||body.name.length>100))throw error('name must be text (maximum 100 characters).');
  // Activity tokens are separate from ordinary APNs tokens and must never receive alert pushes.
  const activitySessionId=body.activitySessionId;
  let running,activityStartedAt;
  if(activitySessionId!==undefined) {
   if(typeof activitySessionId!=='string'||!activitySessionId)throw error('A session ID is required.');
   running=ctx.store.sessions.find(s=>s.id===activitySessionId&&!s.hidden&&!s.deleted);
   if(!running)throw error('Session not found.',404);
   if(!configured)return {ok:true,configured:false};
   activityStartedAt=body.activityStartedAt??running.workStartedAt;
   if(activityStartedAt!=null&&(typeof activityStartedAt!=='string'||activityStartedAt.length>64))throw error('Invalid activity start time.');
  }
  devices.delete(token);devices.set(token,{token,deviceId,activitySessionId,activityStartedAt,environment:body.environment,hostRef:body.hostRef.trim(),redact:body.redact===true,...(body.name?.trim()?{name:body.name.trim()}:{}),at:now()});
  // The least recently registered phones go first (Map order: re-registering moves a phone to the end).
  const peers=[...devices.values()].filter(d=>!!d.activitySessionId===!!activitySessionId);
  while(peers.length>MAX_DEVICES)devices.delete(peers.shift().token);
  // The APNs token can arrive after the turn's final event.
  const previousRun=activityStartedAt&&activityStartedAt!==running?.workStartedAt;
  if(running&&(previousRun||!['running','queued'].includes(running.status)||running.uiRequests?.length)) {
   const kind=previousRun?'stopped':running.status==='error'?'error':running.uiRequests?.length?'question':running.status==='review'?'review':'stopped';
   notify({sessionId:running.id,kind,workStartedAt:activityStartedAt},token);
  }
  await save();return {ok:true,configured};
 }
 // Only the app delegate's foreground, authenticated actions submit to the session.
 function notify(event,onlyToken){
  if(!configured||!devices.size)return;
  const job=(async()=>{
   let changed=false;
   await Promise.all([...devices.values()].map(async d=>{
    if(onlyToken&&onlyToken!==d.token)return;
    if(d.deviceId&&!ctx.access.active({id:d.deviceId}))return;
    const payload=pushPayload(d,event);
    if(!payload)return;
    // A command and its engine callback may both end the same activity before Apple replies.
    if(d.activitySessionId){
     if(ending.has(d.token))return;
     ending.add(d.token);
    }
    try{
     const r=await send(d.environment,d.token,payload,`omp-${event.sessionId}-${event.kind}`);
     if(deadToken(r)||(d.activitySessionId&&r.status===200)){
      if(devices.get(d.token)===d){devices.delete(d.token);changed=true;}
     }else if(r.status!==200)console.error('[apns]',r.status,r.reason||'');
    }catch(e){console.error('[apns]',e.message);}
    finally{if(d.activitySessionId)ending.delete(d.token);}
   }));
   if(changed)await save();
  })().catch(e=>console.error('[apns]',e.message));
  pending.add(job);
  void job.finally(()=>pending.delete(job));
 }
 async function revoke(id){
  let changed=false;
  for(const [token,row] of devices)if((row.deviceId||'legacy')===id){devices.delete(token);changed=true;}
  if(changed)await save();
 }
 return {push:{configured,register,notify,revoke,drain:()=>Promise.all([...pending,saving])}};
}

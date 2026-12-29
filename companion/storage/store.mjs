// Workspace summaries and message rows are committed together. An unread session holds no message bodies.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, copyFileSync, constants } from 'node:fs';
import * as path from 'node:path';
import { now, error } from '../core/util.mjs';
import { finishWork } from '../sessions/session-views.mjs';
import { EDITOR_CHOICES } from '../core/system.mjs';
import { ENHANCE_MODES, enhanceMode } from '../enhance/enhance-prompts.mjs';
import { colors, projectColor } from '../workspaces/workspaces.mjs';
import { messageSnapshot, unchangedMessage } from '../sessions/sync.mjs';
import { openDatabase } from './database.mjs';
import { importMessages } from '../sessions/transcript.mjs';
import { claudeTranscript } from '../claude/claude-history.mjs';
import { rolloutTranscript } from '../codex/codex-history.mjs';

const omit=(key,value)=>key.startsWith('_')||key==='uiRequests'?undefined:value;
const unread=s=>!!Object.getOwnPropertyDescriptor(s,'messages')?.get;
function hold(s,list){Object.defineProperty(s,'messages',{value:list,writable:true,enumerable:true,configurable:true});}

export async function openStore(ctx){
 const {dataDir}=ctx,source=await openDatabase(dataDir);
 const {store,db,atomic,checkLegacy}=source;
 try{
 const records=new Map(db.prepare('SELECT * FROM transcripts').all().map(row=>[row.session,row]));
 const pending=new Set(),snapshots=new WeakMap();
 const rows=db.prepare('SELECT json FROM messages WHERE session=? ORDER BY pos');
 const insert=db.prepare('INSERT INTO messages VALUES(?,?,?,?) ON CONFLICT(session,pos) DO UPDATE SET id=excluded.id,json=excluded.json');
 const trim=db.prepare('DELETE FROM messages WHERE session=? AND pos>=?');
 const upsert=db.prepare('INSERT INTO transcripts VALUES(?,?,?,?) ON CONFLICT(session) DO UPDATE SET state=excluded.state,edits=excluded.edits,incomplete=excluded.incomplete');
 const drop=db.prepare('DELETE FROM transcripts WHERE session=?');
 const hasPrompt=s=>!!s.promptTrimmed||(unread(s)?!!db.prepare("SELECT 1 FROM messages WHERE session=? AND json_extract(json,'$.role')='user' LIMIT 1").get(s.id):s.messages.some(m=>m?.role==='user'));
 const migration={total:0,done:0,damaged:0};
 const damaged=[];
 function write(s,list,after,state='ready'){
  // Capture only modified positions. Share immutable text and keep old snapshots
  // valid until the transaction commits, including after an interrupted write.
  const saved=snapshots.get(s),next=unread(s)?null:[],edits=[];
  const row={session:s.id,state,edits:'',incomplete:Number(!!s.historyIncomplete)};
  for(const m of list)for(const f of m?.tool?.files||[])if(typeof f?.path==='string'&&f.path)edits.push({path:f.path});
  row.edits=JSON.stringify(edits);
  upsert.run(s.id,row.state,row.edits,row.incomplete);
  for(const [pos,m] of list.entries()){
   if(saved && pos<saved.length && unchangedMessage(m,saved[pos])){
    next?.push(saved[pos]);
    continue;
   }
   insert.run(s.id,pos,m?.id??null,JSON.stringify(m,omit));
   next?.push(messageSnapshot(m));
  }
  trim.run(s.id,list.length);
  after.push(()=>{
   records.set(s.id,row);
   if(next)snapshots.set(s,next);
   if(pending.delete(s)){migration.done++;if(state==='damaged')migration.damaged++;}
  });
 }
 function migrateOne(s){
  if(!pending.has(s))return;
  checkLegacy();
  const name=/^[\w-]{1,100}$/.test(s.id)?s.id:createHash('sha256').update(String(s.id)).digest('hex');
  const file=path.join(dataDir,'transcripts',name+'.json');
  let list=[],state='ready';
  try{
   const bytes=readFileSync(file);
   source.recordLegacy('transcripts/'+name+'.json',bytes);
   list=JSON.parse(bytes.toString());
   if(!Array.isArray(list)||list.some(m=>m==null))throw new SyntaxError();
   list=list.filter(m=>typeof m==='object');
   for(const m of list)if(m.tool?.files&&!Array.isArray(m.tool.files))delete m.tool.files;
  }catch(e){
   if(e.code!=='ENOENT'){
    if(!(e instanceof SyntaxError))throw e;
    state='damaged';
    // Preserve the original in place for rollback even if a second copy cannot be made.
    try{copyFileSync(file,path.join(dataDir,name+'.json.damaged'),constants.COPYFILE_EXCL);}catch{}
    list=[{id:randomUUID(),role:'system',level:'warning',at:now(),text:'This session’s saved messages were damaged on disk. The original 1.x transcript was kept.'}];
    s.promptTrimmed=true;damaged.push(s);
   }
  }
  if(list.length>=600||s.promptTrimmed||state==='damaged'){
   s.historyIncomplete=true;
   if(!list.some(m=>m.role==='user'))s.promptTrimmed=true;
  }
  const after=[];
  atomic(()=>write(s,list,after,state));after.forEach(f=>f());ctx.messageSearch?.schedule();
  return list;
 }
 function readTranscript(s){
  const first=migrateOne(s);
  if(first)return first;
  return rows.all(s.id).map(r=>JSON.parse(r.json));
 }
 function unreadEdits(s){
  if(!unread(s))return null;
  return JSON.parse(records.get(s.id)?.edits||'[]');
 }
 function page(s,before,limit,{around,after}={}){
  migrateOne(s);
  if(around||after){
   const id=around||after,sql=unread(s);
   const pos=sql?db.prepare('SELECT pos FROM messages WHERE session=? AND id=?').get(s.id,id)?.pos:s.messages.findIndex(m=>m.id===id);
   if(pos==null||pos<0)throw error('The message moved. Search again.',409);
   const start=after?pos+1:Math.max(0,pos-Math.floor(limit/2));
   const rows=sql?db.prepare('SELECT json FROM messages WHERE session=? AND pos>=? ORDER BY pos LIMIT ?').all(s.id,start,limit+1).map(r=>JSON.parse(r.json)):s.messages.slice(start,start+limit+1);
   return {messages:rows.slice(0,limit),hasMore:start>0,hasNewer:rows.length>limit,historyIncomplete:!!s.historyIncomplete};
  }
  let messages,hasMore;
  if(unread(s)){
   const end=before?db.prepare('SELECT pos FROM messages WHERE session=? AND id=?').get(s.id,before)?.pos:2147483647;
   if(end===undefined)throw error('The message moved. Reload the conversation.',409);
   const items=db.prepare('SELECT json FROM messages WHERE session=? AND pos<? ORDER BY pos DESC LIMIT ?').all(s.id,end,limit+1);
   hasMore=items.length>limit;messages=items.slice(0,limit).reverse().map(r=>JSON.parse(r.json));
  }else{
   const end=before?s.messages.findIndex(m=>m.id===before):s.messages.length;
   if(end<0)throw error('The message moved. Reload the conversation.',409);
   messages=s.messages.slice(Math.max(0,end-limit),end);hasMore=end>limit;
  }
  return {messages,hasMore,historyIncomplete:!!s.historyIncomplete};
 }
 function defer(s){Object.defineProperty(s,'messages',{configurable:true,enumerable:false,get(){const list=readTranscript(s);snapshots.set(s,list.map(m=>messageSnapshot(m)));hold(s,list);return list;},set(list){hold(s,list);}});}
 for(const s of store.sessions){
  const r=records.get(s.id);
  if(r?.incomplete){s.historyIncomplete=true;if(r.state==='damaged')s.promptTrimmed=true;}
  if(r?.state==='pending')pending.add(s);
  if(Array.isArray(s.messages)){
   if(s.promptTrimmed||s.messages.length>=600)s.historyIncomplete=true;
   if(s.messages.length>=600&&!s.messages.some(m=>m?.role==='user'))s.promptTrimmed=true;
   continue;
  }
  defer(s);
 }
 migration.total=pending.size;
 // Sidebar keys ('s:<id>' or 'f:<native file>') the user archived; archiving only hides, it never deletes.
 store.activity=Array.isArray(store.activity)?store.activity:[];
 store.archived=Array.isArray(store.archived)?store.archived.filter(k=>typeof k==='string'):[];
 // Sidebar keys the user pinned to the top; a key is never both pinned and archived.
 store.pinned=Array.isArray(store.pinned)?store.pinned.filter(k=>typeof k==='string'&&!store.archived.includes(k)):[];
 // Conversations removed with Delete conversation (workspaces.mjs deleteConversation): their session IDs and engine
 // transcript keys, so no history list, resume or import brings one back. The newest 2,000.
 store.deletedSessions=Array.isArray(store.deletedSessions)?store.deletedSessions.filter(d=>d&&typeof d.id==='string'&&typeof d.at==='string').slice(-2000):[];
 // Enhance follows the composer's reasoning level now; drop the old Settings-page level.
 delete store.enhanceThinking;
 // Migrate saved Design and Game choices to Max without accepting retired modes in new requests.
 store.enhanceMode=store.enhanceMode==='design'||store.enhanceMode==='game'?'max':enhanceMode(store.enhanceMode);
 if(!Object.hasOwn(ENHANCE_MODES,store.enhanceMode))store.enhanceMode='full';
 // Enhance settings every mode shares (Settings › Enhance): the agent adds new tests; it may run the app once to look at it.
 store.enhanceTests=store.enhanceTests===true;
 store.enhanceSmoke=store.enhanceSmoke===true;
 // Video mode only: the agent previews the riskiest shot before the final render.
 store.enhanceVideoReview=store.enhanceVideoReview===true;
 // OAuth account the user chose per provider (provider id → OMP's account label); applied to sessions with /session pin.
 store.accountChoices=Object.fromEntries(Object.entries(store.accountChoices&&typeof store.accountChoices==='object'?store.accountChoices:{}).filter(([k,v])=>k&&typeof v==='string'&&v));
 // Where "Open in editor" opens files (Settings › Open in editor).
 if(!EDITOR_CHOICES.includes(store.editor))store.editor='auto';
 // Sidebar layout shared by every device: project-group order and collapsed group keys (`cwd || label`). null = not saved
 // yet, so the first dashboard to load uploads the order its browser kept before this was synced. Each engine filter has
 // its own order: groupOrder (All engines, and the single order saved before), groupOrderOmp, groupOrderClaude; an
 // engine's order that is null shows groupOrder until it is saved.
 const uiKeys=v=>Array.isArray(v)?[...new Set(v.filter(k=>typeof k==='string'&&k&&k.length<=4096))].slice(0,500):null;
 store.ui={groupOrder:uiKeys(store.ui?.groupOrder),groupOrderOmp:uiKeys(store.ui?.groupOrderOmp),groupOrderClaude:uiKeys(store.ui?.groupOrderClaude),groupOrderAgy:uiKeys(store.ui?.groupOrderAgy),groupOrderCodex:uiKeys(store.ui?.groupOrderCodex),collapsed:uiKeys(store.ui?.collapsed)};
 // Settings › Claude Code: the engine New session starts on, and a Claude Code session's model and permission mode ('' follows
 // the launch options' approval mode).
 {const c=store.claude||{};store.claude={defaultEngine:['claude','agy','codex'].includes(c.defaultEngine)?c.defaultEngine:'omp',model:typeof c.model==='string'&&/^[\w.:-]{1,80}$/.test(c.model)?c.model:'sonnet',permissionMode:['default','acceptEdits','plan','bypassPermissions'].includes(c.permissionMode)?c.permissionMode:'',listing:['cli','claude-desktop','sdk-cli'].includes(c.listing)?c.listing:'claude-desktop',codeMode:c.codeMode!==false,effort:['minimal','low','medium','high','xhigh','max'].includes(c.effort)?c.effort:''};}
 {const a=store.agy||{};store.agy={model:typeof a.model==='string'&&/^[\w.:-]{1,80}$/.test(a.model)?a.model:'gemini-4-carbon',permissionMode:['default','acceptEdits','plan','bypassPermissions'].includes(a.permissionMode)?a.permissionMode:'',effort:['low','medium','high','xhigh'].includes(a.effort)?a.effort:''};}
 // Settings › Codex CLI: a Codex CLI session's model ('' = Codex's own default from its config.toml), reasoning level ('' =
 // the model's default) and permission mode ('' follows the launch options' approval mode).
 {const x=store.codex||{};store.codex={model:typeof x.model==='string'&&/^[\w.:\/-]{1,120}$/.test(x.model)?x.model:'',permissionMode:['default','acceptEdits','plan','bypassPermissions'].includes(x.permissionMode)?x.permissionMode:'',effort:['none','minimal','low','medium','high','xhigh','max','ultra'].includes(x.effort)?x.effort:''};}
 for(const p of store.projects){if(!projectColor(p.color))p.color=colors[store.projects.indexOf(p)%colors.length];if(p.hidden!==true)delete p.hidden;}
 for(const s of store.sessions){finishWork(s,s.updatedAt||now());delete s._streamId;delete s._thinkId;delete s._compacting;delete s.uiRequests;if(['running','queued'].includes(s.status)){s.status='paused';s.error=undefined;}for(const a of s.subagentList||[])if(/run|pend|start|queue/i.test(a.status))a.status='stopped';}
 // activeAt: the session's last interaction (a message sent, a question answered, an Enhance started, its creation),
 // which orders every dashboard's session list. Sessions saved before it existed start at their last work start (set
 // when a message is sent), else their creation.
 for(const s of store.sessions)if(typeof s.activeAt!=='string')s.activeAt=s.workStartedAt||s.createdAt||s.updatedAt||now();
 // Event saves are batched: within 300 ms when a session's status changed, else within 5 s (streamed text, tool output,
 // refreshed state), which only a crash can lose; OMP's own session file still has the turn. Quit and pause save everything.
 // Scopes as in persist(); the batch saves their union. saveNow runs a pending batch at once.
 let saveTimer,saveDue=Infinity,saveScope;
 const scheduleSave=(scope,lazy=false)=>{ctx.stateChanged?.();saveScope=widen(saveScope,scope);const due=Date.now()+(lazy?5000:300);if(due>=saveDue)return;
  clearTimeout(saveTimer);saveDue=due;saveTimer=setTimeout(saveNow,due-Date.now());};
 const saveNow=()=>{clearTimeout(saveTimer);const scope=saveScope;saveTimer=saveScope=undefined;saveDue=Infinity;return scope?persist(scope===true?undefined:[...scope]):saveChain;};
 let saveChain=Promise.resolve();
 function widen(acc,scope){if(scope===undefined||acc===true)return true;acc??=new Set();for(const s of [scope].flat())acc.add(s);return acc;}
 let lastDeletion=store.deletedSessions.at(-1);
 let lastSaved=source.saved,nextSave,nextScope,closed=false;
 const persist=scope=>{
  if(closed)return Promise.resolve();
  nextScope=widen(nextScope,scope);
  if(nextSave)return nextSave;
  nextSave=saveChain=saveChain.catch(()=>{}).then(()=>{
   const scoped=nextScope;nextSave=nextScope=undefined;
   try{
    checkLegacy();
    const sessions=new Set(store.sessions),ids=new Set(store.sessions.map(s=>s.id)),after=[];
    const snapshot=JSON.stringify(store,function(key,value){return key==='messages'&&sessions.has(this)?undefined:omit(key,value);});
    atomic(()=>{
     for(const s of sessions)if(!unread(s)&&(scoped===true||scoped.has(s)||!records.has(s.id)||pending.has(s)))write(s,s.messages||[],after,records.get(s.id)?.state==='damaged'?'damaged':'ready');
     for(const id of records.keys())if(!ids.has(id)){drop.run(id);after.push(()=>records.delete(id));}
     if(snapshot!==lastSaved)source.save(snapshot);
     if(lastDeletion!==store.deletedSessions.at(-1))ctx.messageSearch?.purgeDeleted();
    });
    after.forEach(f=>f());lastSaved=snapshot;lastDeletion=store.deletedSessions.at(-1);ctx.messageSearch?.schedule();
    ctx.stateChanged?.();
   }catch(e){nextScope=widen(nextScope,scoped===true?undefined:[...scoped]);throw e;}
  });
  saveChain.catch(e=>console.error('Workspace save failed:',e.message));return saveChain;
 };
 // Match on engine entry IDs first. Keep panel-only cards and never guess across an ambiguous boundary.
 async function completeHistory(s){
  if(!s.historyIncomplete||ctx.closing||!store.sessions.includes(s))return;
  let prior;
  if(s.engine==='claude'&&s.claudeSessionId)prior=await claudeTranscript(await ctx.claudeFileFor(s.claudeSessionId),Infinity,Infinity);
  else if(s.engine==='codex'&&s.codexThreadId){
   const id=s.codexThreadId,result=await rolloutTranscript(s.codexRollout||await ctx.codexFileFor(id),Infinity);
   if(result.historyIncomplete||id!==s.codexThreadId)return;
   prior=result.messages;
  }
  else if(s.engine==='agy'&&s.agySessionId)prior=(await ctx.agyTranscript(s.agySessionId,Infinity)).messages;
  else if(s.sessionFile){
   const info={},file=s.sessionFile;
   prior=await importMessages(file,Infinity,ctx.stashImages,info);
   if(info.historyIncomplete||file!==s.sessionFile)return;
  }
  if(!prior?.length||!s.historyIncomplete||ctx.closing||!store.sessions.includes(s))return;
  const wasUnread=unread(s),list=s.messages,first=list.find(m=>m.role!=='system');
  let at=first?prior.findIndex(m=>m.id===first.id||m.id===first.entryId):prior.length;
  if(at<0&&first.at)at=prior.findIndex(m=>m.at===first.at&&m.role===first.role&&m.text===first.text);
  if(at>=0){
   // Nothing before the first message: the history is whole, and later starts need not read its file again.
   const ids=new Set(list.map(m=>m.id)),prefix=prior.slice(0,at).filter(m=>!ids.has(m.id));
   if(prefix.length)s.messages=[...prefix,...list];
   delete s.historyIncomplete;
   await persist(s);
  }
  // Read only for this repair: long histories would otherwise all stay in memory.
  if(wasUnread&&!ctx.runners?.has(s.id)&&!ctx.launches?.has(s.id)&&!ctx.locks?.has(s.id)&&saveScope!==true&&!saveScope?.has(s)){defer(s);snapshots.delete(s);}
 }
 let migrationRun;
 const migrate=()=>migrationRun??=(async()=>{
  let from=performance.now();
  for(const s of store.sessions.slice()){
   if(ctx.closing||closed)break;
   if(!pending.has(s)&&!s.historyIncomplete)continue;
   // Sessions and requests share this thread: leave it to them for longer than each step takes.
   await new Promise(resolve=>setTimeout(resolve,Math.min(250,(performance.now()-from)*2)));
   from=performance.now();
   if(ctx.closing||closed)break;
   if(!store.sessions.includes(s))continue;
   try{migrateOne(s);}catch(e){console.error('Transcript migration deferred:',e.code||'unavailable');continue;}
   if(s.historyIncomplete)await completeHistory(s).catch(()=>{s.historyIncomplete=true;});
   ctx.stateChanged?.();
  }
  if(!pending.size)await source.sealLegacy(()=>closed||ctx.closing).catch(e=>console.error('Backup verification deferred:',e.code||'unavailable'));
 })();
 const closeStore=()=>{if(!closed){closed=true;clearTimeout(saveTimer);source.close();}};
 return {db,store,checkpoint:source.checkpoint,damaged,uiKeys,persist,saveNow,scheduleSave,unread,unreadEdits,readTranscript,page,pageHasPrompt:hasPrompt,migration,migrate,closeStore,get saveTimer(){return saveTimer;}};
 }catch(e){source.close();throw e;}
}

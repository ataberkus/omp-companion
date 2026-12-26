// Prompts scheduled with /schedule (schedule-host.mjs): OMP keeps them in the session file and sends them itself while the
// session is open. The pending ones are also kept on the session (s.scheduled, saved), so every client shows them, and a
// session whose OMP is not running when one is due (a companion restart, a stopped runner) is opened for it.
const RETRY_MS=60000;
export function createSchedule(ctx){
 const {append,scheduleSave,runners}=ctx;
 // Defined by modules created after this one: called through ctx once they exist.
 const start=(...args)=>ctx.start(...args);
 const lock=(...args)=>ctx.lock(...args);
 const timers=new Map();
 const isOmp=s=>s.engine!=='claude'&&s.engine!=='agy'&&s.engine!=='codex';
 const gone=s=>s.hidden||s.worktreeRemoved||s.deleted||s._deleting||!isOmp(s);
 // The status line clients already show for OMP's own (_status, not saved): kept up while no OMP runs too.
 function showSchedule(s){
  const list=s.scheduled||[],next=list[0];
  if(!next||!isOmp(s)){if(s._status)delete s._status.schedule;return;}
  const at=new Date(next.dueAt),today=at.toDateString()===new Date().toDateString(),said=next.text.replace(/\s+/g,' ').trim();
  (s._status??={}).schedule=`Scheduled for ${today?'':at.toLocaleDateString()+' '}${at.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}: ${said.length>80?said.slice(0,79)+'…':said}${list.length>1?` · ${list.length-1} more`:''} · /schedule cancel ${list.length>1?'<id>':next.id}`;
 }
 function scheduleChanged(s,prompts){
  const list=(Array.isArray(prompts)?prompts:[]).filter(p=>Number.isSafeInteger(p?.id)&&typeof p.text==='string'&&Number.isFinite(p.dueAt)).slice(0,100).map(p=>({id:p.id,text:p.text.slice(0,2000),dueAt:p.dueAt}));
  if(list.length)s.scheduled=list;else delete s.scheduled;
  showSchedule(s);armSchedule(s);scheduleSave([]);
 }
 // wait: the least delay, for a prompt already due whose session has just stopped or could not be opened.
 function armSchedule(s,wait=0){
  clearTimeout(timers.get(s.id));timers.delete(s.id);
  const next=s.scheduled?.[0];if(!next||gone(s))return;
  // setTimeout caps at ~24.8 days; wake re-arms when it fires early.
  const t=setTimeout(()=>{timers.delete(s.id);void wake(s);},Math.min(Math.max(wait,next.dueAt-Date.now()),2**31-1));
  t.unref();timers.set(s.id,t);
 }
 function wake(s){
  return lock(s.id,async()=>{
   const next=s.scheduled?.[0];if(!next||ctx.closing||gone(s))return;
   if(next.dueAt>Date.now())return armSchedule(s);
   // An open session sends it (OMP's own scheduler); so does an omp in a terminal that has the file.
   if(runners.get(s.id)?.alive)return;
   if(ctx.budget?.blocked()||ctx.pausing||s.copying||(s.sessionFile&&ctx.ompLive?.terminalHolds(s.sessionFile)))return armSchedule(s,RETRY_MS);
   await start(s);
  }).catch(e=>{append(s,'system',`A scheduled prompt could not be sent: ${e.message} It goes out when this session next opens.`);scheduleSave(s);});
 }
 return {scheduleChanged,armSchedule,showSchedule,scheduleRetryMs:RETRY_MS};
}

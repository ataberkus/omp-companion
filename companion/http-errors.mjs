// A thrown message can include the entire prompt, command line or credential. Report only
// source locations from the stack, never the message, request URL, body or headers.
export function httpFailure(e){
 const status=Number.isInteger(e?.status)&&e.status>=400&&e.status<600?e.status:500;
 if(status!==500)return {status,message:e.message};
 const frames=err=>{
  const stack=String(err?.stack||''),message=String(err?.message||'');
  const start=message&&stack.includes(message)?stack.indexOf(message)+message.length:0;
  return stack.slice(start).split('\n').flatMap(line=>{
   const file=/^\s*at .*[\\/]([\w.-]+\.[cm]?[jt]s:\d+:\d+)\)?\s*$/.exec(line);
   return file?['    at '+file[1]]:[];
  }).join('\n');
 };
 console.error('Internal server error\n'+(frames(e)||frames(new Error())));
 return {status,message:'Internal server error.'};
}

// Only a failed credential enters the backoff. Local windows and phones share a loopback
// address behind proxies, and forwarded addresses are not trustworthy. A success neither
// waits for nor resets the backoff. Bound the number of held responses under a flood.
export function loginBackoff(){
 let delay=0,last=0,pending=0;
 return async res=>{
  const now=Date.now();
  delay=now-last>30000?150:Math.min(4000,Math.max(150,delay*2));
  last=now;
  res.setHeader('Retry-After',Math.ceil(delay/1000));
  if(pending>=64){res.setHeader('Connection','close');return false;}
  pending++;
  await new Promise(resolve=>{
   const done=()=>{clearTimeout(timer);res.off('close',done);resolve();};
   const timer=setTimeout(done,delay);
   res.once('close',done);
  });
  pending--;
  return true;
 };
}

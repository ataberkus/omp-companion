// Claude Code's token usage and what it costs, per model.


// Claude's per-token list price is not in its stream, but each result's modelUsage gives a model's cost with its token
// counts. Anthropic prices every token kind as a fixed multiple of the input price (output 5×, cache reads 0.1×, 5-minute
// cache writes 1.25×, 1-hour ones 2×; web searches $0.01 each), so one result is enough to learn a model's input price.
// A subagent's cost is that price times its own tokens: an estimate, never added to the turn's cost (claude_result) or the
// session's, because total_cost_usd and modelUsage already count every call in the process, its subagents' included.
export const UNIT_PRICE=new Map();
export const weighted=u=>(u.input||0)+5*(u.output||0)+0.1*(u.cacheRead||0)+1.25*(u.cacheWrite5m||0)+2*(u.cacheWrite1h||0);
export function learnPrices(modelUsage){
 for(const [model,u] of Object.entries(modelUsage&&typeof modelUsage==='object'?modelUsage:{})){
  const cost=(Number(u?.costUSD)||0)-0.01*(Number(u?.webSearchRequests)||0);
  const w5=Number(u?.cacheCreationEphemeral5mInputTokens),w1=Number(u?.cacheCreationEphemeral1hInputTokens);
  const w=weighted({input:Number(u?.inputTokens)||0,output:Number(u?.outputTokens)||0,cacheRead:Number(u?.cacheReadInputTokens)||0,
   cacheWrite5m:Number.isFinite(w5)||Number.isFinite(w1)?w5||0:Number(u?.cacheCreationInputTokens)||0,cacheWrite1h:w1||0});
  if(cost>0&&w>1000)UNIT_PRICE.set(model,cost/w);
 }
}
// A message's usage block (Claude's API shape) in the counts weighted() reads.
export function usageOf(u){
 if(!u||typeof u!=='object')return null;
 const c=u.cache_creation||{},w5=Number(c.ephemeral_5m_input_tokens),w1=Number(c.ephemeral_1h_input_tokens);
 return {input:Number(u.input_tokens)||0,output:Number(u.output_tokens)||0,cacheRead:Number(u.cache_read_input_tokens)||0,
  cacheWrite5m:Number.isFinite(w5)||Number.isFinite(w1)?w5||0:Number(u.cache_creation_input_tokens)||0,cacheWrite1h:w1||0};
}
// What each model cost so far by a result's modelUsage: Claude Code's running totals for its process, or for the whole session
// when a --resume restored them (it does when this session was the last one its project saved on a clean exit).
export const COST_KEYS=['cost','input','output','cacheRead','cacheWrite'];
export function modelCosts(modelUsage){
 const out={};
 for(const [model,u] of Object.entries(modelUsage&&typeof modelUsage==='object'?modelUsage:{}))if(model)
  out[model]={cost:Number(u?.costUSD)||0,input:Number(u?.inputTokens)||0,output:Number(u?.outputTokens)||0,cacheRead:Number(u?.cacheReadInputTokens)||0,cacheWrite:Number(u?.cacheCreationInputTokens)||0};
 return out;
}

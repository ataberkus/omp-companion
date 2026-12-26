import { readFileSync } from 'node:fs';
export const protocol=JSON.parse(readFileSync(new URL('./protocol.json',import.meta.url),'utf8'));
const [state,delta,page,error]=protocol.examples;
export const protocolExamples={state,delta,page,error};
export const failureCode=status=>({
 400:'BAD_REQUEST',401:'UNAUTHORIZED',402:'BUDGET_LIMIT',403:'FORBIDDEN',404:'NOT_FOUND',409:'CONFLICT',
 413:'TOO_LARGE',415:'UNSUPPORTED_MEDIA',429:'RATE_LIMITED',500:'INTERNAL_ERROR',503:'UNAVAILABLE'
}[status] || (status>=500?'SERVER_ERROR':'REQUEST_FAILED'));

export function protocolRoutes(ctx){
 return {
  'GET /api/protocol':({json})=>json(protocol),
  'POST /api/stream-ticket':({req,json})=>json({ticket:ctx.issueStreamTicket(req)})
 };
}

import { error } from '../core/util.mjs';

const count = (value, max, fallback) => Math.max(1, Math.min(max, Math.floor(Number(value)) || fallback));
export function searchMessageRoutes(ctx) {
 return {
  'GET /api/search/messages': async ({ url, json }) => {
   const p = url.searchParams, q = (p.get('q') || '').trim();
   if (q.length > 240 || q.includes('\0')) throw error('Search for up to 240 characters.');
   const offset = Math.max(0, Math.min(1000000, Math.floor(Number(p.get('offset'))) || 0));
   json(await ctx.messageSearch.search(q, count(p.get('limit'), 100, 40), offset));
  },
  'GET /api/search/history': async ({ url, json }) => {
   const p = url.searchParams;
   json(await ctx.messageSearch.history(p.get('file'), { before: p.get('before'), after: p.get('after'), around: p.get('around') }, count(p.get('limit'), 200, 80)));
  },
 };
}

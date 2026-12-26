export function crossEngineRoutes(ctx) {
 const tasks = ctx.crossEngine;
 return {
  'GET /api/compare': async ({ url, json }) => json(await tasks.compareView(url.searchParams.get('session'))),
  'POST /api/compare': async ({ body, json }) => json(await tasks.compare(body), 201),
  'POST /api/compare/choose': async ({ body, json }) => json(await tasks.choose(body)),
  'GET /api/review': async ({ url, json }) => json(tasks.reviewView(url.searchParams.get('session'))),
  'POST /api/review': async ({ body, json }) => json(await tasks.review(body), 202),
  'POST /api/review/changes': async ({ body, json }) => json(await tasks.requestChanges(body)),
  'POST /api/quota-handoff': async ({ body, json }) => json(await tasks.quotaHandoff(body)),
 };
}

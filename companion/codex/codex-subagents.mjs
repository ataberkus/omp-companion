// The subagents of a Codex session (its collaboration tool): one record per thread, as the Activity panel lists them.
import { codexTool } from './codex-tools.mjs';
import { str } from '../core/util.mjs';

const SUB_MAX = 40;
const SUB_RUNNING = /run|start|pend|init/i;

export class CodexSubagents {
 #session;
 byThread = new Map();
 constructor(session) { this.#session = session; }


 ofThread(p) { const tid = str(p?.threadId); return tid && tid !== this.#session.threadId ? this.byThread.get(tid) : null; }

 // ── subagents (Codex's spawn_agent: child threads) ─────────────────────────────────────────────────────────────────
 #record(id) {
  let r = this.byThread.get(id);
  if (r) return r;
  r = { id, agent: 'subagent', description: '', prompt: '', status: 'started', startedAt: Date.now(), endedAt: 0, model: '', effort: '', turnId: '', sessionFile: '', toolCount: 0, currentTool: '', lastIntent: '', summary: '', thinking: '', tokens: 0 };
  this.byThread.set(id, r);
  while (this.byThread.size > SUB_MAX) { const old = [...this.byThread.values()].find(x => !SUB_RUNNING.test(x.status)) || this.byThread.values().next().value; this.byThread.delete(old.id); }
  return r;
 }
 #view(r) {
  const running = SUB_RUNNING.test(r.status);
  return { id: r.id, agent: r.agent, description: r.description, status: r.status, sessionFile: r.sessionFile, parentToolCallId: r.callId || r.id, steerable: false, lastUpdate: r.updatedAt || r.startedAt,
   progress: { id: r.id, status: r.status, model: r.model, effort: r.effort, tokens: r.tokens, toolCount: r.toolCount, ...(running && r.currentTool ? { currentTool: r.currentTool } : {}), ...(running && r.lastIntent ? { lastIntent: r.lastIntent } : {}), durationMs: (r.endedAt || Date.now()) - r.startedAt, startedAt: new Date(r.startedAt).toISOString(), ...(r.summary ? { summary: r.summary } : {}) } };
 }
 #emit(r) { r.updatedAt = Date.now(); this.#session._emit({ type: 'subagent_lifecycle', payload: this.#view(r) }); }
 #end(r, status, summary) {
  if (SUB_RUNNING.test(r.status)) { r.status = status; r.endedAt = Date.now(); }
  if (summary && !r.summary) r.summary = summary.slice(0, 4000);
  r.currentTool = '';
  if (r.thinking) this.#session._emit({ type: 'subagent_event', payload: { id: r.id, event: { type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: r.thinking.slice(-40000) }], timestamp: Date.now() } } } });
  this.#emit(r);
 }
 stopAll() { for (const r of this.byThread.values()) if (SUB_RUNNING.test(r.status)) this.#end(r, 'stopped'); }
 toolCall(item) {
  const ids = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
  const states = item.agentsStates || {};
  for (const id of ids) {
   const fresh = !this.byThread.has(id);
   const r = this.#record(id);
   if (item.tool === 'spawnAgent') {
    r.callId = r.callId || item.id;
    if (item.prompt && !r.prompt) { r.prompt = str(item.prompt).slice(0, 4000); r.description = r.description || str(item.prompt).split('\n')[0].slice(0, 300); }
    if (item.model) r.model = str(item.model);
    if (item.reasoningEffort) r.effort = str(item.reasoningEffort);
   }
   if (fresh) { this.#emit(r); r.status = 'running'; }
   const st = states[id];
   if (st?.status) {
    const map = { pendingInit: 'started', running: 'running', interrupted: 'stopped', completed: 'completed', errored: 'failed', shutdown: 'completed', notFound: 'failed' };
    const next = map[st.status] || r.status;
    if (SUB_RUNNING.test(next)) r.status = next; else this.#end(r, next, str(st.message));
   }
   this.#emit(r);
  }
 }
 // A child thread's own notifications: its progress, reasoning and end on its Activity card.
 notify(method, p) {
  const id = str(p?.threadId);
  if (!id) return;
  const r = this.byThread.get(id) || (method === 'thread/started' || method === 'turn/started' ? this.#record(id) : null);
  if (!r) return;
  switch (method) {
   case 'thread/started': {
    const t = p.thread || {};
    if (t.path) r.sessionFile = t.path;
    if (t.agentNickname || t.agentRole) r.agent = [t.agentNickname, t.agentRole].filter(Boolean).join(' · ') || r.agent;
    if (r.status === 'started') { this.#emit(r); r.status = 'running'; }
    break;
   }
   case 'turn/started': r.turnId = str(p?.turn?.id); if (!SUB_RUNNING.test(r.status)) { r.status = 'running'; r.endedAt = 0; } break;
   case 'turn/completed': { const st = str(p?.turn?.status); r.turnId = ''; this.#end(r, st === 'interrupted' ? 'stopped' : st === 'failed' ? 'failed' : 'completed'); return; }
   case 'item/started': {
    const card = codexTool(p.item);
    if (card) { r.toolCount++; r.currentTool = card.name; r.lastIntent = (card.intent || card.args?.command || card.args?.path || card.args?.query || '').toString().split('\n')[0].slice(0, 300); }
    break;
   }
   case 'item/completed': {
    if (p.item?.type === 'agentMessage' && str(p.item.text)) r.summary = str(p.item.text).slice(0, 4000);
    if (codexTool(p.item)) r.currentTool = '';
    break;
   }
   case 'item/reasoning/summaryTextDelta': case 'item/reasoning/textDelta': {
    r.thinking = (r.thinking + str(p.delta)).slice(-40000);
    this.#session._emit({ type: 'subagent_event', payload: { id: r.id, event: { type: 'message_update', message: { role: 'assistant', content: [{ type: 'thinking', thinking: r.thinking }], timestamp: Date.now() } } } });
    return;
   }
   case 'thread/tokenUsage/updated': r.tokens = Number(p?.tokenUsage?.total?.totalTokens) || r.tokens; break;
   default: return;
  }
  this.#emit(r);
 }
 async list() { return { subagents: [...this.byThread.values()].map(r => this.#view(r)) }; }
 // Stop one subagent: its own turn is interrupted; when that is not known yet, the main turn running it stops.
 async cancel(id) {
  const r = this.byThread.get(id);
  if (!r || !SUB_RUNNING.test(r.status)) return { cancelled: false };
  if (r.turnId && this.#session.alive) {
   try { await this.#session.server.request('turn/interrupt', { threadId: id, turnId: r.turnId }, { timeout: 10000 }); this.#end(r, 'stopped'); return { cancelled: true, scope: 'subagent' }; } catch {}
  }
  if (this.#session._turn) { await this.#session.abort({ wait: false }); this.#end(r, 'stopped'); return { cancelled: true, scope: 'turn' }; }
  return { cancelled: false };
 }
}

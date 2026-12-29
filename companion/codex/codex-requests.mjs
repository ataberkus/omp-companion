// What Codex asks the user: approvals, questions and MCP forms, as cards on the panel, and the answers back.
import { randomUUID } from 'node:crypto';
import { codexApprovalTitle } from './codex-tools.mjs';
import { agyElicitQuestions, agyElicitContent, agyAnswerSummary } from '../antigravity/agy-questions.mjs';
import { guardReason, guardMessage } from '../claude/claude-git-guard.mjs';
import { str } from '../core/util.mjs';

function elicitConfirmation(mode, schema, message) {
 return mode === 'form' && plainObject(schema) && schema.type === 'object' && plainObject(schema.properties)
  && !Object.keys(schema.properties).length && (schema.required == null || (Array.isArray(schema.required) && !schema.required.length))
  && !!str(message).trim();
}

// An MCP form elicitation that asks only to go ahead: a well-formed object schema with no fields (MCP's confirmation
// shape) and a message to show. Anything else malformed stays a form, which refuses it.
const plainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export class CodexRequests {
 #session;
 open = new Map();
 constructor(session) { this.#session = session; }


 approval(kind, p, rpcId) {
  const legacy = p?.legacy === true;
  const dec = d => legacy ? { decision: { accept: 'approved', acceptForSession: 'approved_for_session', decline: 'denied', cancel: 'abort' }[d] } : kind === 'permissions'
   ? (d === 'accept' || d === 'acceptForSession' ? { permissions: { ...(p.permissions?.network ? { network: p.permissions.network } : {}), ...(p.permissions?.fileSystem ? { fileSystem: p.permissions.fileSystem } : {}) }, scope: d === 'acceptForSession' ? 'session' : 'turn' } : { permissions: {}, scope: 'turn' })
   : { decision: d };
  const known = this.#session._threadItems.open.get(str(p?.itemId))?.item;
  // The git guard first: no mode or auto-approve lets a branch or worktree command through.
  if (kind === 'command') {
   const cmd = str(p?.command) || str(known?.command);
   const g = cmd ? guardReason(cmd, str(p?.cwd) || this.#session.cwd) : '';
   if (g) {
    const msg = guardMessage(g);
    const it = this.#session._threadItems.open.get(str(p?.itemId));
    if (it) it.denied = msg;
    this.#session._emit({ type: 'notice', level: 'warning', message: `Refused: \`${g.command.slice(0, 200)}\` would ${g.why}.` });
    // Codex hears why with its next step, so it carries on without the branch step.
    const turn = this.#session._turn;
    if (turn?.codexId && !turn.aborting) void this.#session.server.request('turn/steer', { threadId: this.#session.threadId, input: [{ type: 'text', text: msg, text_elements: [] }], expectedTurnId: turn.codexId }).catch(() => {});
    return dec('decline');
   }
  }
  if (this.#session._mode === 'bypassPermissions' || this.#session.s.autoApprove) {
   if (this.#session.s.autoApprove && this.#session._mode !== 'bypassPermissions') this.#session._emit({ type: 'notice', level: 'info', message: `Auto-approved: ${codexApprovalTitle(kind, p, known).replace(/^Allow /, '').replace(/\?.*$/, '')}` });
   return dec('accept');
  }
  const sub = this.#session._subagents.ofThread(p);
  const title = (sub ? 'Subagent · ' : '') + codexApprovalTitle(kind, p, known);
  const options = kind === 'permissions' ? ['Allow for this turn', 'Allow for this session', 'Deny'] : ['Allow once', 'Always allow in this session', 'Deny'];
  const decisions = ['accept', 'acceptForSession', 'decline'];
  const uiId = `codex-perm-${rpcId}-${randomUUID().slice(0, 8)}`;
  const itemId = str(p?.itemId);
  this.open.set(uiId, {
   rpcId,
   cancel: send => { this.open.delete(uiId); if (send) this.#session.server?.respond(rpcId, dec('cancel')); },
   answer: response => {
    this.open.delete(uiId);
    let d = 'decline';
    if (!response?.cancelled) {
     const idx = typeof response?.selectedIndex === 'number' ? response.selectedIndex : options.indexOf(response?.value);
     d = decisions[idx >= 0 ? idx : 2] || 'decline';
    }
    if (d === 'decline') { const it = this.#session._threadItems.open.get(itemId); if (it) it.denied = `Permission denied: you did not allow this ${kind === 'command' ? 'command' : kind === 'file' ? 'change' : 'request'}.`; }
    this.#session.server?.respond(rpcId, dec(d));
   },
  });
  this.#session._emit({ type: 'extension_ui_request', id: uiId, method: 'select', title, options, optionDetails: kind === 'command' && p?.cwd ? [{ description: `Runs in ${p.cwd}` }, { description: 'Codex runs this command again without asking, for the rest of this session.' }, { description: 'Codex is told you refused and carries on without it.' }] : [] });
  return undefined;
 }

 // request_user_input: Codex's own question tool. Questions always reach the user (no mode answers them).
 questions(p, rpcId) {
  const list = Array.isArray(p?.questions) ? p.questions.slice(0, 30) : [];
  if (!list.length) return { answers: {} };
  const questions = list.map((q, i) => ({
   id: str(q.id) || `q${i + 1}`,
   question: str(q.question) || str(q.header) || 'Question',
   ...(str(q.header) && str(q.header) !== str(q.question) ? { header: str(q.header).slice(0, 60) } : {}),
   multi: false,
   options: (Array.isArray(q.options) ? q.options : []).slice(0, 50).map(o => ({ label: str(o?.label), ...(str(o?.description) ? { description: str(o.description) } : {}) })).filter(o => o.label),
   ...(q.isSecret ? { secret: true } : {}),
  }));
  const uiId = `codex-ask-${rpcId}-${randomUUID().slice(0, 8)}`;
  this.open.set(uiId, {
   rpcId,
   cancel: send => { this.open.delete(uiId); if (send) this.#session.server?.respond(rpcId, { answers: {} }); },
   answer: response => {
    this.open.delete(uiId);
    const answers = {};
    if (!response?.cancelled) for (const q of questions) {
     const a = (Array.isArray(response?.answers) ? response.answers : []).find(x => x?.id === q.id) || {};
     const vals = [...(Array.isArray(a.selectedOptions) ? a.selectedOptions : []), str(a.customInput).trim()].filter(Boolean);
     answers[q.id] = { answers: vals };
    }
    if (!response?.cancelled) this.#session._emit({ type: 'notice', level: 'info', message: agyAnswerSummary(questions, response?.answers).slice(0, 4000) });
    this.#session.server?.respond(rpcId, { answers });
   },
  });
  this.#session._emit({ type: 'extension_ui_request', id: uiId, method: 'ask', questions });
  return undefined;
 }

 // An MCP server asking the user: a form is a question card; a form with no fields is a Yes / No confirmation (shown even
 // under Auto-approve or Full access: only the user's Yes accepts it); a URL to open is a card with the link.
 elicitation(p, rpcId) {
  const server = str(p?.serverName) || 'An MCP server';
  if (p?.mode === 'url' && /^https?:\/\//i.test(str(p.url))) {
   const uiId = `codex-url-${rpcId}-${randomUUID().slice(0, 8)}`;
   this.open.set(uiId, {
    rpcId,
    cancel: send => { this.open.delete(uiId); if (send) this.#session.server?.respond(rpcId, { action: 'cancel', content: null, _meta: null }); },
    answer: response => { this.open.delete(uiId); const ok = !response?.cancelled && (response?.selectedIndex === 0 || response?.value === 'Done'); this.#session.server?.respond(rpcId, { action: ok ? 'accept' : 'decline', content: null, _meta: null }); },
   });
   this.#session._emit({ type: 'extension_ui_request', id: uiId, method: 'select', title: `${server}: ${str(p.message).slice(0, 300) || 'open this link'}\n${p.url}`, options: ['Done', 'Decline'] });
   return undefined;
  }
  const mode = p?.mode === 'openai/form' || p?.mode === 'openaiForm' ? 'form' : p?.mode ?? 'form';
  if (elicitConfirmation(mode, p?.requestedSchema, p?.message)) {
   const uiId = `codex-confirm-${rpcId}-${randomUUID().slice(0, 8)}`;
   const title = `${this.#session._subagents.ofThread(p) ? 'Subagent · ' : ''}${server} asks for confirmation`;
   // A server that can remember the answer lists how in _meta.persist (Computer Use: 'session' = this conversation,
   // 'always' = every conversation); the chosen one goes back as _meta.persist and the server stops asking.
   const persist = Array.isArray(p?._meta?.persist) ? ['session', 'always'].filter(k => p._meta.persist.includes(k)) : [];
   const choices = [
    { label: 'Yes', persist: null },
    ...persist.map(k => k === 'session'
     ? { label: 'Yes, for this conversation', persist: k, description: 'It does not ask again in this conversation.' }
     : { label: 'Always allow', persist: k, description: 'It does not ask again, in any conversation.' }),
    { label: 'No', persist: null },
   ];
   this.open.set(uiId, {
    rpcId,
    cancel: send => { this.open.delete(uiId); if (send) this.#session.server?.respond(rpcId, { action: 'cancel', content: null, _meta: null }); },
    answer: response => {
     this.open.delete(uiId);
     if (response?.cancelled) { this.#session.server?.respond(rpcId, { action: 'cancel', content: null, _meta: null }); return; }
     if (!persist.length) {
      const ok = response?.confirmed === true;
      this.#session.server?.respond(rpcId, { action: ok ? 'accept' : 'decline', content: ok ? {} : null, _meta: null });
      return;
     }
     const idx = typeof response?.selectedIndex === 'number' ? response.selectedIndex : choices.findIndex(c => c.label === response?.value);
     const c = choices[idx];
     const ok = !!c && idx !== choices.length - 1;
     this.#session.server?.respond(rpcId, { action: ok ? 'accept' : 'decline', content: ok ? {} : null, _meta: ok && c.persist ? { persist: c.persist } : null });
    },
   });
   this.#session._emit(persist.length
    ? { type: 'extension_ui_request', id: uiId, method: 'select', title: `${title}\n${p.message.trim()}`, options: choices.map(c => c.label), optionDetails: choices.map(c => ({ description: c.description || '' })) }
    : { type: 'extension_ui_request', id: uiId, method: 'confirm', title, message: p.message.trim() });
   return undefined;
  }
  const parsed = agyElicitQuestions({ mode, requestedSchema: p?.requestedSchema, message: p?.message });
  if (parsed.error) { this.#session._emit({ type: 'notice', level: 'warning', message: `${server} asked something the panel cannot show (${parsed.error}); it was declined.` }); return { action: 'decline', content: null, _meta: null }; }
  if (str(p?.message) && parsed.questions.length > 1) parsed.questions[0].header = parsed.questions[0].header || str(p.message).slice(0, 60);
  const uiId = `codex-elicit-${rpcId}-${randomUUID().slice(0, 8)}`;
  this.open.set(uiId, {
   rpcId,
   cancel: send => { this.open.delete(uiId); if (send) this.#session.server?.respond(rpcId, { action: 'cancel', content: null, _meta: null }); },
   answer: response => {
    this.open.delete(uiId);
    if (response?.cancelled) { this.#session.server?.respond(rpcId, { action: 'decline', content: null, _meta: null }); return; }
    this.#session.server?.respond(rpcId, { action: 'accept', content: agyElicitContent(parsed.fields, response?.answers), _meta: null });
   },
  });
  this.#session._emit({ type: 'extension_ui_request', id: uiId, method: 'ask', questions: parsed.questions });
  return undefined;
 }

 closeAll(reply = true) {
  for (const [uiId, pnd] of [...this.open]) {
   this.open.delete(uiId);
   this.#session._emit({ type: 'extension_ui_request', id: randomUUID(), method: 'cancel', targetId: uiId });
   pnd.cancel(reply);
  }
 }
 answer(uiId, response) {
  const pnd = this.open.get(uiId);
  if (!pnd) return false;
  pnd.answer(response);
  return true;
 }
}

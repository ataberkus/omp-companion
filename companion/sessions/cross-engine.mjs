// Cross-engine tasks always use the ordinary session launcher and command path.
// A comparison is a list of session ids. No transcript or working folder is shared.
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { engineById, engineFor } from '../engines/index.mjs';
import { error, text, now } from '../core/util.mjs';
import { worktreeChanges } from '../workspaces/git.mjs';

const busy = s => ['running','queued'].includes(s.status) || s._task || s._bash || s._compacting || s.copying || s.queuedMessages?.length || s.uiRequests?.length;
const quota = message => /\b(?:insufficient_quota|insufficient credits|quota_exceeded|usage_limit_reached|resource_exhausted)\b|\b(?:quota|usage limit|spending limit|credit balance|weekly limit|daily limit|session limit|credits?)\b.{0,55}\b(?:exceeded|reached|exhausted|depleted|used up|too low|ran out|resets?)\b|\b(?:reached|hit|exceeded|exhausted|out of)\b.{0,40}\b(?:quota|usage limit|weekly limit|daily limit|session limit|credits?)\b/i.test(String(message || ''));
const fingerprint = files => createHash('sha256').update(JSON.stringify(files)).digest('hex');
const visible = m => ['user','assistant'].includes(m.role) && m.text && !m.control;
const elapsed = s => Math.max(0, (Date.parse(s.comparisonEnded || s.workFinishedAt) || Date.now()) - (Date.parse(s.comparisonStarted || s.workStartedAt || s.createdAt) || Date.now()));

async function changes(ctx, s) {
 if (s.setup) await ctx.protectFiles(s);
 let files;
 try {
  const result = await worktreeChanges(s, 'start');
  files = result.files;
  if (result.untrackedOmitted) files.push({ path: 'Untracked files', diff: result.untrackedOmitted + ' more files omitted' });
 } catch (e) {
  // A project outside Git still has the edits recorded on its transcript cards.
  if (!/not a Git repository/i.test(e.message)) throw e;
  files = s.messages.flatMap(m => m.tool?.files || []);
 }
 if (s.setup) await ctx.protectFiles(s);
 // A later edit to .gitignore can make a copied private file untracked.
 const key = name => path.resolve(s.cwd, name).normalize('NFC').toLowerCase();
 const exclude = new Set(s.setup ? ctx.copiedFiles(s).map(key) : []);
 return files.filter(f => f.path && f.diff && !exclude.has(key(f.path))).map(f => ({
  path: path.isAbsolute(f.path) ? path.relative(s.cwd, f.path) : f.path,
  diff: String(f.diff),
 }));
}

export function createCrossEngine(ctx) {
 const { store, lock, append, persist, command } = ctx;
 const find = id => store.sessions.find(s => s.id === id && !s.deleted && !s._deleting && !s.worktreeRemoved);
 const session = id => {
  const s = find(id);
  if (!s) throw error('Session not found.', 404);
  return s;
 };
 const other = (s, id) => {
  const engine = engineById(id);
  if (engine === engineFor(s)) throw error('Choose a different engine.');
  return engine;
 };
 async function compareView(id) {
  const s = session(id), group = s.comparison;
  if (!group) return { id: '', session: id, entries: [] };
  const entries = await Promise.all(group.entries.map(async entry => {
   const child = find(entry.id);
   if (!child) return { ...entry, status: entry.error ? 'error' : 'removed', removed: true, elapsedMs: 0, files: [] };
   const result = { id: child.id, engine: entry.engine, status: child.status, elapsedMs: elapsed(child), files: [] };
   if (entry.error || child.error) result.error = entry.error || child.error;
   if (child.setup && !['ready','skipped'].includes(child.setup.status)) result.status = 'Setup: ' + child.setup.status;
   if (child.copying) result.status = 'Copying';
   if (engineById(entry.engine).capabilities.reportsCost) result.cost = (child.cost || 0) + (child.subagentCost || 0);
   if (!child.copying && !child.copyFailed) {
    try { result.files = await changes(ctx, child); }
    catch (e) { result.error ||= 'Cannot read changes: ' + e.message; }
   }
   return result;
  }));
  return { id: group.id, session: s.id, winner: group.winner, entries };
 }
 async function compare(body) {
  const task = text(body.task, 'Task', 180000);
  if (!task || task.startsWith('/') || task.startsWith('!')) throw error('Enter a task in plain text.');
  if (!Array.isArray(body.engines) || body.engines.length < 2 || body.engines.length > 4 || new Set(body.engines).size !== body.engines.length) throw error('Choose at least two distinct engines.');
  const chosen = body.engines.map(engineById);
  return lock(body.session, async () => {
   const s = session(body.session), p = store.projects.find(x => x.id === s.projectId);
   if (!p) throw error('Project not found.', 404);
   if (s.comparison?.entries.some(e => e.id !== s.comparison.winner && find(e.id))) throw error('Finish the existing comparison first.', 409);
   const group = s.comparison = { id: randomUUID(), entries: [] };
   await persist(s);
   for (const engine of chosen) {
    const entry = { id: '', engine: engine.id };
    group.entries.push(entry);
    try {
     const choice = engine.choice(ctx, {});
     const child = await ctx.createSession(p, { title: (engine.name + ' · ' + task.split('\n')[0]).slice(0, 120), native: true, isolate: true });
     entry.id = child.id;
     if (!child.isolated || child.cwd === p.path) throw error('The engine did not receive an isolated folder.');
     child.comparisonParent = s.id; child.comparisonGroup = group.id;
     child.comparisonStarted = now();
     engine.configure(ctx, child, choice);
     await persist([s,child]);
     await lock(child.id, async () => {
      await command(child, { type: 'prompt', message: task });
     });
    } catch (e) { entry.error = e.message; }
    await persist(s);
   }
   append(s, 'system', 'Comparison started in separate folders: ' + chosen.map(e => e.name).join(', ') + '. Use Compare engines to see the results.');
   await persist(s);
   return compareView(s.id);
  });
 }
 async function choose(body) {
  return lock(body.session, async () => {
   const s = session(body.session), group = s.comparison;
   if (!group || !group.entries.some(e => e.id && e.id === body.winner)) throw error('Choose a current comparison session.', 409);
   const winner = session(body.winner);
   if (winner.comparisonGroup !== group.id || !winner.isolated || busy(winner)) throw error('Wait for the selected session to finish.', 409);
   if (group.winner && group.winner !== winner.id) throw error('Another result was already selected.', 409);
   const others = group.entries.map(e => find(e.id)).filter(x => x && x !== winner);
   const safe = x => x.comparisonGroup === group.id && x.comparisonParent === s.id && x.isolated && !busy(x);
   if (body.cleanup === true && !others.every(safe)) throw error('Stop the other sessions before cleaning up.', 409);
   if (!group.winner) {
    group.winner = winner.id;
    append(s, 'system', 'Selected ' + winner.title + '. Its isolated folder is kept for you to inspect and finish.');
    await persist(s);
   }
   if (body.cleanup === true) for (const x of others) await lock(x.id, async () => {
    if (!find(x.id) || !safe(x)) throw error('A comparison changed. Check the sessions before cleaning up.', 409);
    await ctx.finishWorktree(x, 'delete');
   });
   return compareView(s.id);
  });
 }

 // Store findings as a message, never in the session-list summaries. Neither the
 // review nor Request changes accepts a client-supplied file path or patch.
 const reports = new Map();
 function reviewView(id) {
  const s = session(id), review = s.crossReview;
  if (!review) return { id: '', session: id, engine: '', status: 'idle', text: '' };
  let status = review.status, message = review.error;
  if (status === 'sending') { status = 'error'; message = 'A previous request was interrupted. Check the conversation before sending again.'; }
  if (status === 'running' && !reports.has(review.id)) { status = 'error'; message = 'The companion restarted before the review finished. Run it again.'; }
  const text = review.messageId ? s.messages.find(m => m.id === review.messageId)?.text || '' : '';
  return { id: review.id, session: id, engine: review.engine, status, text, ...(message ? { error: message } : {}) };
 }
 async function review(body) {
  return lock(body.session, async () => {
   const s = session(body.session), engine = other(s, body.engine);
   if (busy(s) || reports.has(s.crossReview?.id)) throw error('Wait for the current work to finish.', 409);
   const files = (await changes(ctx, s)).filter(f => !/^\.env(?:\.|$)/i.test(path.basename(f.path)));
   if (!files.length) throw error('No changes to review yet.', 409);
   const patch = files.map(f => f.path + '\n' + f.diff).join('\n\n');
   if (patch.length > 190000 || files.some(f => /diff (?:truncated|omitted)|more files omitted/.test(f.diff))) throw error('The changes are too large to review together. Split the work into smaller turns.', 409);
   const job = await ctx.startReadOnlyReview(s, engine, 'Review these working changes:\n\n' + patch);
   const report = s.crossReview = { id: job.id, engine: engine.id, digest: fingerprint(files), status: 'running' };
   reports.set(job.id, job);
   job.closed.then(() => lock(s.id, async () => {
    if (ctx.closing || !find(s.id) || s.crossReview !== report) return;
    if (job.status === 'done' && job.text) {
     const message = append(s, 'system', engine.name + ' read-only review\n\n' + job.text.slice(0, 100000));
     report.messageId = message.id; report.status = 'done';
    } else { report.status = 'error'; report.error = job.error || 'Review stopped.'; }
    await persist(s);
   })).catch(() => { report.status = 'error'; report.error = 'Could not save this review.'; }).finally(() => reports.delete(job.id));
   await persist(s);
   return reviewView(s.id);
  });
 }
 async function requestChanges(body) {
  return lock(body.session, async () => {
   const s = session(body.session), r = reviewView(s.id);
   if (r.id !== body.reviewId || r.status !== 'done' || !r.text || busy(s)) throw error('This review cannot be sent. Refresh the session.', 409);
   const files = (await changes(ctx, s)).filter(f => !/^\.env(?:\.|$)/i.test(path.basename(f.path)));
   if (fingerprint(files) !== s.crossReview.digest) throw error('The files changed after review. Run another review.', 409);
   s.crossReview.status = 'sending';
   await persist(s);
   try { await command(s, { type: 'prompt', message: 'Request changes. Check each finding and address the valid ones.\n\n' + r.text }); }
   catch (e) { s.crossReview.status = 'error'; s.crossReview.error = e.message; await persist(s); throw e; }
   s.crossReview.status = 'sent';
   await persist(s);
   return reviewView(s.id);
  });
 }

 // One transfer per opt-in. The original panel and its folder stay together.
 // No CLI login is proof that extra paid usage is unavailable.
 async function resumeTransfer(s, consent) {
  const pending = s.quotaPending;
  if (!pending || engineFor(s).id !== pending.engine || busy(s)) throw error('This transfer is no longer current.', 409);
  if (!consent && ctx.budget?.blocked()) throw error('Automatic work is paused by the spending limit.', 402);
  const turns = s.messages.filter(visible);
  if (turns.at(-1)?.id !== pending.lastId) throw error('The conversation changed. Continue it manually.', 409);
  const engine = engineById(pending.engine);
  const context = turns.slice(-8).map(m => m.role + ': ' + m.text.slice(0, 12000)).join('\n\n');
  delete s.quotaPending;
  append(s, 'system', 'Continuing in ' + engine.name + ' with the recent conversation. ' + (consent ? 'You approved possible charges.' : 'Possible charges were approved when setting up the transfer.'));
  await persist(s);
  await command(s, { type: 'prompt', message: 'Continue this interrupted task in the same workspace. Check what is already complete first. Earlier conversation follows.\n\n' + context, control: true });
 }
 async function quotaHandoff(body) {
  return lock(body.session, async () => {
   const s = session(body.session);
   if (body.approve === true) {
    if (!s.quotaPending || s.quotaPending.engine !== body.engine || (body.lastId && s.quotaPending.lastId !== body.lastId)) throw error('There is no matching transfer.', 409);
    await resumeTransfer(s, true);
   } else {
    const engine = body.engine ? other(s, body.engine) : null;
    delete s.quotaPending;
    if (engine) s.quotaHandoff = { engine: engine.id, allowMetered: body.allowMetered === true };
    else delete s.quotaHandoff;
    append(s, 'system', engine ? 'On quota exhaustion, transfer once to ' + engine.name + (s.quotaHandoff.allowMetered ? '. Possible charges approved in advance.' : '. Ask before sending on the new engine.') : 'Quota transfer is off.');
    await persist(s);
   }
   return { session: s.id, engine: s.quotaHandoff?.engine || '', allowMetered: !!s.quotaHandoff?.allowMetered };
  });
 }
 const waiting = new Set();
 function onFailure(s) {
  if (s.comparisonGroup) s.comparisonEnded ||= now();
  const setting = s.quotaHandoff;
  if (!setting || waiting.has(s.id) || !quota(s.error)) return;
  waiting.add(s.id);
  setImmediate(() => void lock(s.id, async () => {
   if (ctx.closing || ctx.handingOver || !find(s.id) || s.hidden || s.status !== 'error' || s.quotaHandoff !== setting || s._retry || !quota(s.error)) return;
   ctx.cancelResume(s);
   const next = other(s, setting.engine), from = engineFor(s), last = s.messages.findLast(visible);
   if (!last || busy(s)) throw error('Check the session and clear queued work before transferring.');
   if (ctx.budget?.blocked()) throw error('Automatic work is paused by the spending limit.');
   delete s.quotaHandoff;
   await persist(s);
   await command(s, { type: 'engine', engine: next.id });
   s.quotaPending = { engine: next.id, lastId: last.id };
   append(s, 'system', from.name + ' ran out of quota. Transferred to ' + next.name + '.' + (setting.allowMetered ? '' : ' No prompt sent. Open Quota transfer to approve possible charges.'));
   await persist(s);
   if (setting.allowMetered) await resumeTransfer(s, false);
  }).catch(e => {
   if (!ctx.closing && find(s.id)) { append(s, 'system', 'Quota transfer paused: ' + e.message); ctx.scheduleSave(s); }
  }).finally(() => waiting.delete(s.id)));
 }
 function onSettle(s) { if (s.comparisonGroup) s.comparisonEnded ||= now(); }
 return { compareView, compare, choose, reviewView, review, requestChanges, quotaHandoff, onFailure, onSettle };
}

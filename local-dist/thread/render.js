// Rendering a conversation's messages.
import { fmtMs } from '../activity/format.js';
import { showThreadImages } from '../activity/images.js';
import {
  activityBlock, activityParts, cachedPart, groupCtx, groupParts, msgParts, unreadSteer, useParts,
} from '../activity/rows.js';
import { md, messageSearch, thread } from '../app/services.js';
import { diffMode, holdDiffMode } from '../changes/diff.js';
import { images } from '../composer/images.js';
import { pdfChips } from '../composer/pdf.js';
import { lean } from '../core/device.js';
import { $, clock, esc } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { turnMeta } from '../engines/labels.js';
import { LEGACY_CODEX_DIAG } from '../extensions/diagnostics.js';
import { modelName } from '../models/labels.js';
import { advisorReview } from '../panel/advisor.js';
import { setKeyed } from '../ui/dom-patch.js';

export function renderThread(messages, status, ownerId, opts = {}) {
  holdDiffMode(diffMode()); useParts(ownerId);
  try {
    const found = messageSearch.page(ownerId);
    if (!found) return threadPass(messages, status, ownerId, opts);
    threadPass(found.messages, 'history', ownerId, { head: found.head, speaker: opts.speaker, search: true });
    messageSearch.reveal();
  } finally { holdDiffMode(''); }
}
function threadPass(messages, status, ownerId, opts) {
  // Drop hidden advisor messages up front so they don't split activity groups, and the commands a button, menu or
  // shortcut sent for the user (control): their output stays.
  if (S.advHidden || messages.some(m => m.control)) messages = messages.filter(m => !m.control && (!S.advHidden || (m.role !== 'advisor' && m.role !== 'advisor-update')));
  const p = S.sending.get(S.view), pending = p && 'text' in p && !p.queued ? p : null;
  const last = messages[messages.length - 1];
  // Advisor reviews sort by time and can land after a running tool; the live tail is the last main-agent message. Steers OMP
  // hasn't read wait at the end of the thread, below the activity that is still streaming into the tail.
  const mainEnd = messages.findLastIndex(m => !m.adv && !unreadSteer(m) && !m.role?.startsWith('live-')), tail = messages[mainEnd];
  const runningTools = messages.reduce((n, m) => n + (m.tool?.status === 'running' ? 1 : 0), 0);
  // Tool images can land on a finished row (a transcript reload) without any other change.
  const toolImages = messages.reduce((n, m) => n + (m.tool?.images?.length || 0), 0);
  // The server keeps only the last 8,000 chars of live output, so its length stops changing: sign the tail too.
  const liveOutput = messages.filter(m => m.tool?.status === 'running').map(m => (m.tool.result?.length || 0) + (m.tool.result?.slice(-64) || '')).join();
  const steers = messages.filter(m => m.steer).map(m => m.id + m.steer).join();
  // Seconds since OMP last reported anything; bucketed so the quiet-turn notice ticks without re-rendering every poll.
  const idle = status === 'running' && opts.lastActivityAt ? Math.max(0, (Date.now() - new Date(opts.lastActivityAt)) / 1000) : 0;
  // History actions (Edit & resend, Regenerate, Branch from here), only while the session is idle. A user message can be
  // branched from once its OMP entry ID is known; Edit and Regenerate act on OMP's last prompt, so they show only when
  // the thread's last user message is that prompt (recorded by OMP, not a steer or a companion-only command like /usage).
  let lastUser = -1, lastReply = -1;
  if (opts.history) {
    for (let i = 0; i < messages.length; i++) if (messages[i].role === 'user') lastUser = i;
    const u = messages[lastUser];
    if (u && !u.steer && (u.entryId || u.ompAt)) { for (let i = lastUser + 1; i < messages.length; i++) if (messages[i].role === 'assistant') lastReply = i; }
    else lastUser = -1;
  }
  const sig = [ownerId, !!opts.page?.reading, opts.page?.hasMore, opts.page?.historyIncomplete, messages[0]?.id, messages.length, last?.id, last?.text?.length, last?.text?.slice(-64), last?.pdfs?.length, last?.tool?.status, tail?.id, tail?.text?.length, tail?.text?.slice(-64), runningTools, toolImages, liveOutput, steers, S.editSteer?.id, status, opts.asking, opts.compacting, opts.retry?.attempt, opts.task, idle >= 20 ? Math.floor(idle / 10) : 0, pending?.text, pending?.imagePreview?.length, pending?.pdfs?.length, S.expandAll, diffMode(), S.advReviews, S.advImportant, S.advHidden, opts.extra || '', opts.history ? messages.filter(m => m.entryId).length + ':' + lastUser + ':' + lastReply : '', lean() ? 1 : 0].join('|');
  // A spoken reply can still be streaming above a delegation, a typed command or its agent reply.
  const spoken = messages.findLast(m => m.role === 'live-assistant')?.text;
  if (sig === S.lastSig && spoken === S.lastSpoken) return;
  S.lastSpoken = spoken;
  const scroller = $('#scroller');
  // Near the bottom, the thread follows new output, unless the user's thumb or wheel is moving it (userScrolling).
  const nearBottom = (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160 && !thread.userScrolling()) || !$('#thread').children.length;
  // [key, html] parts for setKeyed: a poll rebuilds only the parts whose markup changed (the streaming tail, mostly).
  // A key repeats only for messages without unique IDs, which then key by position. html may be a builder, called only
  // for the parts the thread window shows (windowParts); one that builds nothing is left out then.
  const parts = [], seen = new Map();
  const add = (key, html, nest) => { if (!html) return; const n = seen.get(key) || 0; seen.set(key, n + 1); parts.push([n ? key + '#' + n : key, html, nest]); };
  if (opts.head) add('head', opts.head);
  else if (status === 'history' && !opts.page?.reading) add('hist', `<div class="history-note">📜 Saved OMP session. Type below to continue it here. It picks up exactly where it left off.</div>`);
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.adv) {
      const group = [];
      while (i < messages.length && messages[i].adv) group.push(messages[i++]);
      i--;
      add('adv:' + group[0].id, () => advisorReview(group));
      continue;
    }
    if (m.role === 'tool' || m.role === 'thinking') {
      const group = [];
      while ((!opts.search || !group.length) && i < messages.length && !messages[i].adv && (messages[i].role === 'tool' || messages[i].role === 'thinking')) group.push(messages[i++]);
      i--;
      const live = status === 'running' && i === mainEnd;
      // The live group changes on every poll: it goes to setKeyed with its rows as parts, to be patched in place.
      if (live) { const a = activityParts(group, true); add('act:' + group[0].id, a.html, a); }
      else add('act:' + group[0].id, () => cachedPart(groupParts, group, groupCtx(group), () => activityBlock(group, false)));
      continue;
    }
    if (m.role === 'live-delegation') {
      add('msg:' + m.id, () => `<div class="live-request"><b>Delegated to agent</b> · <em>${esc(m.text)}</em></div>`);
      continue;
    }
    if (m.role === 'live-user' || m.role === 'live-assistant') {
      const user = m.role === 'live-user';
      add('msg:' + m.id, () => `<div class="msg ${user ? 'user' : 'assistant'} spoken"><div class="who">${user ? 'You · live' : 'Live voice'}<time>${esc(clock(m.at))}</time></div><div class="bubble">${esc(m.text)}</div></div>`);
      continue;
    }
    // Codex config diagnostics an older companion wrote into the chat one card each: one folded line here.
    if (!opts.search && m.role === 'system' && !m.level && LEGACY_CODEX_DIAG.test(m.text)) {
      const group = [];
      while (i < messages.length && messages[i].role === 'system' && !messages[i].level && LEGACY_CODEX_DIAG.test(messages[i].text)) group.push(messages[i++]);
      i--;
      add('cdiag:' + group[0].id, () => `<details class="msg system codex-diag-old" data-key="cdiag:${esc(group[0].id)}"><summary class="bubble">Codex config: ${group.length === 1 ? '1 warning' : group.length + ' warnings'} from this session’s start (Codex ran on past them)</summary><div class="bubble">${group.map(g => `<p>${esc(g.text)}</p>`).join('')}</div></details>`);
      continue;
    }
    if (m.role === 'system') {
      // The level the companion gave it; older cards without one are read from their words.
      const err = m.level ? m.level === 'error' : /error|fail|could not|cannot|not running|timed out|exited|unexpectedly/i.test(m.text);
      add('msg:' + m.id, `<div class="msg system ${err ? 'err' : ''}"><div class="bubble">${esc(m.text)}</div></div>`);
      continue;
    }
    if (m.role === 'advisor') {
      const shown = (m.notes || []).filter(n => !S.advImportant || n.severity === 'concern' || n.severity === 'blocker');
      shown.forEach((note, j) => {
        const level = ['nit', 'concern', 'blocker'].includes(note.severity) ? note.severity : 'nit';
        add('note:' + m.id + ':' + j, () => `<div class="msg advisor ${level}"><div class="who">Advisor${note.advisor ? ' · ' + esc(note.advisor) : ''}<span class="severity">${esc(level)}</span><time>${esc(clock(m.at))}</time></div><div class="bubble md">${md(note.note)}</div></div>`);
      });
      continue;
    }
    if (m.role === 'advisor-update') {
      add('upd:' + m.id, () => `<details class="advisor-update" data-key="upd:${esc(m.id)}"><summary>Session update <time>${esc(clock(m.at))}</time></summary><div class="md">${md(m.text)}</div></details>`);
      continue;
    }
    const user = m.role === 'user';
    const editing = user && m.steer === 'pending' && S.editSteer?.id === m.id;
    // The engine the steer waits on, with how it reads one (OMP sessions name no speaker).
    const agent = opts.speaker || 'OMP';
    const steerHow = agent === 'Claude Code' ? 'Claude Code reads steers at its next tool call, or when its current turn ends'
      : agent === 'Antigravity CLI' ? 'Antigravity CLI takes a steer into the running turn and reads it after its current step. Until it takes it (a permission or question card holds steers back), you can edit or cancel it'
      : agent === 'Codex CLI' ? 'Codex CLI takes a steer into the running turn (turn/steer) and reads it at its next step. Until it takes it (an approval or question card holds steers back), you can edit or cancel it'
      : 'OMP reads steers at the next tool or turn boundary';
    const steer = user && m.steer === 'pending' ? `<span class="steer-state" title="${esc(steerHow)}">Steering · waiting for ${esc(agent)}</span>${editing ? '' : `${m.hasImage || m.pdfs?.length ? '' : `<button class="steer-btn" data-steeract="edit_steer" data-id="${esc(m.id)}">Edit</button>`}<button class="steer-btn" data-steeract="cancel_steer" data-id="${esc(m.id)}">Cancel</button>`}`
      : user && m.steer === 'received' ? `<span class="steer-state" title="${esc(agent)} has taken this steer; it can no longer be edited or cancelled">Steering · delivery started</span>`
      : user && m.steer === 'dropped' ? `<span class="steer-state dropped" title="${agent === 'Claude Code' || agent === 'Antigravity CLI' || agent === 'Codex CLI' ? `${esc(agent)} did not take this message; send it again` : `The turn ended before ${esc(agent)} read this message; send it again`}">Not delivered</span>${status !== 'history' && !m.hasImage && m.pdfs?.every(p => p.path) !== false ? `<button class="steer-btn" data-steeract="resend" data-id="${esc(m.id)}" title="Send this message again">Resend</button>` : ''}` : '';
    const history = !opts.history || m.steer ? ''
      : i === lastUser ? '<button class="steer-btn" data-msgact="edit" title="Go back to before this message in a new OMP session file and put it in the composer">Edit &amp; resend</button>'
      : i === lastReply ? '<button class="steer-btn" data-msgact="regenerate" title="Go back to before your last message in a new OMP session file and send it again">Regenerate</button>'
      : user && m.entryId ? `<button class="steer-btn" data-msgact="branch" data-entry="${esc(m.entryId)}" title="Continue in a new OMP session file from just before this message; it goes back in the composer">Branch from here</button>` : '';
    // Every input of the message's markup besides the message itself (see cachedPart).
    const ctx = [steer, history, editing ? S.editSteer.text : '\u0002', opts.speaker || '', !user && m.model ? modelName(m.model) : '', m.turn ? JSON.stringify(m.turn) : ''].join('\u0001');
    add('msg:' + m.id, () => cachedPart(msgParts, [m], ctx, () => {
      const image = m.imagePreview || m.images?.length ? images(m.imagePreview, m.images) : m.hasImage ? '<span class="msg-image-label">Image attached</span>' : '';
      // PDFs as chips that open the stored file; one with no stored details (an older message) gets the label instead.
      const docs = m.pdfs?.length ? pdfChips(m.pdfs, true) : user && m.text === 'PDF attached' ? '<span class="msg-image-label">PDF attached</span>' : '';
      const own = (m.hasImage && m.text === 'Image attached') || (user && m.text === 'PDF attached') ? '' : md(m.text, user);
      const body = editing ? `<div class="bubble steer-edit"><textarea data-steerinput rows="3" aria-label="Edit steer"${spell()}>${esc(S.editSteer.text)}</textarea><div class="queued-edit-actions"><button class="btn sm ghost" data-steerclose>Discard</button><button class="btn sm primary" data-steersave="${esc(m.id)}">Save ↵</button></div></div>`
        : `<div class="bubble md">${own}${image}${docs}</div>`;
      return `<div class="msg ${user ? 'user' : 'assistant'}${m.steer ? ' steer-' + esc(m.steer) : ''}" data-key="msg:${esc(m.id)}"><div class="who">${user ? (m.from ? `<span title="Sent from a collab session">${esc(m.from)}</span>` : 'You') : esc(opts.speaker || 'OMP')}${!user && m.model ? `<span class="who-model">${esc(modelName(m.model))}</span>` : ''}${steer}${history}${!user ? turnMeta(m.turn) : ''}<time>${esc(clock(m.at))}</time></div>
        ${body}</div>`;
    }));
  }
  if (pending && !messages.some(m => m.role === 'user' && m.text === pending.text && new Date(m.at) >= pending.at - 5000)) {
    add('pending', `<div class="msg user"><div class="who">You<time>sending…</time></div><div class="bubble md">${pending.text ? md(pending.text, true) : ''}${images(pending.imagePreview)}${pdfChips(pending.pdfs, false)}</div></div>`);
  }
  // A waiting question speaks for itself, in the box right below.
  if (!opts.asking && (opts.compacting || opts.task || opts.retry || (status === 'running' && ((tail?.role !== 'tool' && tail?.role !== 'thinking') || idle >= 20)) || status === 'queued' || (pending && status !== 'history'))) {
    let label = opts.task ? esc(opts.task) : opts.compacting ? 'Compacting context…' : status === 'queued' || pending ? `Starting ${esc(opts.speaker || 'OMP')}…` : `${esc(opts.speaker || 'OMP')} is working…`;
    if (opts.retry) label = `Retrying after an error (attempt ${+opts.retry.attempt} of ${+opts.retry.maxAttempts})${opts.retry.error ? ': ' + esc(opts.retry.error.slice(0, 200)) : ''} <button class="btn sm ghost" data-act="abortRetry">Stop retrying</button>`;
    if (!opts.compacting && !opts.retry && !opts.task && !pending && status === 'running' && idle >= 20) {
      const waitingOn = runningTools ? `Running ${runningTools === 1 ? 'a tool' : runningTools + ' tools'}` : tail?.role === 'tool' ? 'Waiting for the model after the last tool call' : 'Waiting for the model';
      label = `${waitingOn} · no activity for ${fmtMs(Math.floor(idle) * 1000)}`;
    }
    add('working', `<div class="working${idle >= 120 && status === 'running' ? ' quiet' : ''}" role="status" title="${idle >= 120 ? esc(opts.speaker || 'OMP') + ' has not reported anything for a while. It may be waiting on a slow model response. Press Stop and resend if it never recovers.' : ''}"><span class="spinner"></span> ${label}</div>`);
  }
  if (opts.tail) add('tail', opts.tail);
  if (!messages.length && !pending && status !== 'history' && !opts.head) add('empty', `<div class="history-note">This session is ready. Send the first message below.</div>`);
  // Keep the in-progress steer edit across re-renders triggered by live events.
  const draft = $('#thread [data-steerinput]'), focused = draft && document.activeElement === draft;
  if (draft && S.editSteer) S.editSteer.text = draft.value;
  // Back in a conversation left while reading above its end: its window opens where it was, not at the latest.
  const place = thread.viewPlace(ownerId);
  const shown = thread.windowParts(parts, ownerId, nearBottom && !place).map(([k, h, x]) => [k, typeof h === 'function' ? h() : h, x]).filter(p => p[1]);
  thread.pageControls(shown, opts.page);
  setKeyed($('#thread'), shown);
  S.lastSig = sig; // only once rendered: a throwing render retries on the next poll instead of claiming it is done
  showThreadImages($('#thread'));
  const fresh = $('#thread [data-steerinput]');
  if (fresh && S.editSteer) { if (fresh !== draft) fresh.value = S.editSteer.text; if (focused || S.editSteer.focus) { fresh.focus(); if (S.editSteer.focus) fresh.setSelectionRange(fresh.value.length, fresh.value.length); S.editSteer.focus = false; } }
  if (place) thread.restorePlace(place);
  else if (!thread.restoreScroll(ownerId, scroller) && nearBottom) scroller.scrollTop = scroller.scrollHeight;
  thread.syncReading();
}

// The bar above a conversation.
import { plural } from '../activity/format.js';
import { askConfirmation, crossEngineUI, pushSettings, tasksUI } from '../app/services.js';
import { autoShutdownPill, offlinePill } from '../app/status-pills.js';
import { refresh, refreshNative } from '../app/sync.js';
import { completable } from '../composer/composer.js';
import { composerIcons } from '../composer/queue.js';
import { voiceAvailable } from '../composer/voice.js';
import { api } from '../core/api.js';
import { phone } from '../core/device.js';
import { $, STATUS, agoText, base, esc, fmtTokens, norm } from '../core/format.js';
import { S } from '../core/state.js';
import {
  CODEX_MODES, agyBadge, agyModelLabel, agyModelLabelFull, agyRow, claudeBadge, claudeModelLabel,
  claudeModelLabelFull, claudeRow, codexBadge, codexIdOfRow, codexMode, codexModeLabel, codexModelLabel,
  codexModelLabelFull, codexRatePill, codexRow, isAgy, isClaude, isCodex, ompBadge, usd4,
} from '../engines/labels.js';
import {
  agyLiveOf, cliLiveOf, cliLiveOfSession, codexLiveOf, liveBadge, ompLiveOf, takeoverButton, takeoverItems,
} from '../engines/live.js';
import { agyMenu, claudeMenu, codexMenu } from '../engines/menus.js';
import { engineView, features } from '../engines/views.js';
import { codexDiagPill, ompWarnPill } from '../extensions/diagnostics.js';
import { isCopyS } from '../home/isolation.js';
import { modelInfo, modelLabel, sessionModel } from '../models/labels.js';
import { changesButton, sideButton } from '../panel/activity.js';
import { launchCount } from '../sessions/launch-options.js';
import { itemHash, pathColor, pendingPlan, projectOf, waitingLabel, workTime } from '../sessions/model.js';
import { neededElsewhere } from '../sidebar/navigation.js';
import { contextMeta, hasPrompt, metaHtml } from './context-meta.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { ICON_MORE, ICON_SIDEBAR, inboxIcon } from '../ui/icons.js';
import { toast } from '../ui/toast.js';

export async function continueEngine(s, engine) {
  const view = engineView(engine);
  if (!await askConfirmation(`Continue this conversation in ${view.name}? ${view.continuation}`)) return;
  try { await api('/sessions/continue-' + view.id, { id: s.id }, { timeout: 150000 }); await refresh(); refreshNative(); toast('Continues in ' + view.name); }
  catch (e) { toast(e.message, 'err'); }
}
export const menuGroup = (label, items) => `<details class="menu-group" data-key="mg:${label}"><summary>${label}</summary>${items}</details>`;
function phonePlanItem(s) {
  const mode = s.planMode, supported = mode?.available === true;
  const plan = (supported || s._planSupported === true && mode?.available !== false) && s._planSupported !== false && mode?.available !== false;
  const busy = S.planBusy.has(s.id) || ['running', 'queued'].includes(s.status) || s._task || s._bash;
  const on = supported && !!mode.enabled;
  return plan ? `<button class="phone-only" data-plan-toggle="${esc(s.id)}" aria-pressed="${on}" title="Toggle native plan mode (Alt+Shift+P)" ${busy ? 'disabled' : ''}><span class="check" aria-hidden="true">${on ? '✓' : ''}</span>Plan mode (read-only planning)</button>` : '';
}
// The session's cost with what its subagents cost (subagentCost, companion/sessions/history.mjs: their transcripts, nested ones
// included). Claude Code sessions have none: their turn cost already covers their subagents.
function sessionCostMeta(s) {
  const own = s.cost > 0 ? s.cost : 0, subs = s.subagentCost > 0 ? s.subagentCost : 0;
  const tip = subs ? `Session cost: ${usd4(own)} for this session + ${usd4(subs)} for its subagents` : 'Session cost';
  return `<span title="${esc(tip)}">${usd4(own + subs)}</span>`;
}
export function renderTopbarSession(s) {
  const p = projectOf(s), cc = isClaude(s), ag = isAgy(s), cx = isCodex(s), live = cliLiveOfSession(s);
  const asking = s.uiRequests?.length > 0;
  const state = asking || pendingPlan(s) ? `<span class="pill ask">${waitingLabel({ plan: !asking })}</span>` : `<span class="pill ${s.status}">${s.status === 'running' ? '<span class="spinner" style="width:10px;height:10px"></span>' : ''}${esc(STATUS[s.status] || s.status)}</span>`;
  const full = s.contextPercent >= 70, context = contextMeta(s.contextTokens, s.contextWindow || modelInfo(sessionModel(s))?.contextWindow, s.contextPercent);
  // The header says what is going on and where. What it runs on and what it cost sits in ⋯, until the context runs low.
  const extra = [
    live ? liveBadge(live, true) : '',
    live?.conflict && (s.status === 'running' || s.status === 'queued') ? `<button type="button" class="btn-reset pill error" data-act="abort" title="${cc ? 'Claude Code' : ag ? 'Antigravity CLI' : cx ? 'Codex CLI' : 'OMP'} runs this session here and in a terminal at once, so its transcript can fork. Stop the turn here.">Open here and in a terminal: may fork · Stop here</button>` : '',
    s.isolated && s.branch && s.branch !== 'workspace' ? `<span${isCopyS(s) ? ` title="${esc('Folder copy of ' + (s.copyOf || p?.path || 'the project folder') + ' at ' + s.cwd)}"` : ''}>⎇ ${esc(s.branch)} ${isCopyS(s) ? '(copy)' : '(worktree)'}</span>` : '',
    s.copying ? `<button type="button" class="btn-reset pill" data-act="copyCancel" title="Stop copying the folder and remove this session">Copying the folder · Cancel</button>` : '',
    full ? context : '',
    cx ? codexRatePill(s) + codexDiagPill(s) : cc || ag ? '' : ompWarnPill(s),
    s.goal?.objective ? `<span class="goal" title="${esc(`Goal (${s.goal.status}): ${s.goal.objective}`)}">🎯 ${esc(s.goal.objective.slice(0, 60))}</span>` : '',
    offlinePill(), autoShutdownPill(), workTime(s),
  ].join('');
  const details = [
    cc ? `<button type="button" class="btn-reset mdl-meta" data-act="model" title="Change the Claude model and effort">${composerIcons.model} ${esc(claudeModelLabelFull(s.claudeModel || s.model, s.thinkingChoice))}</button>`
    : ag ? `<button type="button" class="btn-reset mdl-meta" data-act="model" title="Change the Antigravity model and effort">${composerIcons.model} ${esc(agyModelLabelFull(s.agyModel || s.model, s.thinkingChoice))}</button>`
    : cx ? `<button type="button" class="btn-reset mdl-meta" data-act="model" title="Change the Codex model and reasoning effort">${composerIcons.model} ${esc(codexModelLabelFull(s.codexModel || s.model, s.thinkingChoice))}</button><button type="button" class="btn-reset pill${codexMode(s) === 'bypassPermissions' ? ' error' : ''}" data-act="permMode" title="${esc((CODEX_MODES.find(x => x[0] === codexMode(s)) || [])[2] || '')} · Shift+Tab cycles">${esc(codexModeLabel(codexMode(s)))}</button>`
    : sessionModel(s) ? `<button type="button" class="btn-reset mdl-meta" data-act="model" title="Change model">${composerIcons.model} ${esc(modelLabel(sessionModel(s), s.thinking))}</button>` : '',
    s.branch && s.branch !== 'workspace' ? `<span>⎇ ${esc(s.branch)}</span>` : '',
    // A cost shows with or without a token count: some engines report what a turn cost but not its tokens.
    s.tokens || s.cost > 0 || s.subagentCost > 0 || s.advisor?.cost > 0 ? `<span class="meta-usage">${[s.tokens ? fmtTokens(s.tokens) + ' tokens' : '', s.cost > 0 || s.subagentCost > 0 || s.advisor?.cost > 0 ? sessionCostMeta(s) : ''].filter(Boolean).join(' · ')}${s.advisor?.cost > 0 ? ` + <span title="Advisor cost">${usd4(s.advisor.cost)}</span>` : ''}</span>` : '',
    context,
    (cc || ag || cx) && s._turnCost > 0 ? `<span title="Cost of the last turn${cx ? ' (Codex’s own estimate)' : ''}">turn ${usd4(s._turnCost)}</span>` : '',
    s.fast?.active ? '<span class="pill" title="Fast mode is active">Fast</span>' : '',
  ].join('');
  const waiting = neededElsewhere(s.id);
  const btn = [waiting ? `<button class="btn sm next-btn" data-act="nextNeeded" aria-keyshortcuts="Alt+J" title="Next session that needs you (Alt+J)" aria-label="Next session that needs you, ${waiting} waiting"><span class="next-lbl">Next</span><span class="next-count">${waiting}</span>${inboxIcon('M5 12h14M13 6l6 6-6 6')}</button>` : '',
    changesButton(s.messages || [], 's:' + s.id, S.tx?.session === s.id && S.tx.hasMore)];
  const side = sideButton();
  if (!phone()) btn.push(side);
  const engine = cc ? claudeBadge() : ag ? agyBadge() : cx ? codexBadge() : ompBadge();
  const place = p?.name || base(p?.path || s.cwd || ''), where = place ? `<span class="ws-chip" style="--pc:${esc(p?.color || pathColor(s.cwd))}" title="${esc('Workspace ' + place + '\n' + (p?.path || s.cwd))}">${esc(place)}</span>` : '';
  const summary = phone() ? `<div class="session-state">${offlinePill() || state}${where}${s.planMode?.enabled ? '<span>Read-only plan</span>' : ''}</div>` : `<div class="meta">${state}${where}${engine}${extra}</div>`;
  if (live) btn.unshift(takeoverButton(live));
  // Phones have Mark as done under the thumb: in the empty composer, and first in this menu while a draft holds that place.
  const done = completable(s);
  if (done && !phone() && s.status === 'review') btn.push(`<button class="btn sm primary" data-act="complete" aria-label="Mark as done">${composerIcons.check} <span class="lbl">Mark as done</span></button>`);
  const idle = s.status !== 'running' && s.status !== 'queued';
  const pref = (key, on, label, yes = true, no = false) => `<button data-pref="${key}" data-value="${esc(JSON.stringify(on ? no : yes))}" aria-pressed="${!!on}"><span class="check" aria-hidden="true">${on ? '✓' : ''}</span>${esc(label)}</button>`;
  // Stop lives in the composer (■) while a turn runs; the menu keeps it too, so the bar spends no room on a duplicate.
  // What is used often stays in the open; the rest folds into named groups. <!--mode--> and <!--resume--> are filled per engine.
  const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Show sidebar" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button><a class="btn sm ghost back-btn" href="#/inbox" aria-label="Back to the inbox">${inboxIcon('m15 5-7 7 7 7')}</a>
      <div class="title-block"><div class="title-line"><h1 title="${esc(s.title)}">${esc(s.title)}</h1></div>${summary}</div>
      <div class="actions">${btn.join('')}
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" title="More" aria-expanded="false">${ICON_MORE}</button><div class="menu-pop">
          <div class="session-details">${phone() ? engine : ''}${metaHtml(p?.path || s.cwd, (phone() ? extra : '') + details)}</div>
          ${idle ? '' : '<button class="danger" data-act="abort">Stop the current turn</button>'}
          ${done && (phone() || s.status !== 'review') ? '<button data-act="complete">Mark as done</button>' : ''}
          <button data-act="rename">Rename session…</button>
          <button data-act="lastReply">Copy last reply</button>
          <button data-act="btwOpen">Ask a side question (/btw)…</button>
          <button data-act="newHere">New session in this folder</button>
          ${idle && !live && features(s).goal ? `<button data-act="startGoal">${s.goal?.objective ? 'Replace goal' : 'Start goal'}…</button>` : ''}
          ${idle && !live && features(s).loop && !s._loop && !s._unhosted?.includes('loop') ? '<button data-act="startLoop">Start loop…</button>' : ''}
          ${phone() && side ? '<button data-act="side">Background tasks and advisors</button>' : ''}
          <button data-act="usage" aria-haspopup="dialog">Provider usage</button>
          ${phone() && s.planMode?.enabled ? `<button data-plan-review="${esc(s.id)}" ${S.planBusy.has(s.id) || !idle || s._task || s._bash ? 'disabled' : ''}>Reopen plan review</button>` : ''}${phonePlanItem(s)}
          <div class="menu-sep"></div>
          <!--mode-->
          ${menuGroup('Conversation', `
          ${idle ? '<button data-act="compact">Compact context…</button>' : ''}
          <button data-act="tree">Session tree…</button>
          ${idle && hasPrompt(s) ? '<button data-act="editLast">Edit last message…</button><button data-act="regenerate">Regenerate last reply</button>' : ''}
          ${idle ? '<button data-act="branch">Branch from an earlier message…</button><button data-act="handoff">Hand off to a fresh session…</button><button data-act="newSession">Start a fresh OMP session (/new)…</button><button data-act="switchSession">Switch to another saved session…</button>' : ''}
          ${voiceAvailable(s) ? `<button data-act="voice" data-voice="${s._live ? 'stop' : 'start'}">${s._live ? 'End live voice call' : 'Start live voice on the companion computer'} (/live)</button>` : ''}`)}
          ${menuGroup('Folder and git', `
          ${S.role === 'read' ? '' : '<button data-act="turnHistory">Undo or redo file changes…</button>'}
          <button data-act="commit">Commit changes in this folder…</button>
          <button data-act="gitHistory">Branch &amp; recent commits</button>
          ${isCopyS(s) ? '<button data-act="worktree">Finish copy (apply, delete)…</button>' : s.isolated && s.branch?.startsWith('omp-web/') ? '<button data-act="worktree">Finish worktree (merge, push, delete)…</button>' : ''}
          <button data-act="terminal" data-path="${esc(s.cwd)}">Open terminal in this folder</button>
          <button data-copy-text="${esc(s.cwd)}">Copy working directory</button>`)}
          ${crossEngineUI.menu(s)}
          ${menuGroup('Continue elsewhere', `<!--resume-->
          ${cc || ag || cx ? '' : (live ? takeoverItems(live) : s.sessionFile ? '<button data-act="handBack">Hand back to the terminal…</button>' : '')
          + (idle && s.provider === 'anthropic' && hasPrompt(s) ? '<button data-act="continueClaude">Continue in Claude Code…</button>' : '')
          + (idle && hasPrompt(s) ? '<button data-act="continueAgy">Continue in Antigravity CLI…</button><button data-act="continueCodex">Continue in Codex CLI…</button>' : '')}
          ${s.sessionFile ? `<button data-copy-text="omp --resume &quot;${esc(s.sessionFile)}&quot;">Copy terminal resume command</button><button data-copy-text="${esc(s.sessionFile)}">Copy OMP session file path</button>` : ''}`)}
          ${menuGroup('Share and stats', `
          <button data-act="export">Export as HTML</button>
          ${s.sessionFile ? '<button data-act="share">Share session…</button>' : ''}
          <button data-act="stats">Session stats</button>`)}
          ${menuGroup('Model and options', `
          <button data-act="cycleModel">Next model (OMP cycle)</button>
          <button data-act="cycleThinking">Next thinking level</button>
          ${idle ? `<button data-act="launch">Launch options…${launchCount(s.launch) ? ` <small>${launchCount(s.launch)} set</small>` : ''}</button>` : ''}
          ${pref('fast', s.fast?.enabled, 'Fast mode')}
          ${pref('autoCompaction', s.autoCompaction !== false, 'Auto-compact when context is full')}
          ${pref('autoRetry', s.prefs?.autoRetry !== false, 'Retry failed requests automatically')}
          ${pref('steeringMode', s.modes?.steering === 'all', 'Deliver all steers at once', 'all', 'one-at-a-time')}
          ${pref('followUpMode', (s.modes?.followUp || s.prefs?.followUpMode) === 'all', 'Send all queued follow-ups together', 'all', 'one-at-a-time')}
          ${pref('interruptMode', s.modes?.interrupt === 'wait', 'Hold steers until the turn ends', 'wait', 'immediate')}
          ${s._slow?.supported ? pref('slowMode', s._slow.enabled, s._slow.scope === 'global' ? 'Slow mode: continue at low priority after the Claude session limit (all sessions)' : 'Slow mode: flex service tier') : ''}
          ${s._cacheWarming ? [['off', 'Cache warming off'], ['streaming', 'Cache warming while tools run'], ['idle', 'Cache warming, also while idle']].map(([m, label]) => `<button data-pref="cacheWarming" data-value="${esc(JSON.stringify(m))}" aria-pressed="${s._cacheWarming === m}"><span class="check" aria-hidden="true">${s._cacheWarming === m ? '✓' : ''}</span>${esc(label)}</button>`).join('') : ''}`)}
          ${idle ? '<div class="menu-sep"></div><button class="danger" data-act="hide">Remove from panel</button>' : ''}
          <div class="menu-sep"></div>
          ${menuGroup('App and PC', `
          ${tasksUI.button()}
          ${pushSettings.button()}
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          <button class="phone-only" data-act="compactPref" aria-pressed="${S.compactComposer}"><span class="check" aria-hidden="true">${S.compactComposer ? '✓' : ''}</span>Shrink the composer while OMP works</button>
          <button data-act="login">Log in to a provider…</button>
          <button data-act="accounts">Choose provider accounts…</button>
          ${S.store?.canAppUpdate ? '<button data-act="appUpdate">Check for updates and update</button>' : ''}
          ${S.store?.canRestart ? '<button data-act="restartCompanion">Restart companion…</button>' : ''}
          ${S.store?.canRestart ? `<button data-act="autoRestart" aria-pressed="${!!S.store?.autoRestart?.on}"><span class="check" aria-hidden="true">${S.store?.autoRestart?.on ? '✓' : ''}</span>Restart companion when all work is done</button>` : ''}
          ${S.store?.sessionHost && !S.store.sessionHost.fixed ? `<button data-act="sessionHost" aria-pressed="${!!S.store.sessionHost.on}"><span class="check" aria-hidden="true">${S.store.sessionHost.on ? '✓' : ''}</span>Keep sessions running during a restart</button>` : ''}
          <button class="danger" data-act="shutdownPc">Shut down PC…</button>
          <button class="danger" data-act="autoShutdown" aria-pressed="${!!S.store?.autoShutdown?.on}"><span class="check" aria-hidden="true">${S.store?.autoShutdown?.on ? '✓' : ''}</span>Shut down PC when all work is done</button>`)}
        </div></div>
      </div>`;
  // An engine that lacks everything in a group shows no empty group.
  setIfChanged($('#topbar'), (cc ? claudeMenu(html, s, idle) : ag ? agyMenu(html, s, idle) : cx ? codexMenu(html, s, idle) : html).replace(/<!--\w+-->/g, '').replace(/<details class="menu-group"[^>]*><summary>[^<]*<\/summary>\s*<\/details>/g, ''));
}
// A fork's parent (OMP's resume list shows "Forked from"), a link to it when it is in the history list.
const forkedFrom = n => {
  if (!n?.parent) return '';
  const label = 'Forked from ' + (n.parentTitle || base(n.parent)), p = S.native.find(x => norm(x.file) === norm(n.parent));
  return p ? `<a class="fork" href="${esc(itemHash('f:' + p.file))}" title="${esc(p.file)}">${esc(label)}</a>` : `<span class="fork" title="${esc(n.parent)}">${esc(label)}</span>`;
};
export function renderTopbarNative(n, pv, file) {
  if (claudeRow(n) || claudeRow(pv)) {
    const title = n?.title || pv?.title || 'Claude Code session', cwd = n?.cwd || pv?.cwd || '', id = n?.id || pv?.id || '', count = n?.messages ?? pv?.messages?.length;
    const resume = id ? `cd "${cwd}" && claude --resume=${id}` : '', live = cliLiveOf(id);
    const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button>
      <div class="title-block"><div class="title-line">${claudeBadge()}<h1 title="${esc(title)}">${esc(title)}</h1></div>${metaHtml(cwd, `${live ? liveBadge(live, true) + (live.name ? `<span title="The terminal session's name">In terminal: ${esc(live.name)}</span>` : '') : '<span class="pill">Claude Code history</span>'}${n?.model ? `<span>◆ ${esc(claudeModelLabel(n.model))}</span>` : ''}${count ? `<span>${esc(plural(count, '1 message', 'messages'))}</span>` : ''}${n ? `<span>last active ${esc(agoText(n.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`)}</div>
      <div class="actions">${live ? takeoverButton(live) : ''}${changesButton(pv?.messages || [], 'f:' + file)}${sideButton()}<button class="btn sm ghost" data-act="usage" data-model="${esc(n?.model || '')}" title="Claude Code's quota windows, then OMP's anthropic report" aria-label="Usage" aria-haspopup="dialog">◔ <span class="lbl">Usage</span></button>
        <button class="btn sm" data-act="newHere" aria-label="New session here">＋ <span class="lbl">New here</span></button>
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${live ? takeoverItems(live) + '<div class="menu-sep"></div>' : ''}<button data-act="resumeOnly">${live ? 'Add to panel (read-only while the terminal has it)' : 'Resume with Claude Code (add to panel)'}</button>
          <button data-act="claudeImport">Import into OMP history</button>
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          ${cwd ? `<button data-act="terminal" data-path="${esc(cwd)}">Open terminal in this folder</button>` : ''}
          ${resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (claude --resume)</button>` : ''}
          <button data-copy-text="${esc(cwd)}">Copy working directory</button>
          <button data-copy-text="${esc(file)}">Copy Claude Code transcript path</button>
        </div></div>
      </div>`;
    setIfChanged($('#topbar'), html);
    return;
  }
  if (agyRow(n) || agyRow(pv)) {
    const title = n?.title || pv?.title || 'Antigravity CLI session', cwd = n?.cwd || pv?.cwd || '', id = n?.id || n?.agySessionId || pv?.id || pv?.agySessionId || '', count = n?.messages ?? pv?.messages?.length;
    const resume = id ? `cd "${cwd}" && agy --resume=${id}` : '', live = agyLiveOf(id);
    const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button>
      <div class="title-block"><div class="title-line">${agyBadge()}<h1 title="${esc(title)}">${esc(title)}</h1></div>${metaHtml(cwd, `${live ? liveBadge(live, true) + (live.name ? `<span title="The terminal session's name">In terminal: ${esc(live.name)}</span>` : '') : '<span class="pill">Antigravity CLI history</span>'}${n?.model ? `<span>◆ ${esc(agyModelLabel(n.model))}</span>` : ''}${count ? `<span>${esc(plural(count, '1 message', 'messages'))}</span>` : ''}${n ? `<span>last active ${esc(agoText(n.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`)}</div>
      <div class="actions">${live ? takeoverButton(live) : ''}${changesButton(pv?.messages || [], 'f:' + file)}${sideButton()}<button class="btn sm ghost" data-act="usage" data-engine="agy" data-model="${esc(n?.model || '')}" title="Antigravity CLI quotas" aria-label="Usage" aria-haspopup="dialog">◔ <span class="lbl">Usage</span></button>
        <button class="btn sm" data-act="newHere" aria-label="New session here">＋ <span class="lbl">New here</span></button>
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${live ? takeoverItems(live) + '<div class="menu-sep"></div>' : ''}<button data-act="resumeOnly">${live ? 'Add to panel (read-only while the terminal has it)' : 'Resume with Antigravity CLI (add to panel)'}</button>
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          ${cwd ? `<button data-act="terminal" data-path="${esc(cwd)}">Open terminal in this folder</button>` : ''}
          ${resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (agy --resume)</button>` : ''}
          ${cwd ? `<button data-copy-text="${esc(cwd)}">Copy working directory</button>` : ''}
          ${id ? `<button data-copy-text="${esc(id)}">Copy Antigravity session ID</button>` : ''}
        </div></div>
      </div>`;
    setIfChanged($('#topbar'), html);
    return;
  }
  if (codexRow(n) || codexRow(pv)) {
    const title = n?.title || pv?.title || 'Codex CLI session', cwd = n?.cwd || pv?.cwd || '', id = codexIdOfRow(n) || pv?.codexThreadId || pv?.id || '', count = n?.messages ?? pv?.messages?.length;
    const resume = id ? `cd "${cwd}" && codex resume ${id}` : '', live = codexLiveOf(id);
    const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button>
      <div class="title-block"><div class="title-line">${codexBadge()}<h1 title="${esc(title)}">${esc(title)}</h1></div>${metaHtml(cwd, `${live ? liveBadge(live, true) : '<span class="pill">Codex CLI history</span>'}${n?.model ? `<span>◆ ${esc(codexModelLabel(n.model))}</span>` : ''}${count ? `<span>${esc(plural(count, '1 message', 'messages'))}</span>` : ''}${n ? `<span>last active ${esc(agoText(n.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`)}</div>
      <div class="actions">${live ? takeoverButton(live) : ''}${changesButton(pv?.messages || [], 'f:' + file)}${sideButton()}<button class="btn sm ghost" data-act="usage" data-engine="codex" data-model="${esc(n?.model || '')}" title="Codex CLI's 5-hour and weekly limits" aria-label="Usage" aria-haspopup="dialog">◔ <span class="lbl">Usage</span></button>
        <button class="btn sm" data-act="newHere" aria-label="New session here">＋ <span class="lbl">New here</span></button>
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${live ? takeoverItems(live) + '<div class="menu-sep"></div>' : ''}<button data-act="resumeOnly">${live ? 'Add to panel (read-only while the terminal has it)' : 'Resume with Codex CLI (add to panel)'}</button>
          <button data-act="codexImport">Import into OMP history</button>
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          ${cwd ? `<button data-act="terminal" data-path="${esc(cwd)}">Open terminal in this folder</button>` : ''}
          ${resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (codex resume)</button>` : ''}
          ${cwd ? `<button data-copy-text="${esc(cwd)}">Copy working directory</button>` : ''}
          ${id ? `<button data-copy-text="${esc(id)}">Copy Codex thread ID</button>` : ''}
          <button data-copy-text="${esc(file)}">Copy Codex rollout path</button>
        </div></div>
      </div>`;
    setIfChanged($('#topbar'), html);
    return;
  }
  const title = n?.title || pv?.title || 'OMP session';
  const cwd = n?.cwd || pv?.cwd || '', live = ompLiveOf(file);
  const html = `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button>
      <div class="title-block"><div class="title-line">${ompBadge()}<h1 title="${esc(title)}">${esc(title)}</h1></div>${metaHtml(cwd, `${live ? liveBadge(live, true) : '<span class="pill">OMP history</span>'}${forkedFrom(n)}${n?.model ? `<span>◆ ${esc(modelLabel(n.model, n.thinking))}</span>` : ''}${contextMeta(pv?.contextTokens, modelInfo(n?.model || pv?.model)?.contextWindow)}${n ? `<span>last active ${esc(agoText(n.updatedAt))}</span>` : ''}${offlinePill()}${autoShutdownPill()}`)}</div>
      <div class="actions">${live ? takeoverButton(live) : ''}${changesButton(pv?.messages || [], 'f:' + file)}${sideButton()}
        <button class="btn sm" data-act="newHere" aria-label="New session here">＋ <span class="lbl">New here</span></button>
        <div class="menu"><button class="btn sm ghost" data-act="menu" aria-label="More" aria-expanded="false">⋯</button><div class="menu-pop">
          ${live ? takeoverItems(live) + '<div class="menu-sep"></div>' : ''}<button data-act="resumeOnly">${live ? 'Add to panel (read-only while the terminal has it)' : 'Add to panel without a message'}</button>
          <button data-act="expandAll">${S.expandAll ? 'Collapse' : 'Expand'} tool activity by default</button>
          ${cwd ? `<button data-act="terminal" data-path="${esc(cwd)}">Open terminal in this folder</button>` : ''}
          <button data-copy-text="${esc(cwd)}">Copy working directory</button>
          <button data-copy-text="${esc(file)}">Copy OMP session file path</button>
          <button data-copy-text="omp --resume &quot;${esc(file)}&quot;">Copy terminal resume command</button>
        </div></div>
      </div>`;
  setIfChanged($('#topbar'), html);
}

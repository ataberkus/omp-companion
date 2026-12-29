// Settings › Claude Code.
import { api } from '../core/api.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { CLAUDE_EFFORTS, CLAUDE_MODEL_RE, CLAUDE_MODES, claudeEffortOf } from './labels.js';
import { loadClaude } from './status.js';
import { current } from '../sessions/model.js';
import { matchesQuery, renderSettings, rowShown, settingsQuery } from '../settings/page.js';
import { toast } from '../ui/toast.js';

export function claudeSection() {
  const q = settingsQuery(), c = S.claude, p = c?.prefs || {};
  if (!c) { loadClaude(); return !q.length || matchesQuery('claude code second engine cli', q) ? '<section class="set-group" id="sg-claude"><h2>Claude Code <small>second engine</small></h2><div class="working"><span class="spinner"></span> Looking for the Claude Code CLI…</div></section>' : ''; }
  // Each row filters itself by the search (its name, description and keys) and by Changed only (opts.changed);
  // opts.text replaces the description in the match when it carries text that is not the setting's (session titles).
  const row = (id, name, desc, ctl, keys = '', opts = {}) => rowShown(`claude ${name} ${opts.text ?? desc} ${keys}`, opts.changed) ? `<div class="set-row"><div class="set-info"><div class="set-name" id="cl-${id}-name">${name}</div><div class="set-desc">${desc}</div></div><div class="set-ctl">${ctl}</div></div>` : '';
  const login = c.login ? (c.login.loggedIn ? 'Logged in' + (c.login.method ? ' · ' + esc(c.login.method) : '') + (c.login.plan ? ' · ' + esc(c.login.plan) : '') : 'Not logged in. Run <code>claude</code> once in a terminal to log in.') : 'Unknown';
  const mcpList = S.claudeMcp?.servers || null, last = c.mcp;
  const mcp = mcpList ? (mcpList.length ? '<ul class="claude-mcp">' + mcpList.map(m => `<li><span class="dot ${m.ok ? 'done' : 'error'}" aria-hidden="true"></span><b>${esc(m.name)}</b> <span class="muted" title="${esc(m.target)}">${esc(m.status)}</span></li>`).join('') + '</ul>' : 'No MCP servers are configured for Claude Code.')
    : last?.servers?.length ? `Loaded by <i>${esc(last.title || 'the last Claude Code session')}</i>: ${last.servers.map(m => `<span class="tag">${esc(m.name)}${m.status && m.status !== 'connected' ? ' · ' + esc(m.status) : ''}</span>`).join(' ')}`
    : 'Which MCP servers a Claude Code session loads (claude mcp list). They are shared with Claude Code in a terminal.';
  const mcpNames = 'Which MCP servers a Claude Code session loads. ' + (mcpList || last?.servers || []).map(m => m.name + ' ' + (m.status || '')).join(' ');
  const rows = [
    row('cli', 'Claude Code CLI', c.found ? `<code class="ellipsis" title="${esc(c.path || '')}">${esc(c.path || '')}</code>${c.version ? ' · ' + esc(c.version) : ''}` : 'Claude Code CLI not found. Install it, then press Re-check.', '<button class="btn sm" data-act="claudeRecheck">Re-check</button>', 'cli version path re-check recheck install binary'),
    row('login', 'Login', login, '', 'login logged account plan subscription method'),
    row('engine', 'Default engine', 'The engine New session starts with until you pick another there (it remembers your last pick).', `<select data-claudepref="defaultEngine" aria-labelledby="cl-engine-name"><option value="omp" ${p.defaultEngine === 'omp' || !p.defaultEngine ? 'selected' : ''}>OMP</option><option value="claude" ${p.defaultEngine === 'claude' ? 'selected' : ''}>Claude Code</option><option value="agy" ${p.defaultEngine === 'agy' ? 'selected' : ''}>Antigravity CLI</option><option value="codex" ${p.defaultEngine === 'codex' ? 'selected' : ''}>Codex CLI</option></select>`, 'engine default omp claude agy antigravity new session', { changed: p.defaultEngine === 'claude' || p.defaultEngine === 'agy' }),
    row('model', 'Default model', 'opus, sonnet, haiku or a full model id, for new Claude Code sessions.', `<input data-claudepref="model" aria-labelledby="cl-model-name" list="claudeModels" value="${esc(p.model || 'sonnet')}" spellcheck="false" autocomplete="off" maxlength="80"><datalist id="claudeModels"><option value="opus"><option value="sonnet"><option value="haiku"></datalist>`, 'model opus sonnet haiku', { changed: p.model && p.model !== 'sonnet' }),
    row('effort', 'Default effort', 'Claude Code’s --effort for sessions that have not picked one in their model menu. Claude Code’s own default leaves it out. A change applies from each session’s next turn.', `<select data-claudepref="effort" aria-labelledby="cl-effort-name"><option value="" ${claudeEffortOf(p.effort) ? '' : 'selected'}>Claude Code’s default</option>${CLAUDE_EFFORTS.map(e => `<option value="${e}" ${claudeEffortOf(p.effort) === e ? 'selected' : ''}>${e}</option>`).join('')}</select>`, 'effort reasoning thinking ' + CLAUDE_EFFORTS.join(' '), { changed: !!p.effort }),
    row('mode', 'Default permission mode', 'What Claude Code may do without asking. Launch options’ tool approvals win for a session that sets them; Shift+Tab in a session’s composer cycles it.', `<select data-claudepref="permissionMode" aria-labelledby="cl-mode-name"><option value="" ${!p.permissionMode ? 'selected' : ''}>Follow tool approvals (ask before edits)</option>${CLAUDE_MODES.map(([m, l]) => `<option value="${m}" ${p.permissionMode === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'permission mode approvals ' + CLAUDE_MODES.flat().join(' '), { changed: !!p.permissionMode }),
    row('codemode', 'Code mode (experimental)', 'Claude Code’s experimental code mode: Claude works through scripts that call its tools, so sessions begun in code mode (the desktop app’s, say) resume here as they were. Headless, Claude Code allows it only for SDK-style runs, so these sessions are left out of its resume lists while it is on. A change applies from each session’s next turn.', `<label class="check"><input type="checkbox" data-claudepref="codeMode" aria-labelledby="cl-codemode-name" ${p.codeMode !== false ? 'checked' : ''}> On</label>`, 'code mode code-mode codemode experimental scripts headless sdk', { changed: p.codeMode === false }),
    row('listing', 'Sessions show up in', p.codeMode !== false ? 'With code mode off: how Claude Code records the sessions started here, so you can resume them elsewhere. While code mode is on they are recorded as headless runs.' : 'How Claude Code records the sessions started here, so you can resume them elsewhere. A change applies from each session’s next turn.', `<select data-claudepref="listing" aria-labelledby="cl-listing-name" ${p.codeMode !== false ? 'disabled' : ''}><option value="claude-desktop" ${(p.listing || 'claude-desktop') === 'claude-desktop' ? 'selected' : ''}>Claude desktop app</option><option value="cli" ${p.listing === 'cli' ? 'selected' : ''}>Terminal: claude --resume and /resume</option><option value="sdk-cli" ${p.listing === 'sdk-cli' ? 'selected' : ''}>Hidden (headless runs)</option></select>`, 'sessions listing resume desktop app terminal hidden headless', { changed: !!p.listing && p.listing !== 'claude-desktop' }),
    row('mcp', 'MCP servers', mcp, `<button class="btn sm" data-act="claudeMcp" ${S.claudeMcp?.loading || !c.found ? 'disabled' : ''}>${S.claudeMcp?.loading ? 'Checking…' : 'Check servers'}</button>`, 'mcp servers claude mcp list check status', { text: mcpNames }),
  ].join(''), settings = claudeSettingsHtml(row);
  if (!rows && !settings) return '';
  return `<section class="set-group" id="sg-claude"><h2>Claude Code <small>second engine · Claude Code’s own CLI</small></h2>${rows}${settings}</section>`;
}
// Claude Code's own settings.json (shared with its terminal and desktop app): a form for well-known keys and a raw editor.
S.claudeSettings = null; export let claudeSettingsLoad = null;
export function loadClaudeSettings(force) {
  if (claudeSettingsLoad && !force) return claudeSettingsLoad;
  claudeSettingsLoad = api('/claude/settings').then(d => { S.claudeSettings = d; }, e => { S.claudeSettings = { error: e.message }; })
    .then(() => { claudeSettingsLoad = null; if (current().kind === 'settings') renderSettings(); });
  return claudeSettingsLoad;
}
export async function saveClaudeSetting(body, done) {
  try { S.claudeSettings = await api('/claude/settings', { base: S.claudeSettings?.base || '', ...body }); S.claudeRaw = undefined; toast(done || 'Saved Claude Code settings.json'); }
  catch (e) { toast(e.message, 'err'); if (/changed settings\.json/.test(e.message)) await loadClaudeSettings(true); }
  renderSettings();
}
export function claudeSettingValue(el) {
  const k = el.dataset.claudeset;
  if (el.type === 'checkbox') return el.checked;
  if (el.tagName === 'TEXTAREA') return el.value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (k === 'cleanupPeriodDays') return el.value.trim() === '' ? null : Number(el.value);
  return el.value.trim();
}
function claudeSettingsHtml(row) {
  const cs = S.claudeSettings, q = settingsQuery();
  if (!cs) { loadClaudeSettings(); return !q.length || matchesQuery('claude code settings.json', q) ? '<div class="working"><span class="spinner"></span> Reading Claude Code’s settings.json…</div>' : ''; }
  if (cs.error) return `<div class="ul-err">${esc(cs.error)}</div>`;
  const v = cs.settings || {}, pm = v.permissions || {}, dis = cs.invalid ? 'disabled' : '';
  const list = k => esc((Array.isArray(pm[k]) ? pm[k] : []).join('\n'));
  const ta = (k, ph) => `<textarea data-claudeset="permissions.${k}" aria-labelledby="cl-p${k}-name" rows="3" spellcheck="false" placeholder="${ph}" ${dis}>${list(k)}</textarea>`;
  const tog = (id, key, on) => `<label class="check"><input type="checkbox" data-claudeset="${key}" aria-labelledby="cl-${id}-name" ${on ? 'checked' : ''} ${dis}> On</label>`;
  const sel = (id, key, opts) => `<select data-claudeset="${key}" aria-labelledby="cl-${id}-name" ${dis}><option value="" ${opts.some(([o]) => o === v[key]) ? '' : 'selected'}>Claude Code’s default</option>${opts.map(([o, l]) => `<option value="${o}" ${v[key] === o ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  // A row counts as changed while one of its keys is set; Reset (shown only then) removes them, so Claude Code's own default applies again.
  const has = (...keys) => keys.some(k => k.split('.').reduce((o, p) => o?.[p], v) !== undefined);
  const reset = (name, ...keys) => has(...keys) ? `<button class="btn sm ghost" data-act="claudeSetReset" data-keys="${keys.join(' ')}" aria-label="Reset ${esc(name)}" ${dis}>Reset</button>` : '';
  const pro = /^pro$/i.test(S.claude?.login?.plan || '');
  const wfEnvOff = Object.entries(v.env && typeof v.env === 'object' ? v.env : {}).some(([k, x]) => k.toUpperCase() === 'CLAUDE_CODE_DISABLE_WORKFLOWS' && /^(1|true|yes|on)$/i.test(String(x).trim()));
  const raw = S.claudeRaw ?? cs.text;
  // A settings.json row: matched also by its JSON keys, changed while one of them is set.
  const srow = (id, name, desc, ctl, keys, ...json) => row(id, name, desc, ctl, `settings.json ${json.join(' ')} ${keys}`, { changed: has(...json) });
  const sub = (title, rows) => rows.join('') ? `<h3 class="set-sub">${title}</h3>${rows.join('')}` : '';
  // The raw editor stays while it holds unsaved text or the file is invalid (it is where that gets fixed).
  const rawShown = S.claudeRaw !== undefined || cs.invalid || !S.set.changed && matchesQuery('claude code settings.json raw edit json file env hooks plugins backup', q);
  const invalid = cs.invalid ? `<div class="ul-err">${esc(cs.invalid)} Fix it below in Edit settings.json.</div>` : '';
  const rows = [
    [
      srow('smodel', 'Model', 'Claude Code’s default model (model). Panel sessions pass their own --model, so this is for terminal and desktop sessions.', `<input data-claudeset="model" aria-labelledby="cl-smodel-name" list="claudeModels" value="${esc(v.model || '')}" placeholder="Claude Code’s default" spellcheck="false" autocomplete="off" maxlength="80" ${dis}>`, 'opus sonnet haiku', 'model'),
      srow('smode', 'Default permission mode', 'permissions.defaultMode: the mode Claude Code starts in (Shift+Tab cycles it). Settings › Claude Code › Default permission mode above wins for panel sessions that set one.', `<select data-claudeset="permissions.defaultMode" aria-labelledby="cl-smode-name" ${dis}><option value="" ${!pm.defaultMode ? 'selected' : ''}>Not set (ask before edits)</option>${CLAUDE_MODES.map(([m, l]) => `<option value="${m}" ${pm.defaultMode === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'permission mode ' + CLAUDE_MODES.flat().join(' '), 'permissions.defaultMode'),
      srow('sthink', 'Extended thinking', 'alwaysThinkingEnabled: think before answering by default.', `<label class="check"><input type="checkbox" data-claudeset="alwaysThinkingEnabled" aria-labelledby="cl-sthink-name" ${v.alwaysThinkingEnabled ? 'checked' : ''} ${dis}> On</label>`, 'thinking extended think', 'alwaysThinkingEnabled'),
      srow('scompact', 'Auto-compact', 'autoCompactEnabled: compact the conversation when the context fills up.', `<label class="check"><input type="checkbox" data-claudeset="autoCompactEnabled" aria-labelledby="cl-scompact-name" ${v.autoCompactEnabled !== false ? 'checked' : ''} ${dis}> On</label>`, 'compact context auto-compact', 'autoCompactEnabled'),
      srow('sstyle', 'Output style', 'outputStyle: for example Default, Explanatory or Learning, or one of your own.', `<input data-claudeset="outputStyle" aria-labelledby="cl-sstyle-name" list="claudeStyles" value="${esc(v.outputStyle || '')}" placeholder="Default" spellcheck="false" maxlength="60" ${dis}><datalist id="claudeStyles"><option value="Default"><option value="Explanatory"><option value="Learning"></datalist>`, 'output style explanatory learning', 'outputStyle'),
      srow('sclean', 'Keep transcripts', 'cleanupPeriodDays: Claude Code deletes sessions older than this many days (default 30).', `<input type="number" min="1" max="36500" step="1" data-claudeset="cleanupPeriodDays" aria-labelledby="cl-sclean-name" value="${esc(v.cleanupPeriodDays ?? '')}" placeholder="30" ${dis}>`, 'transcripts cleanup days delete history sessions', 'cleanupPeriodDays'),
      srow('pallow', 'Allowed tools', 'permissions.allow: rules Claude Code runs without asking, one per line, e.g. Bash(npm test:*) or Edit.', ta('allow', 'Bash(npm test:*)'), 'permissions allow tools rules', 'permissions.allow'),
      srow('pask', 'Always ask', 'permissions.ask: rules that always ask first, one per line.', ta('ask', 'Bash(git push:*)'), 'permissions ask tools rules', 'permissions.ask'),
      srow('pdeny', 'Denied tools', 'permissions.deny: rules Claude Code may never run, one per line, e.g. Read(./.env).', ta('deny', 'Read(./.env)'), 'permissions deny tools rules', 'permissions.deny'),
      srow('padditionalDirectories', 'Extra folders', 'permissions.additionalDirectories: folders outside the project Claude Code may work in, one per line.', ta('additionalDirectories', 'D:/shared'), 'permissions folders directories', 'permissions.additionalDirectories'),
    ].join(''),
    sub('Workflows &amp; agents', [
      srow('sworkflows', 'Dynamic workflows', `enableWorkflows: lets Claude run a task as a dynamic workflow that splits it over many subagents working in parallel, which uses tokens quickly (/workflows shows and stops them). Default: on, off on Pro plans. A session reads it when it starts.${wfEnvOff ? ' The env block sets CLAUDE_CODE_DISABLE_WORKFLOWS, which keeps them off.' : ''}`, tog('sworkflows', 'enableWorkflows', v.disableWorkflows === true ? false : v.enableWorkflows ?? !pro) + reset('Dynamic workflows', 'enableWorkflows', 'disableWorkflows'), 'agents subagents parallel', 'enableWorkflows', 'disableWorkflows'),
      srow('swfsize', 'Dynamic workflow size', `workflowSizeGuideline: how many agents a dynamic workflow should aim for. A guideline, not a limit. Default: medium${pro ? ' (small on your Pro plan)' : ', small on Pro plans'}.`, sel('swfsize', 'workflowSizeGuideline', [['small', 'Small: fewer than 5 agents'], ['medium', 'Medium: fewer than 10'], ['large', 'Large: fewer than 50'], ['unrestricted', 'No guideline']]) + reset('Dynamic workflow size', 'workflowSizeGuideline'), 'workflows agents subagents guideline', 'workflowSizeGuideline'),
      srow('sultracode', 'Ultracode keyword', 'workflowKeywordTriggerEnabled: the word “ultracode” in a prompt runs that turn as a dynamic workflow (default on).', tog('sultracode', 'workflowKeywordTriggerEnabled', v.workflowKeywordTriggerEnabled !== false) + reset('Ultracode keyword', 'workflowKeywordTriggerEnabled'), 'ultracode keyword trigger prompt', 'workflowKeywordTriggerEnabled'),
    ]),
    sub('Interface', [
      srow('slang', 'Language', 'language: the language Claude answers and takes voice dictation in, e.g. japanese or spanish.', `<input data-claudeset="language" aria-labelledby="cl-slang-name" value="${esc(typeof v.language === 'string' ? v.language : '')}" placeholder="Claude Code’s default" spellcheck="false" autocomplete="off" maxlength="40" ${dis}>` + reset('Language', 'language'), 'language voice dictation', 'language'),
      srow('stips', 'Show tips', 'spinnerTipsEnabled: show tips while Claude is working (default on).', tog('stips', 'spinnerTipsEnabled', v.spinnerTipsEnabled !== false) + reset('Show tips', 'spinnerTipsEnabled'), 'spinner tips', 'spinnerTipsEnabled'),
      srow('smotion', 'Reduce motion', 'prefersReducedMotion: turn off the spinner shimmer, flashes and other animations (default off).', tog('smotion', 'prefersReducedMotion', v.prefersReducedMotion === true) + reset('Reduce motion', 'prefersReducedMotion'), 'reduce motion animations spinner', 'prefersReducedMotion'),
      srow('sstatus', 'Status line command', 'statusLine.command: a shell command whose output Claude Code shows under the prompt in a terminal. Clearing it removes the whole statusLine.', `<input data-claudeset="statusLine.command" aria-labelledby="cl-sstatus-name" value="${esc(typeof v.statusLine?.command === 'string' ? v.statusLine.command : '')}" placeholder="None" spellcheck="false" autocomplete="off" maxlength="2000" ${dis}>` + reset('Status line command', 'statusLine.command'), 'status line statusline command', 'statusLine.command'),
    ]),
    sub('Git &amp; files', [
      srow('sgitinstr', 'Git instructions', 'includeGitInstructions: give Claude its built-in commit and pull request instructions (default on).', tog('sgitinstr', 'includeGitInstructions', v.includeGitInstructions !== false) + reset('Git instructions', 'includeGitInstructions'), 'git instructions commit pull request', 'includeGitInstructions'),
      srow('sgitignore', 'Respect .gitignore', 'respectGitignore: the @ file picker leaves out files .gitignore ignores (default on).', tog('sgitignore', 'respectGitignore', v.respectGitignore !== false) + reset('Respect .gitignore', 'respectGitignore'), '.gitignore git ignore files picker', 'respectGitignore'),
    ]),
    sub('MCP, login &amp; updates', [
      srow('smcpall', 'Approve project MCP servers', 'enableAllProjectMcpServers: start every MCP server a project’s .mcp.json lists without asking (default off).', tog('smcpall', 'enableAllProjectMcpServers', v.enableAllProjectMcpServers === true) + reset('Approve project MCP servers', 'enableAllProjectMcpServers'), 'mcp servers project .mcp.json approve', 'enableAllProjectMcpServers'),
      srow('sloginmethod', 'Login method', 'forceLoginMethod: the only way Claude Code offers to log in. Claude Code’s default offers all of them.', sel('sloginmethod', 'forceLoginMethod', [['claudeai', 'Claude subscription'], ['console', 'Console (API billing)'], ['gateway', 'Cloud gateway']]) + reset('Login method', 'forceLoginMethod'), 'login method subscription console gateway', 'forceLoginMethod'),
      srow('supdates', 'Update channel', 'autoUpdatesChannel: which releases Claude Code updates itself to (default latest).', sel('supdates', 'autoUpdatesChannel', [['latest', 'Latest'], ['stable', 'Stable'], ['rc', 'Release candidates']]) + reset('Update channel', 'autoUpdatesChannel'), 'updates channel release latest stable', 'autoUpdatesChannel'),
    ]),
  ].join('') + (rawShown ? `
      <details class="claude-raw" ${S.claudeRaw !== undefined || cs.invalid ? 'open' : ''}><summary>Edit settings.json</summary>
        <p class="set-desc">The whole file, including keys the form above does not show (env, hooks, plugins…). It must stay a JSON object; the previous version is kept as settings.json.omp-backup.</p>
        <textarea id="claudeRaw" rows="14" spellcheck="false" aria-label="Claude Code settings.json">${esc(raw)}</textarea>
        <div class="claude-raw-bar"><button class="btn sm" data-act="claudeRawSave">Save settings.json</button>${S.claudeRaw !== undefined ? '<button class="btn sm ghost" data-act="claudeRawReset">Discard changes</button>' : ''}<button class="btn sm ghost" data-act="claudeSettingsReload">Reload</button></div>
      </details>` : '');
  // Nothing matched: no heading, only the invalid-file error, which shows whatever the search.
  if (!rows) return invalid;
  return `<h3 class="set-sub" id="sg-claude-settings">Claude Code settings <small><code class="ellipsis" title="${esc(cs.file)}">${esc(cs.file)}</code></small></h3>
      <p class="set-desc">These apply to Claude Code everywhere: these sessions, a terminal and the desktop app. A session reads them when it starts.</p>
      ${invalid}${rows}`;
}
export async function saveClaudePref(key, value) {
  if (key === 'model' && !CLAUDE_MODEL_RE.test(value)) { toast('Use opus, sonnet, haiku or a full model id.', 'err'); renderSettings(); return; }
  try { const p = await api('/claude/prefs', { [key]: value }); S.claude = { ...S.claude, prefs: p }; toast('Saved Claude Code settings'); }
  catch (e) { toast(e.message, 'err'); }
  renderSettings();
}
export async function checkClaudeMcp() {
  S.claudeMcp = { ...S.claudeMcp, loading: true }; renderSettings();
  try { S.claudeMcp = await api('/claude/mcp', undefined, { timeout: 100000 }); } catch (e) { S.claudeMcp = null; toast(e.message, 'err'); }
  if (current().kind === 'settings') renderSettings();
}

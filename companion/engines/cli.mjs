// CLI sessions share the panel queue, approvals and controls. Each adapter
// supplies its own model, effort, permission and transcript semantics.
import { error } from '../core/util.mjs';
import { launchOptions } from '../sessions/launch.mjs';
import { terminalGuard } from './guard.mjs';

// Session commands a Claude Code, Antigravity CLI or Codex CLI session refuses (OMP-only features), and OMP slash commands it does not send as text.
const OMP_ONLY_COMMANDS=['advisor','plan_mode','plan_review','plan_approve','pref','bash','abort_bash','stats','export','branch_messages','branch','edit_last','regenerate','handoff','login_providers','login','login_cancel','tree','navigate_tree','set_label','copy_text','switch_session','cycle_model','cycle_thinking','btw','btw_cancel','btw_history'];
const OMP_ONLY_SLASH=['goal','plan-review','advisor','handoff','fork','tree','session','btw','login','logout','export','share','skill','branch','resume','new','loop','slow','fast','thinking','live'];
// The rest of OMP's built-ins. Some names are other engines' commands (or a skill of the user's) too: refused only where
// the session's engine has no command of that name, so none of them reaches its model as text.
const OMP_SLASH=new Set(('security settings setup providers plan vibe precise guided-goal queue model models switch ultrafast skillful extended-context computer ratchet prewalk modelpreset sampling effort collab join leave browser copy open '
 +'secrets schedule todo jobs stats perf changelog hotkeys tools context extensions status agents git local hub subagents rewind mcp commit ssh fresh delete shake pin unpin tan omfg cleanse retry debug memory rename move cd wt worktree add-dir remove-dir dirs '
 +'exit quit q reload reload-plugins restart skills marketplace plugins force forget-approvals record pause trace dump').split(' '));

function blockedSlash(ctx, s, name, spec) {
  if (OMP_ONLY_SLASH.includes(name)) return true;
  if (!OMP_SLASH.has(name)) return false;
  const announced = ctx.commands.get(s.id);
  if (!announced && spec.dynamicCommands) return false;
  const own = spec.dynamicCommands ? [] : spec.commands;
  return ![...(announced || []), ...own].some(c => c.name === name || c.aliases?.includes(name));
}

function slashMessage(slash, spec) {
  if (slash === 'live') return '/live runs its voice call through an OMP session. Use ⋯ › Continue in OMP to start one on this conversation.';
  if (['login', 'logout'].includes(slash)) return `/${slash} logs in to OMP's providers, which this ${spec.name} session does not use, so it was not sent to the model. ${spec.signIn} To use /${slash} here, switch the session's engine to OMP.`;
  return `/${slash} is an OMP command; this is ${spec.article || 'a'} ${spec.name} session.`;
}

export function cliEngine(spec) {
  const { id, name, sessionKey, provider, modes } = spec;
  const modelKey = id + 'Model', permission = id + 'Permission', currentMode = '_' + id + 'Mode';
  const defaults = ctx => ctx[id + 'Defaults']?.() || {};
  function configure(ctx, s, { model, effort }, switching = false) {
    const d = defaults(ctx);
    s.engine = id;
    s[modelKey] = s.model = model;
    s.provider = provider;
    delete s.modelSelector;
    effort ||= spec.defaultEffort ? d.effort : '';
    if (effort && (!switching || !s.thinkingChoice)) s.thinkingChoice = s.thinking = effort;
    if (d.permissionMode && (switching || (!s.launch?.approvalMode && !(spec.planYolo && s.launch?.planYolo)))) s[permission] = d.permissionMode;
    if (!switching) delete s.advisorChoice;
  }
  return {
    id, name, sessionKey, host: spec.host, usage: spec.usage, configure,
    capabilities: { deferPrompt: true, idleTodos: true, permissionModes: modes, historyUsage: true, ...spec.capabilities },
    choice(ctx, body) {
      const model = spec.model(body, defaults(ctx));
      const effort = spec.effort ? spec.effort(body) : ctx.modelChoice({ thinking: body.thinking }).thinking;
      return { selector: '', thinking: spec.effort ? '' : effort, effort, model };
    },
    async activate(ctx, s) {
      configure(ctx, s, { model: defaults(ctx).model || spec.defaultModel }, true);
      if (s.launch) s.launch = await launchOptions(s.launch, { engine: id });
    },
    historyModel(ctx, raw) {
      const model = String(raw || '').replace(spec.providerPrefix, '');
      return spec.modelPattern.test(model) ? model : defaults(ctx).model || spec.defaultModel;
    },
    sync(ctx, s) { return s[sessionKey] && ctx[spec.sync]?.(s); },
    commands(ctx) {
      const list = ctx.slashList(spec.commands.map(c => ({ ...c, source: id })));
      return spec.keepBtw ? list : list.filter(c => c.name !== 'btw');
    },
    announced(list) { return spec.dynamicCommands ? list.filter(c => c.name !== 'btw') : list; },
    todos(s, phases) {
      s[id + 'TodoReminder'] = spec.reminder(phases);
      if (spec.timestampTodos) s[id + 'TodosAt'] = Date.now();
    },
    async command(ctx, s, body) {
      const { type } = body;
      if (OMP_ONLY_COMMANDS.includes(type)) throw error(`${name} sessions do not have this; it is an OMP feature.`, 409);
      terminalGuard(ctx, s, body, this);
      const said = typeof body.message === 'string' ? body.message.trim() : '';
      const slash = ['prompt', 'steer', 'follow_up', 'interrupt'].includes(type) ? said.match(/^\/([^\s:]+)/)?.[1] : undefined;
      if (type === 'live_audio' || (slash && blockedSlash(ctx, s, slash, spec))) throw error(slashMessage(slash || 'live', spec), 409);
      const runner = ctx.runners.get(s.id);
      if (type === 'permission_mode') {
        const current = s[currentMode] || s[permission] || spec.mode(s.launch, false) || spec.initialMode;
        const mode = body.cycle === true ? modes[(modes.indexOf(current) + 1) % modes.length] : body.mode;
        if (!modes.includes(mode)) throw error('Permission mode must be default, acceptEdits, plan or bypassPermissions.');
        let deferred = false;
        if (runner?.alive && !runner.stopping) {
          try { deferred = !!(await runner.setPermissionMode(mode))?.deferred; }
          catch (e) { throw error(e.message, 409); }
        }
        s[permission] = s[currentMode] = mode;
        const label = spec.modeLabel ? 'Mode: ' + spec.modeLabel(mode) : 'Permission mode: ' + mode;
        ctx.notice(s, 'info', label + (deferred ? ' (from the next turn)' : ''));
      } else if (type === 'set_model') {
        await spec.setModel(ctx, s, body);
      } else if (type === 'compact') {
        if (['running', 'queued'].includes(s.status) || s._task || s._bash) throw error(`Wait for ${name} to finish first.`);
        const instructions = spec.compactInstructions && typeof body.instructions === 'string' ? body.instructions.trim().slice(0, 5000) : '';
        return ctx.command(s, { type: 'prompt', message: '/compact' + (instructions ? ' ' + instructions : '') });
      } else if (type === 'new_session' || (slash === 'clear' && said === '/clear')) {
        // An idle question in a runner that can withdraw it need not delay /clear.
        const asking = spec.withdrawQuestion && s.status === 'running' && s.uiRequests?.length && runner?.alive && !(await runner.state().catch(() => ({ isStreaming: true }))).isStreaming;
        if ((['running', 'queued'].includes(s.status) && !asking) || s._task || s._bash) throw error(`Wait for ${name} to finish first.`);
        await spec.reset(ctx, s, runner);
        s.messages = []; s.todos = []; s.status = 'paused';
        delete s.promptTrimmed; delete s.contextTokens; delete s.contextPercent; delete s[sessionKey];
        ctx.append(s, 'system', `Started a fresh ${name} session. The previous conversation stays in ${name}’s history.`);
      } else return;
      await ctx.persist(s);
      return s;
    },
  };
}

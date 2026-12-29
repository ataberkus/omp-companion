// The options a session starts with.
import { closeModal, modal } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { $, esc } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { isCodex } from '../engines/labels.js';
import { homeEngine } from '../engines/status.js';
import { engineView, features } from '../engines/views.js';
import { renderHome } from '../home/start-composer.js';
import { sessionApi } from './actions.js';
import { current } from './model.js';
import { toast } from '../ui/toast.js';

export const launchCount = o => Object.keys(o || {}).length;
const LAUNCH_FLAGS = [['prewalk', 'Prewalk: switch to a cheaper model once the plan has a todo list'], ['planYolo', 'Plan YOLO: plan read-only, auto-approve, then implement (first launch only)'], ['noLsp', 'Disable LSP tools, formatting and diagnostics'], ['noPty', 'Disable interactive (PTY) bash'], ['noSkills', 'Disable skills'], ['noRules', 'Disable rules'], ['noExtensions', 'Disable extension discovery'], ['noTools', 'Disable all built-in tools'], ['noTitle', 'Do not auto-generate a title']];
// ctx: 'home' edits the next session's options; otherwise the open session's (OMP restarts to apply them).
export function openLaunch(ctx) {
  const s = ctx === 'home' ? null : S.store?.sessions.find(x => x.id === current().id);
  const o = (ctx === 'home' ? S.home.launch : s?.launch) || {};
  // A Claude Code or Antigravity CLI session (or New session with one picked) has only the options its CLI takes.
  const adapter = engineView(ctx === 'home' ? homeEngine() : s);
  const cli = !!features(adapter.id).permissionModes, engLabel = adapter.name, cx = isCodex(adapter.id);
  const models = (S.models?.models || []).map(m => `<option value="${esc(m.selector)}">${esc(m.name)}</option>`).join('');
  const model = (k, label) => `<label>${esc(label)}<input name="${k}" list="launchModels" value="${esc(o[k] || '')}" placeholder="provider/model" spellcheck="false" autocomplete="off"></label>`;
  modal('Launch options', `<form data-launch="${ctx === 'home' ? 'home' : 'session'}" class="launch-form">
      <p class="muted">${ctx === 'home' ? 'Command-line options for the next session you start here.' : `Command-line options for this session. ${engLabel} restarts (while idle) to apply them.`}</p>
      <datalist id="launchModels">${models}</datalist>
      <label>Tool approvals<select name="approvalMode"><option value="">${cli ? `Settings › ${engLabel} permission mode` : 'OMP setting (tools.approvalMode)'}</option>${['always-ask', 'write', 'yolo'].map(v => `<option value="${v}" ${o.approvalMode === v ? 'selected' : ''}>${cx ? { 'always-ask': 'always-ask (Ask: untrusted commands need approval)', write: 'write (Auto: works in the workspace sandbox)', yolo: 'yolo (Full access, no sandbox)' }[v] : cli ? { 'always-ask': 'always-ask (ask before edits)', write: 'write (accept edits)', yolo: 'yolo (bypass permissions)' }[v] : v}</option>`).join('')}</select></label>
      <label>Max run time<input name="maxTime" value="${esc(o.maxTime || '')}" placeholder="e.g. 600, 10m or 1h" spellcheck="false"></label>
      ${cx ? '' : `<label>Only these tools<input name="tools" value="${esc((o.tools || []).join(','))}" placeholder="${cli ? 'Allowed without asking, e.g. Read,Edit,Bash(git log:*)' : 'Comma-separated, e.g. read,grep,edit'}" spellcheck="false"></label>`}
      ${cli ? '' : `<label>Skill filter<input name="skills" value="${esc((o.skills || []).join(','))}" placeholder="Glob patterns, e.g. git-*,docker" spellcheck="false"></label>`}
      <label class="span2">Extra workspace folders<textarea name="addDirs" rows="2" placeholder="${cx ? 'One absolute path per line; Codex may write there too' : 'One absolute path per line'}" spellcheck="false">${esc((o.addDirs || []).join('\n'))}</textarea></label>
      ${cli ? '' : `${model('smol', 'Smol model (fast tasks)')}${model('slow', 'Slow model (deep reasoning)')}${model('plan', 'Plan model')}${model('prewalkInto', 'Prewalk target model')}${model('planYoloInto', 'Plan YOLO execution model')}`}
      ${cx ? '' : `<fieldset class="span2"><legend>Switches</legend>${(cli ? [['planYolo', 'Plan first: start in plan mode, then approve the plan to implement (first launch only)']] : LAUNCH_FLAGS).map(([k, label]) => `<label class="check"><input type="checkbox" name="${k}" ${o[k] ? 'checked' : ''}> ${esc(label)}</label>`).join('')}</fieldset>`}
      <label class="span2">Append to system prompt<textarea name="appendSystemPrompt" rows="2" maxlength="8000" placeholder="Extra instructions added to ${engLabel}'s system prompt"${spell()}>${esc(o.appendSystemPrompt || '')}</textarea></label>
      <label class="span2">Replace system prompt<textarea name="systemPrompt" rows="2" maxlength="8000" placeholder="Leave empty to keep ${engLabel}'s coding-assistant prompt"${spell()}>${esc(o.systemPrompt || '')}</textarea></label>
      <div class="question-actions span2">${launchCount(o) ? '<button class="btn sm ghost" type="button" data-launch-clear>Clear all</button>' : ''}<button class="btn sm primary" type="submit">${ctx === 'home' ? 'Use for next session' : `Save and restart ${engLabel}`}</button></div></form>`);
  $('#modal')?.classList.add('wide-modal');
}
function launchValues(form) {
  const f = form.elements, o = {}, v = k => f[k]?.value.trim() || ''; // a Claude Code form has fewer fields
  for (const k of ['approvalMode', 'maxTime', 'smol', 'slow', 'plan', 'prewalkInto', 'planYoloInto', 'appendSystemPrompt', 'systemPrompt']) if (v(k)) o[k] = v(k);
  for (const k of ['tools', 'skills']) { const list = v(k).split(',').map(x => x.trim()).filter(Boolean); if (list.length) o[k] = list; }
  const dirs = v('addDirs').split('\n').map(x => x.trim()).filter(Boolean); if (dirs.length) o.addDirs = dirs;
  for (const [k] of LAUNCH_FLAGS) if (f[k]?.checked) o[k] = true;
  return o;
}
export async function saveLaunch(form, clear) {
  const o = clear ? {} : launchValues(form);
  if (form.dataset.launch === 'home') { S.home.launch = launchCount(o) ? o : undefined; closeModal(); renderHome(); toast(launchCount(o) ? `${launchCount(o)} launch ${launchCount(o) === 1 ? 'option' : 'options'} set` : 'Launch options cleared'); return; }
  form.querySelectorAll('button,input,select,textarea').forEach(x => { x.disabled = true; });
  try { await sessionApi({ type: 'launch', launch: o }); closeModal(); await refresh(); toast('Launch options saved'); }
  catch (e) { toast(e.message, 'err'); form.querySelectorAll('button,input,select,textarea').forEach(x => { x.disabled = false; }); }
}

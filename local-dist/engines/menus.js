// Model, effort and permission menus of the CLI engines.
import { closeModal, modal } from '../app/services.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import {
  AGY_EFFORTS, AGY_MODEL_RE, AGY_MODES, CLAUDE_EFFORTS, CLAUDE_MODEL_RE, CLAUDE_MODES, CODEX_EFFORTS, CODEX_MODEL_RE,
  CODEX_MODES, agyEffortOf, agyMode, agyModelLabel, claudeEffortOf, claudeMode, claudeModelLabel, codexDefaultModel,
  codexEffortOf, codexMode, codexModelLabel,
} from './labels.js';
import { cliLiveOfSession, takeoverItems } from './live.js';
import { renderHome } from '../home/start-composer.js';
import { sessionAction } from '../sessions/actions.js';
import { hasPrompt } from '../thread/context-meta.js';
import { menuGroup } from '../thread/topbar.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

// The model picker of a Claude Code session, New session with Claude Code, or a Claude Code history row: Claude's aliases or
// a full model id. A change while idle applies to the next turn.
export function openClaudeModel(target) {
  const s = target.s, cur = s ? (s.claudeModel || s.model) : target.file ? (S.nativeChoice.get(target.file)?.model || target.model || 'sonnet') : (S.home.claudeModel || S.claude?.prefs?.model || 'sonnet');
  const curEffort = claudeEffortOf(s ? s.thinkingChoice : target.file ? S.nativeChoice.get(target.file)?.thinking : S.home.claudeEffort);
  const defEffort = claudeEffortOf(S.claude?.prefs?.effort);
  const known = [['opus', 'most capable'], ['sonnet', 'balanced'], ['haiku', 'fastest']], isKnown = known.some(k => k[0] === cur);
  const busy = s && ['running', 'queued'].includes(s.status);
  modal('Claude model and effort', `<form id="claudeModelForm" class="claude-model">
      <div role="radiogroup" aria-label="Claude model" class="claude-models">${known.map(([m, d]) => `<label class="check"><input type="radio" name="cm" value="${m}" ${cur === m ? 'checked' : ''}> ${claudeModelLabel(m)} <small class="muted">${d}</small></label>`).join('')}
      <label class="check"><input type="radio" name="cm" value="" ${isKnown ? '' : 'checked'}> Another model id</label></div>
      <input name="custom" aria-label="Model id" placeholder="e.g. claude-opus-5-5" value="${isKnown ? '' : esc(cur)}" spellcheck="false" autocomplete="off" maxlength="80">
      <div role="radiogroup" aria-label="Effort" class="claude-models claude-effort"><span class="set-name">Effort</span>
        <label class="check"><input type="radio" name="ce" value="" ${curEffort ? '' : 'checked'}> Default <small class="muted">${defEffort ? esc(defEffort) + ', from Settings' : 'Claude Code’s own'}</small></label>
        ${CLAUDE_EFFORTS.map(e => `<label class="check"><input type="radio" name="ce" value="${e}" ${curEffort === e ? 'checked' : ''}> ${e}</label>`).join('')}</div>
      <p class="muted">${busy ? 'Applies from the next turn.' : s ? 'Applies to the next turn.' : 'Used when the session starts.'}</p>
      <div class="question-actions"><button class="btn sm primary" type="submit">Use this model and effort</button></div></form>`);
  const f = $('#claudeModelForm');
  f.elements.custom.addEventListener('input', () => { f.querySelector('input[name=cm][value=""]').checked = true; });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const v = f.elements.cm.value || f.elements.custom.value.trim();
    if (!CLAUDE_MODEL_RE.test(v)) { toast('Use opus, sonnet, haiku or a full model id (letters, digits, and . : - _).', 'err'); return; }
    closeModal();
    const eff = f.elements.ce.value;
    if (target.file) { S.nativeChoice.set(target.file, { model: v, ...(eff ? { thinking: eff } : {}) }); update(); return; }
    if (!s) { S.home.claudeModel = v; S.home.claudeEffort = eff; try { localStorage.setItem('omp-claude-model', v); localStorage.setItem('omp-claude-effort', eff); } catch {} renderHome(); return; }
    // Effort goes only when it changed: a new level restarts claude (with --resume) before the next turn.
    const body = { type: 'set_model', model: v, ...(eff !== curEffort ? { thinking: eff || 'default' } : {}) };
    if (await sessionAction(body)) toast('Claude model: ' + claudeModelLabel(v) + (eff ? ' · effort ' + eff : defEffort ? ' · effort ' + defEffort + ' (default)' : ''));
  });
}
export function openAgyModel(target) {
  const s = target.s, cur = s ? (s.agyModel || s.model) : target.file ? (S.nativeChoice.get(target.file)?.model || target.model || 'gemini-4-carbon') : (S.home.agyModel || S.agy?.prefs?.model || 'gemini-4-carbon');
  const curEffort = agyEffortOf(s ? s.thinkingChoice : target.file ? S.nativeChoice.get(target.file)?.thinking : S.home.agyEffort);
  const defEffort = agyEffortOf(S.agy?.prefs?.effort);
  const list = S.agy?.models?.length ? S.agy.models : [
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
  ];
  const isKnown = list.some(m => m.id === cur);
  const busy = s && ['running', 'queued'].includes(s.status);
  modal('Antigravity model and effort', `<form id="agyModelForm" class="claude-model">
      <div role="radiogroup" aria-label="Antigravity model" class="claude-models">${list.map(m => `<label class="check"><input type="radio" name="am" value="${esc(m.id)}" ${cur === m.id ? 'checked' : ''}> ${esc(m.label || m.id)} <small class="muted">${esc(m.id)}</small></label>`).join('')}
      <label class="check"><input type="radio" name="am" value="" ${isKnown ? '' : 'checked'}> Another model id</label></div>
      <input name="custom" aria-label="Model id" placeholder="e.g. gemini-4-carbon" value="${isKnown ? '' : esc(cur)}" spellcheck="false" autocomplete="off" maxlength="80">
      <div role="radiogroup" aria-label="Effort" class="claude-models claude-effort"><span class="set-name">Effort</span>
        <label class="check"><input type="radio" name="ae" value="" ${curEffort ? '' : 'checked'}> Default <small class="muted">${defEffort ? esc(defEffort) + ', from Settings' : 'Antigravity’s own'}</small></label>
        ${AGY_EFFORTS.map(e => `<label class="check"><input type="radio" name="ae" value="${e}" ${curEffort === e ? 'checked' : ''}> ${e}</label>`).join('')}</div>
      <p class="muted">${busy ? 'Applies from the next turn.' : s ? 'Applies to the next turn.' : 'Used when the session starts.'}</p>
      <div class="question-actions"><button class="btn sm primary" type="submit">Use this model and effort</button></div></form>`);
  const f = $('#agyModelForm');
  f.elements.custom.addEventListener('input', () => { f.querySelector('input[name=am][value=""]').checked = true; });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const v = f.elements.am.value || f.elements.custom.value.trim();
    if (!AGY_MODEL_RE.test(v)) { toast('Invalid model id.', 'err'); return; }
    closeModal();
    const eff = f.elements.ae.value;
    if (target.file) { S.nativeChoice.set(target.file, { model: v, ...(eff ? { thinking: eff } : {}) }); update(); return; }
    if (!s) { S.home.agyModel = v; S.home.agyEffort = eff; try { localStorage.setItem('omp-agy-model', v); localStorage.setItem('omp-agy-effort', eff); } catch {} renderHome(); return; }
    const body = { type: 'set_model', model: v, ...(eff !== curEffort ? { thinking: eff || 'default' } : {}) };
    if (await sessionAction(body)) toast('Antigravity model: ' + agyModelLabel(v) + (eff ? ' · effort ' + eff : defEffort ? ' · effort ' + defEffort + ' (default)' : ''));
  });
}
// Codex CLI's model and reasoning effort: the models Codex lists (model/list), each with the efforts it takes; '' leaves
// Codex's own default (config.toml, else the account's). Applies from the next turn.
export function openCodexModel(target) {
  const s = target.s, choice = target.file ? S.nativeChoice.get(target.file) : null;
  const cur = String(s ? (s.codexModel ?? s.model ?? '') : target.file ? (choice?.model ?? target.model ?? '') : (S.home.codexModel || S.codex?.prefs?.model || '')).replace(/^(codex-cli|codex)\//, '');
  const curEffort = codexEffortOf(s ? s.thinkingChoice : target.file ? choice?.thinking : S.home.codexEffort);
  const defEffort = codexEffortOf(S.codex?.prefs?.effort);
  const list = S.codex?.models?.length ? S.codex.models : [];
  const isKnown = !cur || list.some(m => m.id === cur);
  const busy = s && ['running', 'queued'].includes(s.status);
  const def = codexDefaultModel(), cfgModel = S.codex?.config?.values?.model || '';
  const effortsFor = id => { const m = list.find(x => x.id === id) || (!id ? list.find(x => x.id === cfgModel) || def : null); return m?.efforts?.length ? m.efforts.filter(e => CODEX_EFFORTS.includes(e)) : ['low', 'medium', 'high', 'xhigh']; };
  const effortRows = (id, sel) => { const m = list.find(x => x.id === id) || (!id ? def : null), own = m?.defaultEffort;
    return `<label class="check"><input type="radio" name="ce" value="" ${sel ? '' : 'checked'}> Default <small class="muted">${defEffort ? esc(defEffort) + ', from Settings' : own ? esc(own) + ', the model’s own' : 'Codex’s own'}</small></label>`
      + effortsFor(id).map(e => `<label class="check"><input type="radio" name="ce" value="${e}" ${sel === e ? 'checked' : ''}> ${e}</label>`).join(''); };
  modal('Codex model and effort', `<form id="codexModelForm" class="claude-model">
      <div role="radiogroup" aria-label="Codex model" class="claude-models">
      <label class="check"><input type="radio" name="cm" value="" ${!cur ? 'checked' : ''}> Codex default <small class="muted">${esc(cfgModel || def?.label || def?.id || 'from config.toml')}</small></label>
      ${list.map(m => `<label class="check" title="${esc(m.description || '')}"><input type="radio" name="cm" value="${esc(m.id)}" ${cur === m.id ? 'checked' : ''}> ${esc(m.label || m.id)} <small class="muted">${esc(m.id)}</small></label>`).join('')}
      <label class="check"><input type="radio" name="cm" value="__custom" ${isKnown ? '' : 'checked'}> Another model id</label></div>
      <input name="custom" aria-label="Model id" placeholder="e.g. gpt-6.3-astra" value="${isKnown ? '' : esc(cur)}" spellcheck="false" autocomplete="off" maxlength="120">
      <div role="radiogroup" aria-label="Reasoning effort" class="claude-models claude-effort" id="codexEfforts"><span class="set-name">Reasoning effort</span>${effortRows(isKnown ? cur : '', curEffort)}</div>
      <p class="muted">${busy ? 'Applies from the next turn.' : s ? 'Applies to the next turn.' : 'Used when the session starts.'}${!list.length ? ' Codex did not list its models (not found or not signed in): type a model id.' : ''}</p>
      <div class="question-actions"><button class="btn sm primary" type="submit">Use this model and effort</button></div></form>`);
  const f = $('#codexModelForm');
  const picked = () => f.elements.cm.value === '__custom' ? f.elements.custom.value.trim() : f.elements.cm.value;
  const redraw = () => { const keep = f.elements.ce.value; $('#codexEfforts').innerHTML = '<span class="set-name">Reasoning effort</span>' + effortRows(picked(), effortsFor(picked()).includes(keep) ? keep : ''); };
  f.elements.custom.addEventListener('input', () => { f.querySelector('input[name=cm][value="__custom"]').checked = true; });
  f.querySelectorAll('input[name=cm]').forEach(r => r.addEventListener('change', redraw));
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const v = picked();
    if (v && !CODEX_MODEL_RE.test(v)) { toast('Invalid model id.', 'err'); return; }
    if (f.elements.cm.value === '__custom' && !v) { toast('Type a model id, or pick Codex default.', 'err'); return; }
    closeModal();
    const eff = f.elements.ce.value;
    if (target.file) { S.nativeChoice.set(target.file, { model: v, ...(eff ? { thinking: eff } : {}) }); update(); return; }
    if (!s) { S.home.codexModel = v; S.home.codexEffort = eff; try { localStorage.setItem('omp-codex-model', v); localStorage.setItem('omp-codex-effort', eff); } catch {} renderHome(); return; }
    const body = { type: 'set_model', ...(v ? { model: v } : cur ? { model: 'default' } : {}), ...(eff !== curEffort ? { thinking: eff || 'default' } : {}) };
    if (!body.model && !body.thinking) return;
    if (await sessionAction(body)) toast('Codex model: ' + codexModelLabel(v) + (eff ? ' · effort ' + eff : defEffort ? ' · effort ' + defEffort + ' (default)' : ''));
  });
}
export const cyclePermission = () => sessionAction({ type: 'permission_mode', cycle: true });
// A Claude Code / Antigravity CLI session's ⋯ menu: what only OMP has goes; permission modes and Continue/terminal items come in.
const CLAUDE_HIDDEN_ACTS = ['tree', 'btwOpen', 'cycleModel', 'cycleThinking', 'editLast', 'regenerate', 'branch', 'handoff', 'switchSession', 'export', 'stats', 'share', 'login', 'accounts'];
const CLAUDE_HIDDEN_PREFS = ['fast', 'autoCompaction', 'autoRetry', 'steeringMode', 'followUpMode', 'interruptMode', 'slowMode', 'cacheWarming'];
// Fills the session menu's per-engine places: the permission modes as a group named after the current one, and the resume,
// takeover and Continue items.
function engineMenu(html, word, modes, mode, resume, extra = '') {
  const group = menuGroup(`${word}: ${esc(modes.find(([m]) => m === mode)?.[1] || mode)}`, modes.map(([m, label, tip]) => `<button data-act="permSet" data-mode="${m}" aria-pressed="${mode === m}"${tip ? ` title="${esc(tip)}"` : ''}><span class="check" aria-hidden="true">${mode === m ? '✓' : ''}</span>${word}: ${esc(label)}</button>`).join(''));
  return html.replace('<!--mode-->', () => extra + group).replace('<!--resume-->', () => resume);
}
export function claudeMenu(html, s, idle) {
  html = html.replace(/<button[^>]*\bdata-(act|pref)="(\w+)"[^>]*>[\s\S]*?<\/button>/g, (m, k, v) => (k === 'act' ? CLAUDE_HIDDEN_ACTS : CLAUDE_HIDDEN_PREFS).includes(v) ? '' : m)
    .replace('Start a fresh OMP session (/new)…', 'Start a fresh Claude Code session (/clear)…');
  const mode = claudeMode(s), resume = s.claudeSessionId ? `cd "${s.cwd}" && claude --resume=${s.claudeSessionId}` : '', live = cliLiveOfSession(s);
  return engineMenu(html, 'Permission', CLAUDE_MODES, mode,
    (resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (claude --resume)</button>` : '')
    + (live ? takeoverItems(live) : s.claudeSessionId ? '<button data-act="handBack">Hand back to the terminal…</button>' : '')
    + (idle && !live ? '<button data-act="continueOmp">Continue in OMP…</button><button data-act="continueAgy">Continue in Antigravity CLI…</button><button data-act="continueCodex">Continue in Codex CLI…</button>' : ''));
}
export function agyMenu(html, s, idle) {
  html = html.replace(/<button[^>]*\bdata-(act|pref)="(\w+)"[^>]*>[\s\S]*?<\/button>/g, (m, k, v) => (k === 'act' ? CLAUDE_HIDDEN_ACTS : CLAUDE_HIDDEN_PREFS).includes(v) ? '' : m)
    .replace('Start a fresh OMP session (/new)…', 'Start a fresh Antigravity CLI session (/clear)…');
  const mode = agyMode(s), resume = s.agySessionId ? `cd "${s.cwd}" && agy --resume=${s.agySessionId}` : '', live = cliLiveOfSession(s);
  return engineMenu(html, 'Permission', AGY_MODES, mode,
    (resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (agy --resume)</button>` : '')
    + (live ? takeoverItems(live) : s.agySessionId ? '<button data-act="handBack">Hand back to the terminal…</button>' : '')
    + (idle && !live ? '<button data-act="continueOmp">Continue in OMP…</button><button data-act="continueCodex">Continue in Codex CLI…</button>' : ''));
}
// A Codex CLI session's ⋯ menu: Codex's four modes, its terminal resume command, takeover and Continue items, /review.
export function codexMenu(html, s, idle) {
  html = html.replace(/<button[^>]*\bdata-(act|pref)="(\w+)"[^>]*>[\s\S]*?<\/button>/g, (m, k, v) => (k === 'act' ? CLAUDE_HIDDEN_ACTS : CLAUDE_HIDDEN_PREFS).includes(v) ? '' : m)
    .replace('Start a fresh OMP session (/new)…', 'Start a fresh Codex CLI thread (/clear)…');
  const mode = codexMode(s), id = s.codexThreadId, resume = id ? `cd "${s.cwd}" && codex resume ${id}` : '', live = cliLiveOfSession(s);
  return engineMenu(html, 'Mode', CODEX_MODES, mode,
    (resume ? `<button data-copy-text="${esc(resume)}">Copy terminal resume command (codex resume)</button>` : '')
    + (id ? `<button data-copy-text="${esc(id)}">Copy Codex thread ID</button>` : '')
    + (live ? takeoverItems(live) : id ? '<button data-act="handBack">Hand back to the terminal…</button>' : '')
    + (idle && !live ? '<button data-act="continueOmp">Continue in OMP…</button>' : ''),
    idle && hasPrompt(s) ? '<button data-act="codexReview">Review uncommitted changes (/review)</button>' : '');
}

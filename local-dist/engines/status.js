// Which engines this computer has, and the engine picker of a new session.
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { renderHome } from '../home/start-composer.js';
import { current } from '../sessions/model.js';
import { renderSettings } from '../settings/page.js';

export let claudeLoad = null, agyLoad = null, codexLoad = null;
export const forgetEngineLoads = () => { claudeLoad = agyLoad = codexLoad = null; };
// force: the companion looks for the CLI again (Re-check), without a restart.
export function loadClaude(force) {
  if (claudeLoad && !force) return claudeLoad;
  claudeLoad = api(force ? '/claude/recheck' : '/claude', force ? {} : undefined).then(d => { S.claude = d; return d; }, e => { S.claude = { found: false, reason: e.message, prefs: S.claude?.prefs }; claudeLoad = null; return S.claude; })
    .then(d => { const k = current().kind; if (k === 'home') renderHome(); else if (k === 'settings') renderSettings(); return d; });
  return claudeLoad;
}
export function loadAgy(force) {
  if (agyLoad && !force) return agyLoad;
  agyLoad = api(force ? '/agy/recheck' : '/agy', force ? {} : undefined).then(d => { S.agy = d; return d; }, e => { S.agy = { found: false, reason: e.message, prefs: S.agy?.prefs }; agyLoad = null; return S.agy; })
    .then(d => { const k = current().kind; if (k === 'home') renderHome(); else if (k === 'settings') renderSettings(); return d; });
  return agyLoad;
}
export function loadCodex(force) {
  if (codexLoad && !force) return codexLoad;
  codexLoad = api(force ? '/codex/recheck' : '/codex', force ? {} : undefined, { timeout: 60000 }).then(d => { S.codex = d; S.codexCfg = d.config || S.codexCfg; return d; }, e => { S.codex = { found: false, reason: e.message, prefs: S.codex?.prefs }; codexLoad = null; return S.codex; })
    .then(d => { const k = current().kind; if (k === 'home') renderHome(); else if (k === 'settings') renderSettings(); return d; });
  return codexLoad;
}
// Codex can run sessions: found, new enough and signed in (a sign-in Codex could not confirm does not block).
const codexOff = c => !!c && (!c.found || c.outdated || c.login?.loggedIn === false);
// New session's engine: the last one picked in this browser, else Settings › Default engine.
export const homeEngine = () => {
  let e = S.home.engine; if (!e) try { e = localStorage.getItem('omp-engine') || ''; } catch {}
  e ||= S.claude?.prefs?.defaultEngine || 'omp';
  if (e === 'claude' && S.claude && !S.claude.found) return 'omp';
  if (e === 'agy' && S.agy && (!S.agy.found || S.agy.login?.loggedIn === false)) return 'omp';
  if (e === 'codex' && codexOff(S.codex)) return 'omp';
  return e;
};
export function pickEngine(e) {
  if (e === 'claude' && S.claude && !S.claude.found) return;
  if (e === 'agy' && S.agy && (!S.agy.found || S.agy.login?.loggedIn === false)) return;
  if (e === 'codex' && codexOff(S.codex)) return;
  S.home.engine = e; try { localStorage.setItem('omp-engine', e); } catch {}
  renderHome(); $('[data-engine-pick][aria-checked="true"]')?.focus();
}
const claudeNotice = c => !c ? '' : !c.found ? `<div class="engine-note" role="status"><span>Claude Code CLI not found. Install it, then press Re-check.</span><button type="button" class="btn sm" data-act="claudeRecheck">Re-check</button></div>`
  : c.login?.loggedIn === false ? `<div class="engine-note" role="status"><span>Claude Code is not logged in. Run <code>claude</code> once in a terminal to log in.</span><button type="button" class="btn sm" data-act="claudeRecheck">Re-check</button></div>` : '';
const agyNotice = a => !a ? '' : !a.found ? `<div class="engine-note" role="status"><span>Antigravity CLI (<code>agy</code>) not found. Install it, then press Re-check.</span><button type="button" class="btn sm" data-act="agyRecheck">Re-check</button></div>`
  : a.login?.loggedIn === false ? `<div class="engine-note" role="status"><span>Antigravity CLI is not signed in. Run <code>agy</code> once in a terminal to sign in.</span><button type="button" class="btn sm" data-act="agyRecheck">Re-check</button></div>` : '';
const codexNotice = c => !c ? '' : !c.found ? `<div class="engine-note" role="status"><span>Codex CLI (<code>codex</code>) not found. Install it (<code>npm install -g @openai/codex</code>), then press Re-check.</span><button type="button" class="btn sm" data-act="codexRecheck">Re-check</button></div>`
  : c.outdated ? `<div class="engine-note" role="status"><span>Codex CLI ${esc(c.version || '')} is too old for the panel (needs ${esc(c.minVersion || '')} or newer). Run <code>codex update</code>, then press Re-check.</span><button type="button" class="btn sm" data-act="codexRecheck">Re-check</button></div>`
  : c.login?.loggedIn === false ? `<div class="engine-note" role="status"><span>Codex CLI is not signed in. Run <code>codex login</code> in a terminal, then press Re-check.</span><button type="button" class="btn sm" data-act="codexRecheck">Re-check</button></div>` : '';
export function engineHtml() {
  const e = homeEngine(), claudeOff = S.claude && !S.claude.found, agyOff = S.agy && (!S.agy.found || S.agy.login?.loggedIn === false);
  const seg = (v, label, dis, tip) => `<button type="button" role="radio" class="seg${e === v ? ' on' : ''}" data-engine-pick="${v}" aria-checked="${e === v}" tabindex="${e === v ? 0 : -1}"${dis ? ` disabled title="${esc(tip || label + ' unavailable')}"` : ''}>${label}</button>`;
  // The picked engine's problem shows in full; the others' fold into one line, so they don't stand between folder and prompt.
  const notices = { claude: claudeNotice(S.claude), agy: agyNotice(S.agy), codex: codexNotice(S.codex) }, others = Object.entries(notices).filter(([k, h]) => h && k !== e);
  return `<div class="engine-pick"><span class="engine-label" id="engineLabel">Engine</span><div class="segmented" role="radiogroup" aria-labelledby="engineLabel">${seg('omp', 'OMP')}${seg('claude', 'Claude Code', claudeOff, 'Claude Code CLI not found')}${seg('agy', 'Antigravity CLI', agyOff, S.agy && !S.agy.found ? 'Antigravity CLI not found' : 'Antigravity CLI not signed in')}${seg('codex', 'Codex CLI', codexOff(S.codex), !S.codex?.found ? 'Codex CLI not found' : S.codex.outdated ? 'Codex CLI needs an update' : 'Codex CLI not signed in')}</div></div>${notices[e] || ''}${others.length ? `<details class="engine-more" data-key="engines-off"><summary>${others.length === 1 ? '1 other engine needs' : others.length + ' other engines need'} setup</summary>${others.map(x => x[1]).join('')}</details>` : ''}`;
}

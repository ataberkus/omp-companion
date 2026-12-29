// Slash command completion.
import { drafts } from '../app/services.js';
import { autosize } from './layout.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { homeEngine } from '../engines/status.js';
import { starting } from '../home/start-composer.js';
import { current } from '../sessions/model.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

async function loadCommands(key) {
  try { const r = await api('/commands?' + key); S.cmds.set(key, { at: Date.now(), list: r.commands }); }
  catch (e) { const failedBefore = S.cmds.get(key)?.error; S.cmds.set(key, { at: Date.now(), list: [], error: e.message }); if (!failedBefore) toast('Could not load slash commands: ' + e.message, 'err'); }
  finally { S.cmdsLoading.delete(key); }
  renderSlash();
}
// The `/partial` word at the caret inside a longer message. OMP reads `/skill:` tokens there, except in another slash
// command's arguments or a shell draft (`!`, `$ `), where a slash is most likely a path.
function skillWord(value, caret) {
  const before = value.slice(0, caret), word = before.match(/(?:^|\s)\/(\S*)$/);
  if (!word || /^\S/.test(value.slice(before.length))) return null;
  const from = before.length - word[1].length - 1;
  return /^\s*(?:!|\$\$?\s|\/(?!skill:))/.test(value.slice(0, from)) ? null : { q: word[1], from, to: before.length };
}
export function renderSlash() {
  const el = $('#slash'), input = $('#homePrompt') || $('#input'), c = current();
  if (!el) return;
  const value = input?.value || '';
  // `/name ` + partial word: the command's subcommands (OMP's own definitions), like OMP's argument completion.
  const m = value.match(/^\/(\S*)$/), mid = m ? null : skillWord(value, input?.selectionStart), sm = !m && !mid && value.match(/^\/(\S+) (\S*)$/);
  const key = c.kind === 'session' ? 'session=' + encodeURIComponent(c.id)
    : starting(c) && S.home.listing ? 'path=' + encodeURIComponent(S.home.listing.path) + (homeEngine() !== 'omp' ? '&engine=' + homeEngine() : '') : '';
  if (!key || !(m || mid || sm)) { S.slash = null; el.hidden = true; input?.removeAttribute('aria-activedescendant'); input?.setAttribute('aria-expanded', 'false'); return; }
  const cached = S.cmds.get(key);
  if ((!cached || Date.now() - cached.at > 30000) && !S.cmdsLoading.has(key)) {
    S.cmdsLoading.add(key); loadCommands(key);
  }
  let items;
  if (sm) {
    const name = sm[1].toLowerCase(), q = sm[2].toLowerCase();
    const cmd = (cached?.list || []).find(x => x.name.toLowerCase() === name || x.aliases.some(a => a.toLowerCase() === name));
    items = (cmd?.subcommands || []).filter(x => x.name.toLowerCase().startsWith(q))
      .map(x => ({ name: cmd.name + ' ' + x.name, hint: x.usage, description: x.description, aliases: [] }));
  } else {
    const q = (m ? m[1] : mid.q).toLowerCase();
    items = (cached?.list || []).filter(x => {
      if (mid && !x.name.startsWith('skill:')) return false;
      const name = x.name.toLowerCase();
      return name.startsWith(q) || (name.startsWith('skill:') && name.startsWith(q, 6)) || x.aliases.some(a => a.toLowerCase().startsWith(q));
    });
  }
  // bare: no subcommand typed yet, so Enter sends the bare command instead of picking one. from/to: the text a pick replaces.
  S.slash = items.length ? { items, hi: Math.min(S.slash?.hi || 0, items.length - 1), bare: !!sm && !sm[2], from: mid ? mid.from : 0, to: mid ? mid.to : value.length, caret: input.selectionStart } : null;
  el.hidden = !S.slash && !S.cmdsLoading.has(key);
  el.innerHTML = S.slash ? items.map((x, i) => `<button type="button" id="slash-option-${i}" role="option" aria-selected="${i === S.slash.hi}" class="${i === S.slash.hi ? 'hi' : ''}" data-slash="${esc(x.name)}"><b>/${esc(x.name)}</b>${x.hint ? ` <span class="muted">${esc(x.hint)}</span>` : ''}${x.description ? `<small>${esc(x.description)}</small>` : ''}</button>`).join('') : S.cmdsLoading.has(key) ? '<div role="status">Loading commands…</div>' : '';
  if (S.slash) input.setAttribute('aria-activedescendant', 'slash-option-' + S.slash.hi);
  else input.removeAttribute('aria-activedescendant');
  input.setAttribute('aria-expanded', String(!el.hidden));
}
// An open menu belongs to the word at the caret: follow the caret when it moves without an edit.
export function followSlashCaret() {
  const input = $('#homePrompt') || $('#input');
  if (S.slash && input && input.selectionStart !== S.slash.caret) renderSlash();
}
export function pickSlash(name) {
  const input = $('#homePrompt') || $('#input'), { from, to } = S.slash;
  const head = input.value.slice(0, from) + '/' + name + ' ';
  input.value = head + input.value.slice(to).replace(/^ /, '');
  input.selectionStart = input.selectionEnd = head.length;
  if (input.id === 'homePrompt') S.home.prompt = input.value;
  else drafts.set(S.view, input.value);
  autosize(input); renderSlash(); input.focus(); update();
}

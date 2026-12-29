// What extensions add to a session: links, widgets, status, notifications.
import { plural, shortPath } from '../activity/format.js';
import { isDesktop } from '../app/attention.js';
import { modal, wtTools } from '../app/services.js';
import { openLink } from '../changes/diff.js';
import { autosize } from '../composer/layout.js';
import { plain, voiceBar } from '../composer/voice.js';
import { phone } from '../core/device.js';
import { $, base, esc, reduceMotion } from '../core/format.js';
import { S } from '../core/state.js';
import { openCodexDiag, openOmpWarnings } from './diagnostics.js';
import { current } from '../sessions/model.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { inboxIcons } from '../ui/icons.js';
import { toast } from '../ui/toast.js';

// Alerts (open-link request, /loop, file overlaps) in order of importance. The first one is always a full row with its
// buttons; the rest go in one list under it that holds a few rows and scrolls in itself. Phones fold that list behind a
// "+N" button on the first row (S.alertsOpen), and every alert there is one line. Nothing here is a live region (each
// render rebuilds these nodes, which would read them again); #alertLive announces an alert once, when it first shows.
export const ovSig = o => o.count + '\n' + o.files.join('\n');
const alertSaid = new Set(); // session id + NUL + alert key already announced
export function renderExtras(s) {
  const el = $('#extras'), mobile = phone(), alerts = [], parts = [];
  const info = wtTools.banner(s); if (info) parts.push(info);
  // /login's flow (s._login, the same for the typed command and the ⋯ menu, on every device): what OMP is doing, then its
  // link with Open and Copy (finish on another device: copy it there); ✕ cancels the login for everyone. Other sign-in
  // links (an extension's) only hide here. The desktop app opens links in the system browser (/__desktop/open).
  const login = s?._login, link = s?._openUrl && (login || S.urlDismissed !== s._openUrl.id) ? s._openUrl : null;
  const safeUrl = link && /^(https?:|mailto:)/i.test(link.url);
  // linkBtn, not openLink: the overlap alert below calls the file opener openLink(), which a same-named string here hid.
  const linkBtn = !link ? '' : safeUrl ? `<a class="btn sm primary" href="${esc(isDesktop && /^https?:/i.test(link.url) ? '/__desktop/open?url=' + encodeURIComponent(link.url) : link.url)}"${isDesktop ? '' : ' target="_blank" rel="noopener noreferrer"'}>Open link</a>` : `<code>${esc(link.url)}</code>`;
  const copyLink = link ? `<button class="btn sm ghost" data-copy-text="${esc(link.url)}" title="Copy the link, to sign in on another device">Copy</button>` : '';
  if (login) {
    const who = login.name || 'the provider';
    const text = link ? link.instructions || login.instructions || `Open the link to sign in to ${who}, here or on another device.` : login.message || `Starting ${who} login…`;
    const progress = login.progress && login.progress !== text ? login.progress : '';
    alerts.push({ key: 'login:' + (link ? link.id : login.phase || ''), say: [text, progress].filter(Boolean).join('. '), cls: 'extra-link extra-login', body: `${link ? '<span aria-hidden="true">🔑</span>' : '<span class="spinner" aria-hidden="true"></span>'}<span class="grow" title="${esc([text, progress].filter(Boolean).join('\n'))}">${esc(text)}${progress ? `<small class="login-progress">${esc(progress)}</small>` : ''}</span>${linkBtn}${copyLink}<button class="btn sm ghost" data-act="loginCancel" aria-label="Cancel the ${esc(who)} login" title="Cancel the login">✕</button>` });
  } else if (link) { const text = link.instructions || 'OMP needs you to open this link to continue.'; alerts.push({ key: 'link:' + link.id, say: text, cls: 'extra-link', body: `<span class="grow" title="${esc(text)}">${esc(text)}</span>${linkBtn}${copyLink}<button class="btn sm ghost" data-act="dismissUrl" data-id="${esc(link.id)}" aria-label="Dismiss link">✕</button>` }); }
  // A turn failed because its provider is not signed in (or its sign-in expired): one tap starts that provider's login.
  if (s?._loginNeeded && !login) { const n = s._loginNeeded; alerts.push({ key: 'loginNeeded:' + n.provider, say: `${n.name} needs you to sign in`, cls: 'extra-link', body: `<span class="ov-mark">${inboxIcons.error}</span><span class="grow" title="${esc(n.name)} is not signed in, or its sign-in expired.">${esc(n.name)} is not signed in, or its sign-in expired.</span><button class="btn sm primary" data-act="loginTo" data-provider="${esc(n.provider)}">Log in to ${esc(n.name)}</button>` }); }
  // /loop: what it repeats and its budget; Stop pauses it (the next prompt resumes it), this turns it off.
  if (s?._loop) alerts.push({ key: 'loop', say: 'Loop: ' + s._loop.description, cls: 'extra-loop', body: `<span aria-hidden="true">↻</span><span class="grow">${esc(s._loop.description)}${s._loop.prompt ? ` · <span class="loop-prompt" title="${esc(s._loop.prompt)}">${esc(s._loop.prompt)}</span>` : ''}${s._loop.state === 'paused' ? ' · send a prompt to resume' : ''}</span><button class="btn sm ghost" data-act="loopOff" title="Turn loop mode off (/loop off)">Stop loop</button>` });
  if (alerts.length) {
    const [first, ...rest] = alerts, folded = mobile && !S.alertsOpen;
    const more = mobile && rest.length ? `<button class="alerts-more" data-act="toggleAlerts" aria-expanded="${!folded}" aria-controls="alertMore" aria-label="${folded ? 'Show' : 'Hide'} ${rest.length} more alert${rest.length === 1 ? '' : 's'}">+${rest.length} ${folded ? '▾' : '▴'}</button>` : '';
    parts.push(`<div class="${first.cls} alert-head">${first.body}${more}</div>`);
    if (rest.length) parts.push(`<div class="alert-more" id="alertMore"${folded ? ' hidden' : ''}>${rest.map(a => `<div class="${a.cls}">${a.body}</div>`).join('')}</div>`);
  }
  // Other active sessions in the same folder (no worktree) edited the same files: one may overwrite the other. One line for
  // all of them, on every screen; it opens to each session with its files, a link and ✕, which hides that one until its
  // files change (S.overlapDismissed: session id → the file list it was dismissed at).
  const overlaps = (s?._overlaps || []).filter(o => S.overlapDismissed?.get(o.id) !== ovSig(o));
  if (overlaps.length) {
    const open = !!S.overlapOpen?.has(s.id), one = overlaps.length === 1, names = [...new Set(overlaps.flatMap(o => o.files))], n = Math.max(names.length, ...overlaps.map(o => o.count));
    parts.push(`<div class="extra-overlap${open ? ' open' : ''}"><button type="button" class="ov-toggle" data-act="toggleOverlap" data-id="${esc(s.id)}" aria-expanded="${open}"><span class="ov-mark">${inboxIcons.error}</span><span class="grow">${n === 1 && names.length ? esc(base(names[0])) : plural(n, '1 file', 'files')} also edited in ${one ? `“${esc(overlaps[0].title)}”` : overlaps.length + ' other sessions'}</span><span aria-hidden="true">${open ? '▴' : '▾'}</span></button>${open ? `<div class="ov-list"><p>${one ? 'It works in this folder without its own worktree' : 'They work in this folder without their own worktrees'}, so one session can overwrite the other.</p>${overlaps.map(o => `<div class="ov-row"><span class="grow"><a href="#/s/${esc(o.id)}">${esc(o.title)}</a><span class="ov-files">${o.files.map(f => openLink(f, '', esc(shortPath(f)))).join(', ')}${o.count > o.files.length ? ` and ${o.count - o.files.length} more` : ''}</span></span><button type="button" class="ov-close" data-act="dismissOverlap" data-id="${esc(o.id)}" aria-label="Dismiss this overlap warning until its files change" title="Dismiss until the files change">✕</button></div>`).join('')}</div>` : ''}</div>`);
  }
  const fresh = [...alerts, ...overlaps.map(o => ({ key: 'ov:' + o.id, say: `Also edited by ${o.title}: ${plural(Math.max(o.count, o.files.length), '1 file', 'files')}` }))].filter(a => !alertSaid.has(s.id + '\0' + a.key));
  for (const a of fresh) alertSaid.add(s.id + '\0' + a.key);
  const live = $('#alertLive');
  if (live && fresh.length) live.textContent = fresh.map(a => a.say).join('. ');
  // The call controls must remain reachable even on a phone with all plugin widgets folded.
  if (s?._live) parts.push(voiceBar(s));
  // Phones: plugins take one sideways-scrolling row of pills (status) and folded cards (widgets); the full text is in the
  // Plugins sheet. Plugins hidden there ("Show in strip" off) leave the row and the cards, not the sheet. Widgets and
  // status lines share one box that scrolls in itself (.extra-plugins), so they never squeeze the alerts.
  const plugins = pluginsOf(s), changed = [];
  if (mobile) {
    const shown = plugins.filter(p => !S.hiddenPlugins.has(p.key)), cards = [];
    for (const p of shown) if (p.widget) cards.push(p.key === 'collab-qr' ? `<pre class="extra-widget" title="collab-qr">${esc(p.widget)}</pre>`
      : `<details class="extra-wdg" data-key="wdg:${esc(p.key)}"><summary><b>${esc(p.key)}</b><span class="wdg-first">${barText(p.widget.split('\n').find(l => l.trim()) || '')}</span></summary><pre>${esc(p.widget)}</pre></details>`);
    if (cards.length) parts.push(`<div class="extra-plugins">${cards.join('')}</div>`);
    const pills = shown.filter(p => p.status);
    for (const p of pills) { const k = s.id + '\0' + p.key, was = pillPrev.get(k); if (was !== undefined && was !== p.status) changed.push(p.key); pillPrev.set(k, p.status); }
    // One plugin: its pill opens the sheet. More, or every pill hidden: a Plugins (N) pill too, the way back to hidden ones.
    const all = plugins.length > 1 || (plugins.length && !pills.length) ? `<button type="button" class="ext-pill ext-all" data-act="plugins" aria-haspopup="dialog" aria-label="All plugins (${plugins.length})">Plugins (${plugins.length})</button>` : '';
    if (pills.length || all) parts.push(`<div class="extra-strip" data-key="strip" role="group" aria-label="Plugin status">${pills.map(p => `<button type="button" class="ext-pill" data-plugin-open="${esc(p.key)}" aria-haspopup="dialog" aria-label="${esc(p.key)}: ${esc(p.status)}" title="${esc(p.status)}"><b>${esc(p.key)}</b><span class="ext-val">${barText(p.status)}</span></button>`).join('')}${all}</div>`);
  } else {
    const out = Object.entries(s?._widgets || {}).filter(([key]) => key !== 'live' || !s._live).map(([key, lines]) => `<pre class="extra-widget" title="${esc(key)}">${esc(plain(lines.join('\n')))}</pre>`);
    const status = Object.entries(s?._status || {});
    if (status.length) out.push(`<div class="extra-status">${status.map(([k, v]) => `<span title="${esc(k)}">${esc(plain(v))}</span>`).join('')}</div>`);
    if (out.length) parts.push(`<div class="extra-plugins">${out.join('')}</div>`);
  }
  el.hidden = !parts.length;
  const html = parts.join(''), resized = el._html !== html;
  setIfChanged(el, html);
  // Keep focused controls mounted as the levels change. The square-root boost matches OMP's voiceEnergy.
  if (s?._live) for (const meter of el.querySelectorAll('meter[data-level]')) meter.value = Math.min(1, Math.sqrt(5 * s._live[meter.dataset.level]));
  // The draft's height cap leaves room for what sits on the composer: re-fit it (and the stack's budget) when that changes.
  if (resized && mobile) { const input = $('#input'); if (input) autosize(input); }
  // A changed status flashes its pill once (a still highlight with reduced motion).
  for (const k of changed) {
    const pill = el.querySelector(`[data-plugin-open="${CSS.escape(k)}"]`), cls = reduceMotion() ? 'flash-still' : 'flash';
    if (!pill) continue;
    pill.classList.add(cls);
    setTimeout(() => pill.classList.remove(cls), 1600);
  }
  const sheet = $('#modal');
  if (sheet?._plugins && sheet._plugins === s?.id) { const body = sheet.querySelector('.modal-body'); if (body) setIfChanged(body, pluginSheet(s)); }
}
// Plugin output by extension key: status text (ANSI and empty values dropped) and widget lines, for the strip and the sheet.
function pluginsOf(s) {
  const status = new Map(Object.entries(s?._status || {}).map(([k, v]) => [k, plain(v).trim()]).filter(([, v]) => v));
  const widgets = new Map(Object.entries(s?._widgets || {}).filter(([key]) => key !== 'live' || !s._live).map(([k, lines]) => [k, plain([].concat(lines).join('\n'))]).filter(([, v]) => v.trim()));
  return [...new Set([...status.keys(), ...widgets.keys()])].map(key => ({ key, status: status.get(key) || '', widget: widgets.get(key) || '' }));
}
const pillPrev = new Map(); // session id + NUL + key → status text last shown, to flash pills whose text changed
// Block-character bars (█▮▯░▒▓■□▰▱…) in a monospace run, so every cell has the same width and a glyph from one font.
const barText = t => esc(t).replace(/[\u2580-\u259f\u25a0\u25a1\u25aa-\u25af\u25b0\u25b1\u2b1b\u2b1c]+/g, m => `<span class="ext-bar">${m}</span>`);
const pluginSheet = s => {
  const list = pluginsOf(s);
  if (!list.length) return '<p class="muted">No plugin output in this session right now.</p>';
  return `<div class="plugin-list">${list.map(p => `<section class="plugin-card" data-plugin-card="${esc(p.key)}" aria-label="${esc(p.key)}"><div class="plugin-head"><strong>${esc(p.key)}</strong><label class="plugin-pin"><input type="checkbox" data-plugin-pin="${esc(p.key)}" ${S.hiddenPlugins.has(p.key) ? '' : 'checked'}> Show in strip</label></div>${p.status ? `<p class="plugin-status">${barText(p.status)}</p>` : ''}${p.widget ? `<pre class="plugin-widget${p.key === 'collab-qr' ? ' qr' : ''}">${esc(p.widget)}</pre>` : ''}</section>`).join('')}</div>`;
};
// The Plugins sheet: every plugin's full status and widgets, with its strip switch. Live while open (renderExtras).
export function openPlugins(key, trigger) {
  const s = S.store?.sessions.find(x => x.id === current().id);
  if (!s) return;
  const before = $('#modal');
  modal('Plugins', pluginSheet(s));
  const m = $('#modal');
  if (!m || m === before) return;
  m._plugins = s.id; m.classList.add('plugins-sheet');
  // A poll may rebuild the strip while the sheet is open: focus goes back to the same pill, found again by its key.
  if (trigger) Object.defineProperty(m, '_returnFocus', { configurable: true, get: () => trigger.isConnected ? trigger : $(`#extras [data-plugin-open="${CSS.escape(trigger.dataset.pluginOpen || '')}"]`) || $('#extras [data-act="plugins"]') || trigger });
  const card = key && m.querySelector(`[data-plugin-card="${CSS.escape(key)}"]`);
  if (card) { card.scrollIntoView({ block: 'nearest' }); card.querySelector('input')?.focus({ preventScroll: true }); }
}
// Toast notifications that arrived since this session was last on screen; the first look only records where we are.
// Warnings read as warnings (amber), only errors as errors; Codex's config diagnostics offer their details.
export function showNotices(s) {
  const list = s._notices || [], seen = S.noticeSeen.get(s.id);
  S.noticeSeen.set(s.id, list.length ? list[list.length - 1].id : '');
  if (seen === undefined) return;
  const from = list.findIndex(n => n.id === seen) + 1;
  const details = { 'codex-config': openCodexDiag, 'omp-config': openOmpWarnings };
  for (const n of list.slice(from)) toast(n.text, n.level === 'error' ? 'err' : n.level === 'warning' ? 'warn' : '', details[n.kind] ? { label: 'Details', run: () => details[n.kind](s.id) } : undefined);
}

// Activity rows: tool calls and thinking, grouped and folded.
import { fmtMs, groupPhrase, keyArg, parseArgs, parseTool, toolBody, toolLine } from './format.js';
import { toolThumbs } from './images.js';
import { md } from '../app/services.js';
import { diffMode, diffStat, realFiles } from '../changes/diff.js';
import { lean } from '../core/device.js';
import { esc, memo, trim } from '../core/format.js';
import { S } from '../core/state.js';
import { update } from '../thread/view.js';

// Group state survives re-renders; values only exist when the user overrides the default.
export const groupOpen = new Map(), rowOpen = new Map(), bodyCache = new Map();
// Every row body is rendered eagerly, collapsed or not, so Chrome's find-in-page can search closed <details>; the body
// cache (1000) covers the server's 600-message cap. Lean screens (phones, touch, slow links) instead build a closed
// row's body, and a closed settled group's rows, only once it is opened (lazyHtml, filled by the toggle listener): on a
// long session the closed tool output and diffs were most of the thread's markup, parsed and laid out on every switch.
const lazyParts = new Map(); // data-lazy key → builder of the markup it stands for
const lazyHtml = (key, open, build) => {
  if (open || !lean()) return ['', build()];
  lazyParts.delete(key); lazyParts.set(key, build); trim(lazyParts, 2000);
  return [` data-lazy="${esc(key)}"`, ''];
};
// A closed lean body opened: built now, in place. One whose builder is gone renders the view again (the toggle changed
// its part's ctx, so that part is rebuilt open).
export function fillLazy(d) {
  const box = [...(d.children || [])].find(c => c.dataset?.lazy);
  if (!box) return;
  const build = lazyParts.get(box.dataset.lazy);
  if (!build) { S.lastSig = ''; update(); return; }
  box.innerHTML = build(); box.removeAttribute('data-lazy');
}
const thinkTitle = text => {
  const line = String(text).split('\n').map(l => l.replace(/[*_#`>]/g, '').trim()).find(Boolean) || 'Thinking';
  return line.length > 110 ? line.slice(0, 110) + '…' : line;
};
// A steer OMP hasn't read yet; the server keeps these at the end of the transcript until OMP echoes them.
export const unreadSteer = m => m.role === 'user' && (m.steer === 'pending' || m.steer === 'received');
function activityRow(m, live, lastInLive, L) {
  const rid = m.id;
  if (m.role === 'thinking') {
    const def = live && lastInLive;
    const open = rowOpen.has(rid) ? rowOpen.get(rid) : def;
    const [lazy, body] = lazyHtml('r:' + rid, open, () => md(m.text));
    return `<details class="row think" data-rid="${esc(rid)}" data-def="${def ? 1 : 0}" ${open ? 'open' : ''}>
        <summary><span class="ln">Thought <span class="ds">${esc(thinkTitle(m.text))}</span></span>${def ? '<span class="spinner"></span>' : ''}</summary>
        <div class="row-body md thought"${lazy}>${body}</div></details>`;
  }
  const t = m.tool;
  const a = parseArgs(t.args);
  const running = t.status === 'running' && live;
  const bad = t.status === 'error';
  const edits = realFiles(t).length ? diffStat(realFiles(t)) : null;
  const def = !!edits;
  const open = rowOpen.has(rid) ? rowOpen.get(rid) : def;
  const bg = a?.async === true;
  const tip = [t.intent, t.ms ? fmtMs(t.ms) : ''].filter(Boolean).join(' · ');
  const [lazy, body] = lazyHtml('r:' + rid, open, () => memo(bodyCache, [rid, t.status, t.args?.length, t.result?.length, t.result?.slice(-64), realFiles(t).map(f => f.path + ':' + (f.diff?.length || 0)).join(), t.images?.map(i => i.id + ':' + (i.w || '') + ':' + (i.size || '')).join(), t.imageIssue || '', diffMode()].join('|'), () => toolBody({ ...t, callId: String(rid).replace(/^tool-/, '') }, a), 1000));
  return `<details class="row tool ${bad ? 'bad' : ''} ${edits ? 'edit' : ''}" data-rid="${esc(rid)}" data-def="${def ? 1 : 0}" ${open ? 'open' : ''}>
      <summary title="${esc(tip)}"><span class="ln">${esc(L.v)}${L.b ? ` <b>${esc(L.b)}</b>` : ''}${L.d ? ` <span class="ds">${esc(L.d)}</span>` : ''}${L.c ? ` <code>${esc(L.c.slice(0, 120))}</code>` : ''}</span>
      ${toolThumbs(t)}${bg ? '<span class="tag">background</span>' : ''}${edits ? `<span class="fd-stat"><span class="plus">+${edits.adds}</span> <span class="minus">−${edits.dels}</span></span>` : ''}${running ? '<span class="spinner"></span>' : bad ? '<span class="bad">✕<span class="sr-only">failed</span></span>' : ''}</summary>
      <div class="row-body"${lazy}>${body}</div></details>`;
}
function legacyTools(group) {
  // Pair legacy "call"/"result" text records into tool objects.
  const out = [];
  for (const g of group) {
    if (g.tool || g.role === 'thinking') { out.push(g); continue; }
    const p = parseTool(g.text || '');
    if (p.kind === 'result') {
      const call = [...out].reverse().find(x => x.tool && x.tool.name === p.name && !x.tool.result);
      if (call) { call.tool = { ...call.tool, result: p.body, status: p.ok ? 'done' : 'error' }; continue; }
      out.push({ ...g, tool: { name: p.name, intent: '', args: '', result: p.body, status: p.ok ? 'done' : 'error' } });
    } else out.push({ ...g, tool: { name: p.name, intent: '', args: p.body, status: 'done' } });
  }
  return out;
}
// Thread parts reuse their markup while they are built from the same message objects and the same ctx. mergeTx keeps
// unchanged messages across polls and nothing edits one in place (a change replaces it), so identity stands for content;
// ctx holds every other input of the part's markup, written next to its builder. An input missing from a ctx leaves the
// part stale until its messages change. With localStorage omp-debug-parts=1 every hit is rebuilt and a stale one logged.
// A reused part keeps the times of its first render, so a time-zone change shows on messages as they change.
let debugParts = false; try { debugParts = localStorage.getItem('omp-debug-parts') === '1'; } catch {}
// One set of caches per thread owner, for the last 3 viewed (the shown one and S.txPrev's): keyed by message objects alone,
// they kept the markup of every transcript S.subs (30) and S.previews (20) still hold, ~2.5 MB per 300 messages.
export const partSets = new Map();
export let groupParts, rowParts, msgParts;
export const useParts = owner => { const c = partSets.get(owner) || [new WeakMap(), new WeakMap(), new WeakMap()]; partSets.delete(owner); partSets.set(owner, c); trim(partSets, 3); [groupParts, rowParts, msgParts] = c; };
useParts('');
export function cachedPart(cache, members, ctx, build) {
  const c = cache.get(members[0]);
  if (c && c.ctx === ctx && c.members.length === members.length && c.members.every((m, i) => m === members[i])) {
    if (debugParts) { const fresh = build(); if (fresh !== c.html) console.error('Stale thread part', { ctx, cached: c.html, fresh }); }
    return c.html;
  }
  const html = build();
  cache.set(members[0], { members, ctx, html });
  return html;
}
// Every input of an activity row's markup besides its message (see cachedPart).
const rowCtx = (m, live, lastInLive) => [live ? 1 : 0, lastInLive ? 1 : 0, rowOpen.get(m.id), diffMode(), lean() ? 1 : 0].join('|');
// The group's markup, and its pieces as setKeyed's nest (the live group is patched in place, row by row).
export function activityParts(group, live) {
  const rows = legacyTools(group);
  const gid = group[0].id;
  const lines = rows.map(r => r.tool ? toolLine(r.tool, parseArgs(r.tool.args)) : { k: 'think' });
  const failed = rows.filter(r => r.tool?.status === 'error').length;
  const changed = rows.flatMap(r => realFiles(r.tool));
  const cst = changed.length ? diffStat(changed) : null;
  const lastRow = rows[rows.length - 1];
  const now = live ? (lastRow.tool ? (lastRow.tool.intent || keyArg(lastRow.tool.name, parseArgs(lastRow.tool.args)) || lastRow.tool.name) : 'Thinking') : '';
  const def = S.expandAll || live;
  const open = groupOpen.has(gid) ? groupOpen.get(gid) : def;
  const head = `<details class="activity ${live ? 'live' : ''}" data-gid="${esc(gid)}" data-def="${def ? 1 : 0}" ${open ? 'open' : ''}>`;
  // A closed group's header shows its rows' images too.
  const shots = rows.flatMap(r => r.tool?.images || []);
  const sum = `${live ? '<span class="spinner"></span>' : ''}<span class="lbl">${esc(groupPhrase(lines))}</span>${shots.length ? toolThumbs({ images: shots }) : ''}${cst ? `<span class="fd-stat" title="${esc([...new Set(changed.map(f => f.path))].join('\n'))}"><span class="plus">+${cst.adds}</span> <span class="minus">−${cst.dels}</span></span>` : ''}${failed ? `<span class="bad">${failed} failed</span>` : ''}${live ? `<span class="now">${esc(now)}</span>` : ''}`;
  const kids = () => rows.map((r, j) => [r.id, cachedPart(rowParts, [r], rowCtx(r, live, j === rows.length - 1), () => activityRow(r, live, j === rows.length - 1, lines[j]))]);
  // The live group is open and patched row by row: its rows always go out. A closed settled one on a lean screen waits.
  if (live) { const k = kids(); return { head, sum, kids: k, html: `${head}
      <summary>${sum}</summary>
      <div class="rows">${k.map(x => x[1]).join('')}</div></details>` }; }
  const [lazy, body] = lazyHtml('g:' + gid, open, () => kids().map(x => x[1]).join(''));
  return { head, sum, html: `${head}
      <summary>${sum}</summary>
      <div class="rows"${lazy}>${body}</div></details>` };
}
export const activityBlock = (group, live) => activityParts(group, live).html;
// Every input of a settled group's markup besides its messages (see cachedPart); the live one is built on every render.
export const groupCtx = group => [S.expandAll ? 1 : 0, diffMode(), lean() ? 1 : 0, groupOpen.get(group[0].id), ...group.map(m => rowOpen.get(m.id))].join('|');

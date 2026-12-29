// Diffs in the style of GitHub and VS Code.
import { extLang, shortPath } from '../activity/format.js';
import { highlight } from '../app/services.js';
import { $, esc, memo } from '../core/format.js';
import { S } from '../core/state.js';

// OMP diffs: " N|context" (old line N), "-N|removed" (old N), "+N|added" (new N); blank lines separate hunks.
// OMP also routes some tool calls through `write` to virtual URIs (xd://…); those are not file changes.
export const realFiles = t => (t?.files || []).filter(f => !/^[a-z][\w+.-]+:\/\//i.test(f.path || ''));
const diffCache = new Map();
const parseDiff = diff => memo(diffCache, diff, () => parseDiffRaw(diff), 200);
function parseDiffRaw(diff) {
  const hunks = [];
  let cur = null, delta = 0, adds = 0, dels = 0;
  for (const raw of String(diff || '').split('\n')) {
    const m = raw.match(/^([ +-])\s*(\d+)\|([\s\S]*)$/); // [\s\S]: CRLF content and U+2028/9 are row text too
    if (!m) { if (cur && cur.lines.length) { hunks.push(cur); cur = null; } if (raw.startsWith('…')) hunks.push({ note: raw, lines: [] }); continue; }
    const n = +m[2], text = m[3];
    // One edit can touch distant places: a jump in line numbers starts a new hunk so the gap row shows the hidden lines.
    if (cur && (m[1] === '+' ? cur.n != null && n !== cur.n + 1 : cur.o != null && n !== cur.o + 1)) { hunks.push(cur); cur = null; }
    cur ??= { lines: [] };
    if (m[1] === ' ') { cur.lines.push({ t: 'ctx', o: n, n: n + delta, text }); cur.o = n; cur.n = n + delta; }
    else if (m[1] === '-') { cur.lines.push({ t: 'del', o: n, text }); cur.o = n; delta--; dels++; }
    else { cur.lines.push({ t: 'add', n, text }); cur.n = n; delta++; adds++; }
  }
  if (cur && cur.lines.length) hunks.push(cur);
  return { hunks, adds, dels };
}
// Pair removed/added runs so changed lines line up and get word-level marks.
function blocks(lines) {
  const out = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i].t === 'ctx') { out.push({ ctx: lines[i++] }); continue; }
    const del = [], add = [];
    while (i < lines.length && lines[i].t === 'del') del.push(lines[i++]);
    while (i < lines.length && lines[i].t === 'add') add.push(lines[i++]);
    out.push({ del, add });
  }
  return out;
}
function wordMarks(a, b) {
  // Common prefix/suffix; the middle is what changed.
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  if (p && /[\uD800-\uDBFF]/.test(a[p - 1])) p--; // never split a surrogate pair (emoji)
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  if (s && /[\uDC00-\uDFFF]/.test(a[a.length - s])) s--;
  if (p + s === 0 || (a.length - p - s > a.length * 0.7 && b.length - p - s > b.length * 0.7)) return null;
  return [[p, a.length - s], [p, b.length - s]];
}
// Highlight the whole line once, then wrap the changed text range in <mark> (closed and reopened around token spans), so
// a string or comment that spans the change keeps its colour.
function codeLine(text, lang, mark) {
  const html = highlight(text, lang);
  if (!mark || mark[0] === mark[1]) return html || ' ';
  let out = '', pos = 0, on = false;
  for (let i = 0; i < html.length;) {
    if (!on && pos === mark[0]) { out += '<mark>'; on = true; }
    if (on && pos === mark[1]) { out += '</mark>'; on = false; }
    if (html[i] === '<') { const j = html.indexOf('>', i) + 1; out += on ? '</mark>' + html.slice(i, j) + '<mark>' : html.slice(i, j); i = j; continue; }
    const j = html[i] === '&' ? html.indexOf(';', i) + 1 : i + 1;
    out += html.slice(i, j); i = j; pos++;
  }
  return on ? out + '</mark>' : out;
}
// review (Changes page of a panel session): line cells carry data-ln="o:<old>"/"n:<new>" for comments, and each line is
// followed by its comment rows and, when open, the comment form.
function diffTable(parsed, lang, mode, review) {
  const rows = [], cols = mode === 'split' ? 4 : 3;
  const ln = (side, n) => review && n ? ` data-ln="${side}:${n}"` : '';
  const notes = (...at) => { if (!review) return; for (const [side, n] of at) if (n) rows.push(review.rows(side, n, cols)); };
  parsed.hunks.forEach((h, hi) => {
    if (h.note) { rows.push(`<tr class="d-gap"><td colspan="${cols}">${esc(h.note)}</td></tr>`); return; }
    if (hi > 0 || (h.lines[0] && (h.lines[0].o || h.lines[0].n) > 1)) {
      const f = h.lines[0];
      rows.push(`<tr class="d-gap"><td colspan="${cols}">⋯ ${f ? `line ${f.o ?? f.n}` : ''}</td></tr>`);
    }
    for (const b of blocks(h.lines)) {
      if (b.ctx) {
        const c = codeLine(b.ctx.text, lang), x = ln('n', b.ctx.n);
        rows.push(mode === 'split'
          ? `<tr><td class="ln"${x}>${b.ctx.o}</td><td class="cd"${x}>${c}</td><td class="ln"${x}>${b.ctx.n}</td><td class="cd"${x}>${c}</td></tr>`
          : `<tr><td class="ln"${x}>${b.ctx.o}</td><td class="ln"${x}>${b.ctx.n}</td><td class="cd"${x}>${c}</td></tr>`);
        notes(['n', b.ctx.n]);
        continue;
      }
      const marks = b.del.map((d, i) => b.add[i] ? wordMarks(d.text, b.add[i].text) : null);
      if (mode === 'split') {
        for (let i = 0; i < Math.max(b.del.length, b.add.length); i++) {
          const d = b.del[i], a = b.add[i], m = marks[i], xd = ln('o', d?.o), xa = ln('n', a?.n);
          rows.push(`<tr>${d ? `<td class="ln del"${xd}>${d.o}</td><td class="cd del"${xd}>${codeLine(d.text, lang, m?.[0])}</td>` : '<td class="ln none"></td><td class="cd none"></td>'}${a ? `<td class="ln add"${xa}>${a.n}</td><td class="cd add"${xa}>${codeLine(a.text, lang, m?.[1])}</td>` : '<td class="ln none"></td><td class="cd none"></td>'}</tr>`);
          notes(['o', d?.o], ['n', a?.n]);
        }
      } else {
        b.del.forEach((d, i) => { const x = ln('o', d.o); rows.push(`<tr><td class="ln del"${x}>${d.o}</td><td class="ln del"${x}></td><td class="cd del"${x}>${codeLine(d.text, lang, marks[i]?.[0])}</td></tr>`); notes(['o', d.o]); });
        b.add.forEach((a, i) => { const x = ln('n', a.n); rows.push(`<tr><td class="ln add"${x}></td><td class="ln add"${x}>${a.n}</td><td class="cd add"${x}>${codeLine(a.text, lang, marks[i]?.[1])}</td></tr>`); notes(['n', a.n]); });
      }
    }
  });
  return `<div class="diff-scroll"><table class="diff ${mode}${review ? ' commentable' : ''}" aria-label="${mode === 'split' ? 'Side-by-side' : 'Unified'} diff: old line, new line, code${review ? '. Click a line to comment on it' : ''}">${mode === 'split' ? '<colgroup><col class="c-ln"><col><col class="c-ln"><col></colgroup>' : '<colgroup><col class="c-ln"><col class="c-ln"><col></colgroup>'}<tbody>${rows.join('')}</tbody></table></div>`;
}
// Split panes need room: decide from the thread's width (the chat column is ~860px, the Changes page is wide), not the window's.
// A thread render holds its first answer for the whole pass (heldDiffMode): the width can't change while it builds
// strings, and it asks per group and tool row (a querySelector and a layout read each).
let heldDiffMode = '';
export const holdDiffMode = mode => { heldDiffMode = mode; };
export const diffMode = () => heldDiffMode || S.diffMode || (($('#thread')?.clientWidth || innerWidth) > 1000 ? 'split' : 'unified');
const fdCache = new Map();
export const fileDiff = (f, opts = {}) => memo(fdCache, [diffMode(), f.op, f.path, opts.meta || '', opts.edit ?? '', opts.reviewSig || '', f.diff].join('\u0000'), () => fileDiffRaw(f, opts), 400);
// First changed line of a diff, where Open in editor puts the cursor.
export const firstChange = diff => { for (const h of parseDiff(diff).hunks) for (const l of h.lines) if (l.t !== 'ctx') return l.n ?? l.o; return ''; };
// A file path that opens in the editor on the companion's computer (Settings › Notifications & editor).
export const openLink = (path, line, label, cls = '') => `<button type="button" class="btn-reset open-file ${cls}" data-open-file="${esc(path)}"${line ? ` data-line="${line}"` : ''} title="Open ${esc(path)} in editor">${label}</button>`;
function fileDiffRaw(f, opts = {}) {
  const parsed = parseDiff(f.diff);
  const lang = extLang(f.path);
  const created = f.op === 'write' || f.op === 'create' || (!parsed.dels && parsed.hunks.every(h => h.note || h.lines.every(l => l.t === 'add')) && parsed.hunks[0]?.lines[0]?.n === 1);
  // A brand-new file has nothing on the left, so split view would be half empty.
  const mode = created ? 'unified' : diffMode();
  const name = f.path ? shortPath(f.path) : 'file';
  return `<div class="filediff"${opts.edit !== undefined ? ` data-cedit="${esc(opts.edit)}"` : ''}>
      <div class="fd-head"><span class="fd-op ${created ? 'add' : f.op === 'delete' ? 'del' : ''}">${created ? (f.op === 'write' ? 'W' : 'A') : f.op === 'delete' ? 'D' : 'M'}</span>
        ${f.path && f.op !== 'delete' ? openLink(f.path, firstChange(f.diff), esc(name), 'fd-path') : `<span class="fd-path" title="${esc(f.path)}">${esc(name)}</span>`}
        <span class="fd-stat"><span class="plus">+${parsed.adds}</span> <span class="minus">−${parsed.dels}</span></span>
        ${opts.meta || ''}
        ${created || opts.edit != null ? '' : `<span class="seg" role="group" aria-label="Diff layout"><button class="${mode === 'unified' ? 'on' : ''}" aria-pressed="${mode === 'unified'}" data-diffmode="unified" title="Inline">Unified</button><button class="${mode === 'split' ? 'on' : ''}" aria-pressed="${mode === 'split'}" data-diffmode="split" title="Side by side">Split</button></span>`}
        ${f.path ? `<button class="btn sm ghost" data-copy-text="${esc(f.path)}" title="Copy path" aria-label="Copy path">⧉</button>` : ''}
      </div>
      ${parsed.hunks.length ? diffTable(parsed, lang, mode, opts.review) : `<pre class="fd-raw">${esc(f.diff)}</pre>`}
    </div>`;
}
export const diffStat = files => files.reduce((s, f) => { const p = parseDiff(f.diff); s.adds += p.adds; s.dels += p.dels; return s; }, { adds: 0, dels: 0 });

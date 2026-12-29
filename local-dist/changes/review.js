// Reviewing changes: worktree and commit views, viewed files, review comments.
import { shortPath } from '../activity/format.js';
import { thread } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { collectChanges, editMessages } from './collect.js';
import { diffMode, diffStat, fileDiff, firstChange, openLink } from './diff.js';
import { api } from '../core/api.js';
import { $, agoText, clock, esc, trim } from '../core/format.js';
import { S, spell } from '../core/state.js';
import { loadPreview, update } from '../thread/view.js';
import { setIfChanged, swapHtml } from '../ui/dom-patch.js';
import { ICON_SIDEBAR } from '../ui/icons.js';
import { toast } from '../ui/toast.js';

// Three sources: the agent's edit/write tool records (Edits, default), the real `git diff` of the session folder (Working tree),
// and the folder's recent commits with per-commit diffs (Commits).
// "Viewed" folds a file until its diff changes again; comments on diff lines go back to the session as one message.
export const loadLS = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v && typeof v === 'object' ? v : d; } catch { return d; } };
export const saveLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
export const trimObj = (o, max) => { const k = Object.keys(o); for (const x of k.slice(0, Math.max(0, k.length - max))) delete o[x]; };
export const CHANGES_MODES = ['edits', 'tree', 'commits'];
S.changesMode = CHANGES_MODES.includes(loadLS('omp-changes', {}).mode) ? loadLS('omp-changes', {}).mode : 'edits';
S.wt = new Map(); S.gl = new Map(); S.noteEdit = null; S.reviewVer = 0;
export const viewedAll = loadLS('omp-viewed', {}), notesAll = loadLS('omp-review-notes', {});
const hashStr = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const fileSig = list => list.length + '.' + hashStr(list.map(f => f.diff || '').join('\n'));
// Path as the agent sees it: relative to the session folder when inside it.
const relTo = (p, cwd) => { const n = x => String(x || '').replace(/\\/g, '/').replace(/\/+$/, ''); const a = n(p), b = n(cwd); return b && a.toLowerCase().startsWith(b.toLowerCase() + '/') ? a.slice(b.length + 1) : a; };
// One message, one line per comment: "path:line: note". Removed lines carry their old line number.
const reviewMessage = (notes, cwd) => [...notes].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line).map(n => `${relTo(n.path, cwd)}:${n.line}: ${n.side === 'o' ? '(removed line) ' : ''}${n.text.trim().replace(/\n/g, '\n  ')}`).join('\n');
// A reload that brings what is shown already (most of them while the agent only streams text) must render nothing:
// rebuilding a big diff costs the main thread 0.5-4 s and drops any text selection in it. e.ver moves only when the
// reply or its error does, and the render signatures follow it, not the load time.
async function loadGitView(e, id, body) {
  try { const d = await api(`/sessions/${encodeURIComponent(id)}/command`, body, { timeout: 60000 }); if (!e.data || e.error || JSON.stringify(d) !== JSON.stringify(e.data)) { e.data = d; e.ver = (e.ver || 0) + 1; } e.error = ''; }
  catch (err) { if (err.message !== e.error) e.ver = (e.ver || 0) + 1; e.error = err.message; }
}
export async function loadWorktree(id, force) {
  const s = S.store?.sessions.find(x => x.id === id), e = S.wt.get(id) || { base: 'start' };
  // While the session works the folder changes under us: reload at most every 5 s; idle, only when asked. A hidden page
  // waits until it is shown.
  if (e.loading || (!force && (document.hidden || e.at && (Date.now() - e.at < 5000 || e.updatedAt === s?.updatedAt)))) return;
  e.loading = true; S.wt.set(id, e);
  await loadGitView(e, id, { type: 'changes_worktree', base: e.base });
  e.loading = false; e.at = Date.now(); e.updatedAt = s?.updatedAt; update();
}
// Commits: branch, upstream, ahead/behind and recent commits of the session folder; same reload policy as the working tree.
export async function loadGitLog(id, force) {
  const s = S.store?.sessions.find(x => x.id === id), e = S.gl.get(id) || { sel: '', commits: new Map() };
  if (e.loading || (!force && (document.hidden || e.at && (Date.now() - e.at < 5000 || e.updatedAt === s?.updatedAt)))) return;
  e.loading = true; S.gl.set(id, e);
  await loadGitView(e, id, { type: 'git_log' });
  e.loading = false; e.at = Date.now(); e.updatedAt = s?.updatedAt; update();
}
// A commit's diff never changes, so it is fetched once per session view.
async function loadCommit(id, sha) {
  const e = S.gl.get(id);
  if (!e || e.commits.has(sha)) return;
  const c = { loading: true }; e.commits.set(sha, c); trim(e.commits, 30);
  try { c.data = await api(`/sessions/${encodeURIComponent(id)}/command`, { type: 'git_commit', sha }, { timeout: 60000 }); } catch (err) { c.error = err.message; }
  c.loading = false; S.lastSig = ''; update();
}
const modeSeg = mode => `<span class="seg" role="group" aria-label="Changes source">${[['edits', 'Edits', 'Edits the agent made with its edit and write tools'], ['tree', 'Working tree', 'git diff of the session folder, including untracked files'], ['commits', 'Commits', 'Branch and recent commits of the session folder']].map(([m, label, tip]) => `<button class="${mode === m ? 'on' : ''}" aria-pressed="${mode === m}" data-chmode="${m}" title="${tip}">${label}</button>`).join('')}</span>`;
const layoutSeg = () => `<span class="seg" role="group" aria-label="Diff layout"><button class="${diffMode() === 'unified' ? 'on' : ''}" aria-pressed="${diffMode() === 'unified'}" data-diffmode="unified">Unified</button><button class="${diffMode() === 'split' ? 'on' : ''}" aria-pressed="${diffMode() === 'split'}" data-diffmode="split">Split</button></span>`;
const requestBtn = notes => notes.length ? `<button class="btn sm primary" data-act="requestChanges" title="Send every comment to the session as one message">Request changes <small>${notes.length}</small></button>` : '';
function renderCommits(c, src, title, back) {
  loadGitLog(src.id);
  const g = S.gl.get(src.id), d = g?.data, notes = notesAll[c.parent] || [];
  const sel = g?.sel && d?.commits.some(x => x.sha === g.sel) ? g.sel : '', ce = sel ? g.commits.get(sel) : null;
  if (sel && !ce) loadCommit(src.id, sel);
  const track = d ? (d.upstream ? `<span title="Commits ahead of / behind ${esc(d.upstream)}">↑${d.ahead} ↓${d.behind} vs ${esc(d.upstream)}</span>` : '<span>no upstream</span>') : '';
  setIfChanged($('#topbar'), `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button>
      <div class="title-block"><div class="crumb"><a href="${esc(back)}">← ${esc(title)}</a> <span>/ commits</span></div>
        <h1>Commits</h1><div class="meta">${d ? `<span title="${esc(d.cwd)}">⎇ ${d.branch ? esc(d.branch) : d.head ? `detached at ${esc(d.head.slice(0, 8))}` : 'no commits yet'}</span>${track}${d.dirty ? `<span>${d.dirty} uncommitted ${d.dirty === 1 ? 'change' : 'changes'}</span>` : ''}<span>${d.commits.length >= d.limit ? `latest ${d.limit} commits` : `${d.commits.length} ${d.commits.length === 1 ? 'commit' : 'commits'}`}</span>` : ''}</div></div>
      <div class="actions">${requestBtn(notes)}${modeSeg('commits')}<button class="btn sm ghost" data-act="glReload" aria-label="Reload commits" title="Read git log again">${g?.loading ? '<span class="spinner" style="width:10px;height:10px"></span>' : '↻'}</button>${layoutSeg()}</div>`);
  const err = !d && g?.error;
  const sig = ['commits', c.parent, diffMode(), g?.ver || '', err || '', sel, ce ? (ce.loading ? 'l' : ce.error || 'd') : ''].join('|');
  if (sig === S.lastSig) return;
  S.lastSig = sig;
  if (!d && !err) { $('#thread').innerHTML = '<div class="working"><span class="spinner"></span> Reading git log…</div>'; return; }
  if (err) { $('#thread').innerHTML = `<div class="msg system err"><div class="bubble">${esc(err)}</div></div>`; return; }
  if (!d.commits.length) { $('#thread').innerHTML = '<div class="history-note">No commits in this folder yet.</div>'; return; }
  const list = `<div class="changes-index commit-list">${d.commits.map(x => `<a href="#" data-commit="${esc(x.sha)}" class="${x.sha === sel ? 'on' : ''}"${x.sha === sel ? ' aria-current="true"' : ''} title="${esc(x.sha)}"><code class="commit-sha">${esc(x.short)}</code><span class="fd-path">${esc(x.subject)}</span>${x.merge ? '<span class="pill">merge</span>' : ''}${x.session ? '<span class="pill" title="Made since this session started">this session</span>' : ''}<span class="muted commit-who">${esc(x.author)} · <time datetime="${esc(x.date)}" title="${esc(new Date(x.date).toLocaleString())}">${esc(agoText(x.date))}</time></span></a>`).join('')}</div>`;
  let detail = '';
  if (sel) {
    const head = d.commits.find(x => x.sha === sel), cd = ce?.data;
    const files = cd?.files || [], tot = diffStat(files);
    detail = `<section class="commit-detail" id="commit-detail"><div class="commit-head"><code class="commit-sha">${esc(head.short)}</code><b>${esc(head.subject)}</b><span class="muted">${esc(head.author)} · ${esc(new Date(head.date).toLocaleString())}</span>${cd ? `<span class="fd-stat">${files.length} ${files.length === 1 ? 'file' : 'files'} <span class="plus">+${tot.adds}</span> <span class="minus">−${tot.dels}</span></span>` : ''}<button class="btn sm ghost" data-copy-text="${esc(sel)}" title="Copy commit hash" aria-label="Copy commit hash">⧉</button></div>`
      + (cd && cd.message.includes('\n') ? `<pre class="commit-msg">${esc(cd.message.slice(cd.message.indexOf('\n')).trim())}</pre>` : '')
      + (!ce || ce.loading ? '<div class="working"><span class="spinner"></span> Running git show…</div>' : ce.error ? `<div class="msg system err"><div class="bubble">${esc(ce.error)}</div></div>` : !files.length ? '<div class="history-note">This commit changes no files.</div>'
        : `<div class="changes-index">${files.map((f, i) => { const st = diffStat([f]); return `<a href="#" data-jump="cd-${i}"><span class="fd-path">${esc(shortPath(f.path))}</span><span class="fd-stat"><span class="plus">+${st.adds}</span> <span class="minus">−${st.dels}</span></span></a>`; }).join('')}</div>`
          + files.map((f, i) => `<section class="change-file" id="cd-${i}">${fileDiff(f, { edit: 'c:' + sel })}</section>`).join(''))
      + '</section>';
  }
  swapHtml($('#thread'), list + detail);
}
function noteRows(parent, path, edit) {
  const list = (notesAll[parent] || []).filter(n => n.path === path && n.edit === edit), ed = S.noteEdit;
  const open = ed && ed.parent === parent && ed.path === path && ed.edit === edit ? ed : null;
  return {
    sig: list.map(n => n.id + n.text).join('\u0001') + (open ? `|${open.side}${open.line}${open.id || ''}` : ''),
    rows: (side, line, cols) => list.filter(n => n.side === side && n.line === line).map(n => open?.id === n.id ? '' : `<tr class="d-note"><td colspan="${cols}"><div class="note"><span class="note-who">Comment · line ${line}${side === 'o' ? ' (removed)' : ''}</span><div class="note-text">${esc(n.text)}</div><span class="note-acts"><button class="btn sm ghost" data-note-edit="${esc(n.id)}">Edit</button><button class="btn sm ghost" data-note-del="${esc(n.id)}">Delete</button></span></div></td></tr>`).join('')
      + (open && open.side === side && open.line === line ? `<tr class="d-note"><td colspan="${cols}"><form class="note-form" data-noteform><textarea name="note" rows="3" maxlength="20000" aria-label="Comment on line ${line}" placeholder="Comment on line ${line}${side === 'o' ? ' (removed)' : ''}"${spell()}>${esc(open.text || '')}</textarea><div class="question-actions"><button class="btn sm primary" type="submit">${open.id ? 'Save comment' : 'Add comment'}</button><button class="btn sm ghost" type="button" data-note-cancel>Cancel</button></div></form></td></tr>` : ''),
  };
}
export function renderChanges(c) {
  const src = c.parent.startsWith('s:') ? S.store?.sessions.find(x => x.id === c.parent.slice(2)) : null;
  const file = c.parent.startsWith('f:') ? c.parent.slice(2) : '';
  if (src && S.changesMode === 'commits') return renderCommits(c, src, src.title || 'Session', '#/s/' + src.id);
  const pv = file ? S.previews.get(file) : null;
  if (file && !pv) loadPreview(file);
  const tree = !!src && S.changesMode === 'tree', wt = src ? S.wt.get(src.id) : null;
  if (tree) loadWorktree(src.id);
  const messages = src?.messages && !tree ? editMessages(src) : pv?.messages;
  const waiting = tree ? !wt?.data && !wt?.error : (src && !messages) || (file && !pv);
  const title = src?.title || S.native.find(n => n.file === file)?.title || pv?.title || 'Session';
  const back = src ? '#/s/' + src.id : '#/f/' + encodeURIComponent(file);
  const byFile = tree ? new Map((wt?.data?.files || []).map(f => [f.path, [f]])) : collectChanges(messages || []);
  const all = [...byFile.values()].flat();
  const tot = diffStat(all);
  const notes = src ? notesAll[c.parent] || [] : [];
  const mode = tree ? 'tree' : 'edits', vmap = viewedAll[c.parent + '|' + mode] || {};
  const err = tree ? wt?.error : pv?.error;
  setIfChanged($('#topbar'), `<button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">${ICON_SIDEBAR}</button>
      <div class="title-block"><div class="crumb"><a href="${esc(back)}">← ${esc(title)}</a> <span>/ changes</span></div>
        <h1>Changes</h1><div class="meta"><span>${byFile.size} ${byFile.size === 1 ? 'file' : 'files'}${tree ? '' : ` · ${all.length} ${all.length === 1 ? 'edit' : 'edits'}`}</span><span class="fd-stat"><span class="plus">+${tot.adds}</span> <span class="minus">−${tot.dels}</span></span>${pv && !src ? '<span>from the last 150 messages</span>' : ''}${tree && wt?.data ? `<span title="${esc(wt.data.cwd)}">git diff vs ${esc(wt.data.baseLabel === 'session start' ? `session start (${wt.data.base.slice(0, 8)})` : wt.data.baseLabel)}${wt.data.untrackedOmitted ? ` · ${wt.data.untrackedOmitted} more untracked files not shown` : ''}</span>` : ''}</div></div>
      <div class="actions">${requestBtn(notes)}${src ? modeSeg(mode) : ''}${tree ? `<select data-wtbase aria-label="Compare with"><option value="start" ${wt?.base !== 'head' ? 'selected' : ''}>vs session start</option><option value="head" ${wt?.base === 'head' ? 'selected' : ''}>vs HEAD</option></select><button class="btn sm ghost" data-act="wtReload" aria-label="Reload working tree diff" title="Run git diff again">${wt?.loading ? '<span class="spinner" style="width:10px;height:10px"></span>' : '↻'}</button>` : ''}${layoutSeg()}</div>`);
  const sig = ['changes', c.parent, mode, diffMode(), waiting ? 'wait' : err || '', S.reviewVer, tree ? wt?.ver : all.map(f => f.path + ':' + f.op + ':' + (f.diff?.length || 0) + ':' + f.at).join('\n')].join('|');
  if (sig === S.lastSig) return;
  // A comment being typed must not be wiped by a poll; the page catches up once it is saved or cancelled.
  if (S.noteEdit && $('#thread')?.querySelector?.('[data-noteform]') && S.lastSig.startsWith(['changes', c.parent, mode, diffMode()].join('|'))) return;
  if (waiting) { S.lastSig = sig; $('#thread').innerHTML = `<div class="working"><span class="spinner"></span> ${tree ? 'Running git diff…' : 'Reading session…'}</div>`; return; }
  if (err) { S.lastSig = sig; $('#thread').innerHTML = `<div class="msg system err"><div class="bubble">${esc(err)}</div></div>`; return; }
  if (!byFile.size) { S.lastSig = sig; $('#thread').innerHTML = `<div class="history-note">${tree ? 'No differences in the working tree.' : 'No file edits recorded in this session yet.'}</div>`; return; }
  const files = [...byFile].map(([p, list]) => { const fs = fileSig(list); return { p, list, fs, viewed: vmap[p] === fs, n: notes.filter(x => x.path === p).length }; });
  swapHtml($('#thread'), `<div class="changes-index">${files.map(({ p, list, viewed, n }, i) => { const st = diffStat(list); return `<a href="#" data-jump="fd-${i}" class="${viewed ? 'viewed' : ''}"><span class="fd-path">${viewed ? '<span aria-label="Viewed">✓</span> ' : ''}${esc(shortPath(p))}</span><span class="muted">${n ? `${n} ${n === 1 ? 'comment' : 'comments'} · ` : ''}${list.length > 1 ? list.length + ' edits' : ''}</span><span class="fd-stat"><span class="plus">+${st.adds}</span> <span class="minus">−${st.dels}</span></span></a>`; }).join('')}</div>`
    + files.map(({ p, list, fs, viewed, n }, i) => { const st = diffStat(list), del = list.at(-1).op === 'delete';
      return `<section class="change-file${viewed ? ' viewed' : ''}" id="fd-${i}" data-cpath="${esc(p)}"><div class="cf-head"><label class="cf-viewed"><input type="checkbox" data-viewed="${esc(fs)}" ${viewed ? 'checked' : ''}> Viewed</label>${del ? `<span class="fd-path" title="${esc(p)}">${esc(shortPath(p))}</span>` : openLink(p, firstChange(list.at(-1).diff), esc(shortPath(p)), 'fd-path')}${n ? `<span class="pill">${n} ${n === 1 ? 'comment' : 'comments'}</span>` : ''}<span class="fd-stat"><span class="plus">+${st.adds}</span> <span class="minus">−${st.dels}</span></span></div>`
        + (viewed ? '' : list.map((f, j) => { const edit = tree ? 'wt' : String(j), review = src ? noteRows(c.parent, p, edit) : null;
          return fileDiff(f, { edit, review, reviewSig: review?.sig, meta: tree ? '' : list.length > 1 ? `<span class="muted fd-when">edit ${j + 1}/${list.length} · ${esc(clock(f.at))}</span>` : `<span class="muted fd-when">${esc(clock(f.at))}</span>` }); }).join('')) + '</section>'; }).join(''));
  S.lastSig = sig;
  $('#thread')?.querySelector?.('[data-noteform] textarea')?.focus();
  const place = thread.viewPlace();
  if (place) thread.restorePlace(place);
}
export function setViewed(parent, path, sig, on) {
  const k = parent + '|' + (S.changesMode === 'tree' && parent.startsWith('s:') ? 'tree' : 'edits'), m = viewedAll[k] ||= {};
  if (on) m[path] = sig; else delete m[path];
  delete viewedAll[k]; viewedAll[k] = m; trimObj(viewedAll, 200); saveLS('omp-viewed', viewedAll);
  S.reviewVer++; S.lastSig = ''; update();
}
export function saveNote(form) {
  const ed = S.noteEdit, text = form.elements.note.value.trim();
  if (!ed) return;
  const list = notesAll[ed.parent] ||= [];
  if (ed.id) { const n = list.find(x => x.id === ed.id); if (n && text) n.text = text; else if (n) list.splice(list.indexOf(n), 1); }
  else if (text) list.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), path: ed.path, edit: ed.edit, side: ed.side, line: ed.line, text });
  if (!list.length) delete notesAll[ed.parent];
  trimObj(notesAll, 100); saveLS('omp-review-notes', notesAll);
  S.noteEdit = null; S.reviewVer++; S.lastSig = ''; update();
}
export async function requestChanges(parent) {
  const s = S.store?.sessions.find(x => 's:' + x.id === parent), notes = notesAll[parent] || [];
  const view = 'session:' + s?.id;
  if (!s || !notes.length || S.sending.has(view)) return;
  const live = ['running', 'queued'].includes(s.status);
  S.sending.set(view, {});
  try {
    await api(`/sessions/${encodeURIComponent(s.id)}/command?lean=1`, { type: live ? 'steer' : 'prompt', message: reviewMessage(notes, s.cwd) });
    delete notesAll[parent]; saveLS('omp-review-notes', notesAll); S.noteEdit = null; S.reviewVer++;
    toast(`Sent ${notes.length} ${notes.length === 1 ? 'comment' : 'comments'}${live ? ' as a steer' : ''}`);
    location.hash = '#/s/' + s.id; await refresh();
  } catch (e) { toast(e.message, 'err'); }
  finally { S.sending.delete(view); S.lastSig = ''; update(); }
}

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initReview() {
  // Review comment box: Ctrl/⌘+Enter saves, Escape discards.
  document.addEventListener('keydown', e => {
    const f = e.target.closest?.('[data-noteform]');
    if (!f) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveNote(f); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); S.noteEdit = null; S.lastSig = ''; update(); }
  }, true);
}

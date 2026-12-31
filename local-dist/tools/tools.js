import { $, esc, base, norm, ago } from '../core/format.js';

export function createTools({ S, api, toast, askConfirmation, current, SKEL_SET, main, route, setIfChanged, plain }) {
  // ---------- OMP command-line tools ----------
  S.tools = { catalog: null, jobs: [], tool: 'commit', action: '', values: {}, cwd: '', error: '', q: '' };
  function buildTools() {
    main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18v14H3ZM9 5v14"/></svg></button>
      <div class="title-block"><h1>OMP tools</h1><div class="meta"><span>Run OMP's command-line tools from here. Output appears below each form.</span></div></div></div>
      <div class="settings"><nav class="set-nav" id="toolNav"><input type="search" id="toolQ" class="nav-search" placeholder="Filter tools" aria-label="Filter tools" autocomplete="off" spellcheck="false" value="${esc(S.tools.q)}" hidden><div id="toolNavList" class="nav-list"></div></nav><div class="set-main"><div id="toolForm"><div class="working"><span class="spinner"></span> Loading tools…</div>${SKEL_SET(4)}</div><div id="toolJobs"></div></div></div>`;
    loadTools();
  }
  // revs=1: every job carries its revision. Polls then name the jobs held at theirs (have=<id>.<rev>,…): one unchanged comes
  // back as { id, rev, unchanged } instead of its output (up to 200 KB) again, and catalog=0 leaves out the tools. A job
  // without a rev (a run just started here, or an older companion's) is sent whole.
  async function loadTools() {
    try { const r = await api('/cli?revs=1'); S.tools.catalog = r.tools; S.tools.jobs = r.jobs; S.tools.error = ''; }
    catch (e) { S.tools.error = e.message; }
    if (current().kind === 'tools') renderTools();
  }
  async function refreshJobs() {
    const running = () => S.tools.jobs.filter(j => j.status === 'running').map(j => j.id).join();
    const was = running(), held = new Map(S.tools.jobs.map(j => [j.id, j]));
    const have = S.tools.jobs.filter(j => Number.isInteger(j.rev)).map(j => j.id + '.' + j.rev).join(',');
    try { S.tools.jobs = (await api('/cli?revs=1&catalog=0&have=' + have)).jobs.map(j => j.unchanged ? held.get(j.id) : j); } catch { return; }
    if (current().kind !== 'tools') return;
    renderToolJobs();
    if (running() !== was) renderToolNav();
  }
  // Jump to a tool with fields already filled (from a session's menu).
  function openTool(tool, action, values = {}, cwd = '') {
    Object.assign(S.tools, { tool, action, values, cwd });
    if (location.hash === '#/tools') { S.view = ''; route(); } else location.hash = '#/tools';
  }
  function toolFolders() {
    const seen = new Set(), out = [];
    for (const p of [S.tools.cwd, ...(S.store?.projects || []).map(p => p.path), ...S.native.map(n => n.cwd)]) if (p && !seen.has(norm(p))) { seen.add(norm(p)); out.push(p); }
    return out.slice(0, 40);
  }
  function toolField(f, v) {
    const id = 'tf-' + f.name, req = f.required ? ' required' : '', lbl = `${esc(f.label)}${f.flag ? ` <code class="muted">${esc(f.flag)}</code>` : ''}`;
    if (f.type === 'bool') return `<label class="check span2"><input type="checkbox" name="${esc(f.name)}" ${v ?? f.default ? 'checked' : ''}> ${lbl}</label>`;
    if (f.type === 'select') return `<label for="${id}">${lbl}<select id="${id}" name="${esc(f.name)}"${req}>${f.options.map(o => `<option value="${esc(o)}" ${(v ?? '') === o ? 'selected' : ''}>${esc(o.replace(/^--/, '') || '(default)')}</option>`).join('')}</select></label>`;
    if (f.type === 'session') return `<label for="${id}" class="span2">${lbl}<select id="${id}" name="${esc(f.name)}"${req}><option value="">Choose a saved session…</option>${S.native.map(n => `<option value="${esc(n.file)}" ${v === n.file ? 'selected' : ''}>${esc(n.title)} · ${esc(base(n.cwd))} · ${esc(ago(n.updatedAt))}</option>`).join('')}</select></label>`;
    if (f.type === 'textarea') return `<label for="${id}" class="span2">${lbl}<textarea id="${id}" name="${esc(f.name)}" rows="3" maxlength="${f.max || 500}"${req}>${esc(v || '')}</textarea></label>`;
    const type = f.type === 'int' ? `type="number" step="1"${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}` : 'type="text"';
    return `<label for="${id}">${lbl}<input id="${id}" ${type} name="${esc(f.name)}" value="${esc(v ?? '')}" placeholder="${esc(f.placeholder || (f.type === 'model' ? 'provider/model' : f.type === 'dir' ? 'Absolute folder path' : ''))}"${f.type === 'model' ? ' list="toolModels"' : ''} spellcheck="false" autocomplete="off"${req}></label>`;
  }
  function renderTools() {
    const T = S.tools, cat = T.catalog;
    if (!cat) { $('#toolForm').innerHTML = T.error ? `<div class="msg system err"><div class="bubble">${esc(T.error)}</div></div>` : ''; return; }
    if (T.tool === DISK) { renderToolNav(); $('#toolForm')._html = null; renderDisk(); renderToolJobs(); if (S.disk.data?.job) loadDisk(); return; }
    if (!cat[T.tool]) T.tool = Object.keys(cat)[0];
    const tool = cat[T.tool];
    if (!tool.actions[T.action]) T.action = Object.keys(tool.actions)[0];
    const a = tool.actions[T.action];
    renderToolNav();
    const folders = toolFolders();
    $('#toolForm').innerHTML = `<section class="set-group tool-pane"><h2>${esc(tool.title)}</h2><p class="set-desc">${esc(tool.description)}</p>
      ${Object.keys(tool.actions).length > 1 ? `<div class="tool-tabs" role="group" aria-label="Action">${Object.entries(tool.actions).map(([id, x]) => `<button type="button" class="${id === T.action ? 'on' : ''}" aria-pressed="${id === T.action}" data-toolaction="${esc(id)}">${esc(x.label)}</button>`).join('')}</div>` : ''}
      <form class="tool-form" data-toolform><datalist id="toolModels">${(S.models?.models || []).map(m => `<option value="${esc(m.selector)}">${esc(m.name)}</option>`).join('')}</datalist>
        ${a.cwd ? `<label class="span2" for="tf-cwd">Folder${a.cwd === 'required' ? '' : ' <span class="muted">(optional)</span>'}<input id="tf-cwd" name="__cwd" list="toolFolders" value="${esc(T.cwd)}" placeholder="Absolute folder path" spellcheck="false" autocomplete="off"${a.cwd === 'required' ? ' required' : ''}><datalist id="toolFolders">${folders.map(p => `<option value="${esc(p)}">`).join('')}</datalist></label>` : ''}
        ${a.fields.map(f => toolField(f, T.values[f.name])).join('')}
        <div class="tool-run span2"><code class="muted" title="Command">${esc(a.command)}</code><button class="btn primary" type="submit">Run</button></div>
      </form></section>`;
    renderToolJobs();
  }
  function renderToolJobs() {
    const el = $('#toolJobs');
    if (!el) return;
    const jobs = S.tools.jobs.filter(j => j.tool === S.tools.tool);
    const atEnd = new Map([...el.querySelectorAll('.tool-job[data-job]')].map(d => { const p = d.querySelector('.tool-out'); return [d.dataset.job, p.scrollHeight - p.scrollTop - p.clientHeight < 8]; }));
    setIfChanged(el, jobs.length ? `<section class="set-group"><h2>Recent runs</h2>${jobs.map(j => `<div class="tool-job ${esc(j.status)}" data-job="${esc(j.id)}"><div class="tool-job-head"><span class="dot ${j.status === 'running' ? 'running' : j.status === 'error' ? 'error' : 'done'}"></span><code title="${esc(j.cwd)}">${esc(j.command)}</code><span class="muted">${j.status === 'running' ? 'running…' : j.status === 'error' ? `failed${j.exitCode != null ? ' · exit ' + j.exitCode : ''}` : 'done'} · ${esc(ago(j.finishedAt || j.startedAt))}</span>${j.status === 'running' ? `<button class="btn sm danger" data-jobstop="${esc(j.id)}">Stop</button>` : `<button class="btn sm ghost" data-copy-text="${esc(plain(j.output || ''))}">Copy</button>`}</div><pre class="tool-out">${esc(plain(j.output || (j.status === 'running' ? 'Waiting for output…' : '')))}</pre></div>`).join('')}</section>` : '');
    // Follow running output only where the reader was already at the bottom (or the job is new).
    el.querySelectorAll('.tool-job.running').forEach(d => { if (atEnd.get(d.dataset.job) !== false) { const p = d.querySelector('.tool-out'); p.scrollTop = p.scrollHeight; } });
  }
  function renderToolNav() {
    const T = S.tools, running = id => T.jobs.filter(j => j.tool === id && j.status === 'running').length;
    const list = $('#toolNavList') || $('#toolNav'), q = $('#toolQ');
    if (!list) return;
    const all = [...Object.entries(T.catalog).map(([id, t]) => [id, t.title, running(id)]), [DISK, 'Disk space', S.disk.data?.job ? 1 : 0]];
    if (q) q.hidden = all.length < 8;
    const words = T.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const shown = words.length ? all.filter(([id, title]) => id === T.tool || words.every(w => (title + ' ' + id + ' ' + (T.catalog[id]?.description || '')).toLowerCase().includes(w))) : all;
    list.innerHTML = shown.map(([id, title, run]) => `<a href="#" data-tool="${esc(id)}" class="${id === T.tool ? 'on' : ''}" ${id === T.tool ? 'aria-current="page"' : ''}>${esc(title)}<span>${run ? '<i title="Running" aria-hidden="true">●</i><span class="sr-only">Running</span>' : ''}</span></a>`).join('') || '<p class="nav-empty">No tool matches.</p>';
  }
  function toolValues(form) {
    const a = S.tools.catalog[S.tools.tool].actions[S.tools.action], values = {};
    for (const f of a.fields) {
      const el = form.elements[f.name];
      if (!el) continue;
      if (f.type === 'bool') values[f.name] = el.checked;
      else if (f.type === 'int') { if (el.value.trim() !== '') values[f.name] = Number(el.value); }
      else if (el.value.trim() !== '') values[f.name] = el.value.trim();
    }
    return values;
  }
  async function runTool(form) {
    const T = S.tools, a = T.catalog[T.tool].actions[T.action];
    T.values = toolValues(form); T.cwd = form.elements.__cwd?.value.trim() || '';
    if (a.confirm && (!a.confirmIf || T.values[a.confirmIf]) && !await askConfirmation(a.confirm)) return;
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    try {
      const job = await api('/cli', { tool: T.tool, action: T.action, values: T.values, ...(a.cwd && T.cwd ? { cwd: T.cwd } : {}) });
      T.jobs = [job, ...T.jobs.filter(j => j.id !== job.id)];
      renderTools();
    } catch (e) { toast(e.message, 'err'); }
    finally { btn.disabled = false; }
  }

  // ---------- Tools › Disk space: isolated sessions' worktrees and everything else OMP keeps on disk ----------
  // The companion measures in the background (POST /storage/scan) and the pane polls GET /storage while a scan or cleanup
  // runs. Bulk removal preselects only safe worktrees: archived, hidden or done, nothing uncommitted, every commit merged.
  // The other data locations are shown only; OMP's own storage is cleaned with Tools › Storage cleanup (gc).
  const DISK = '__disk';
  // open: <details> the user opened or closed, by data-key. Kept here, not only in the DOM: a scan empties its lists until
  // they are measured again, so a group can vanish for a few polls and must come back as the user left it.
  S.disk = { data: null, error: '', sel: new Set(), scannedAt: null, loading: false, open: new Map() };
  let diskPoll;
  const fmtSize = n => n >= 1073741824 ? (n / 1073741824).toFixed(n >= 10737418240 ? 0 : 1) + ' GB' : n >= 1048576 ? Math.round(n / 1048576) + ' MB' : Math.round(n / 1024) + ' KB';
  const pollDisk = () => { clearTimeout(diskPoll); diskPoll = setTimeout(() => { if (current().kind === 'tools' && S.tools.tool === DISK) loadDisk(); }, 1000); };
  async function loadDisk() {
    clearTimeout(diskPoll); S.disk.loading = true;
    // One poll that fails (a busy PC, a dropped link) must not end the polling: the pane would show the job as running forever.
    try { setDisk(await api('/storage')); } catch (e) { S.disk.error = e.message; if (S.disk.data?.job && !e.auth) pollDisk(); }
    S.disk.loading = false;
    if (current().kind !== 'tools' || S.tools.tool !== DISK) return;
    renderDisk(); renderToolNav();
  }
  // What Remove and the checkboxes take: any worktree OMP is not working in and that could be read, safe or not.
  const removable = r => !r.busy && !r.error;
  function setDisk(d) {
    const D = S.disk, was = D.data?.job;
    D.data = d; D.error = '';
    // A new scan resets the selection to its safe worktrees.
    if (d.scannedAt !== D.scannedAt) { D.scannedAt = d.scannedAt; D.sel = new Set(d.worktrees.filter(r => r.safe).map(r => r.id)); }
    for (const id of D.sel) if (!d.worktrees.some(r => r.id === id && removable(r))) D.sel.delete(id);
    clearTimeout(diskPoll);
    if (d.job) pollDisk();
    else if (was && was.kind !== 'scan') { const o = diskOutcome(was.kind, d.results); toast(o.text, o.failed.length ? 'err' : undefined); }
  }
  async function diskStart(path, body) {
    try { setDisk(await api('/storage/' + path, body)); } catch (e) { toast(e.message, 'err'); }
    renderDisk(); renderToolNav();
  }
  const diskState = r => r.error ? `<span class="err">${esc(r.error)}</span>` : [
    r.mode === 'copy' ? 'folder copy' : '', r.busy ? '<b>working</b>' : esc(r.status), r.archived ? 'archived' : '', r.hidden ? 'hidden' : '',
    r.problem ? `<span class="err">${esc(r.problem)}</span>` : '',
    !r.exists ? 'folder missing' : r.dirty == null ? '' : r.mode === 'copy' ? r.dirty ? `<span class="err">${r.dirty} not applied to the folder${r.conflicts ? `, ${r.conflicts} conflicting` : ''}</span>` : 'nothing to apply' : r.dirty ? `<span class="err">${r.dirty} uncommitted</span>` : 'clean',
    r.ahead == null ? '' : r.ahead ? `<span class="err">${r.ahead} ${r.ahead === 1 ? 'commit' : 'commits'} not in ${esc(r.base)}</span>` : r.base ? `merged into ${esc(r.base)}` : '<span class="err">project folder not on a branch</span>',
  ].filter(Boolean).join(' · ');
  const diskCount = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // Why Remove all archived keeps a scanned worktree that is not safe: OMP works in it, it could not be read, or removing
  // it would lose work (lost: one phrase per kind of work, from the companion). force: Remove anyway can take it.
  const keepReason = r => r.busy ? 'OMP is working in it' : r.error ? r.error : r.lost?.length ? 'would lose ' + r.lost.join(' and ') : r.problem || 'not safe to remove';
  // The last removal or cleanup, as one line: what went and what it freed (null freed: never measured), what was kept
  // because removing it would lose work (skipped), and what failed. Shared by the toast and the results box.
  function diskOutcome(kind, results) {
    const ok = results.filter(r => r.ok), kept = results.filter(r => r.skipped), failed = results.filter(r => !r.ok && !r.skipped);
    const measured = ok.filter(r => r.freed != null), unmeasured = ok.length - measured.length;
    const noun = results.every(r => r.orphan) ? ['folder', 'folders'] : ['worktree', 'worktrees'];
    const head = ok.length ? `${kind === 'clean' ? 'Cleaned' : 'Removed'} ${diskCount(ok.length, ...noun)}${measured.length ? ` · freed ${fmtSize(measured.reduce((n, r) => n + r.freed, 0))}` : ''}${unmeasured ? ` (${unmeasured} not measured)` : ''}` : `Nothing ${kind === 'clean' ? 'cleaned' : 'removed'}`;
    const text = [head, kept.length ? `${kept.length} kept: removing ${kept.length === 1 ? 'it' : 'them'} would lose work` : '', failed.length ? `${failed.length} failed` : ''].filter(Boolean).join(' · ');
    return { ok, kept, failed, text };
  }
  // One worktree or folder that was kept or could not go, with why and what to do next: open its session (to merge,
  // apply or commit the work), or Remove anyway, whose confirm says exactly what is lost. The title is its own line, so a
  // long or cut-off title never runs into the reason.
  const diskItem = ({ key, title, orphan, why, bytes, force }, off) => `<li><span class="disk-item-title">${orphan ? `<code>${esc(title || key)}</code>` : `<a href="#/s/${encodeURIComponent(key)}">${esc(title || key)}</a>`}</span>
    <span class="disk-item-why">${esc(why)}${bytes != null ? ` · ${fmtSize(bytes)}` : ''}</span>${orphan && !force ? '' : `<span class="disk-item-acts">${orphan ? '' : `<a class="btn sm ghost" href="#/s/${encodeURIComponent(key)}">Open session</a>`}${force ? `<button class="btn sm danger" data-disk="removeAnyway" data-key="${esc(key)}"${off}>Remove anyway…</button>` : ''}</span>`}</li>`;
  function renderDisk() {
    const el = $('#toolForm'), D = S.disk, d = D.data;
    if (!el) return;
    if (!d) { if (!D.loading && !D.error) loadDisk(); setIfChanged(el, D.error ? `<div class="msg system err"><div class="bubble">${esc(D.error)}</div></div>` : '<div class="working"><span class="spinner"></span> Loading…</div>'); return; }
    const job = d.job, off = job ? ' disabled' : '', rows = [...d.worktrees].sort((a, b) => b.bytes - a.bytes), orphans = [...d.orphans].sort((a, b) => b.bytes - a.bytes), locations = d.locations || [];
    const sum = (list, f) => list.reduce((n, r) => n + (f(r) || 0), 0), all = [...rows, ...orphans];
    const sel = rows.filter(r => D.sel.has(r.id)), safe = rows.filter(r => r.safe);
    // Remove all archived takes the safe archived worktrees plus archived ones the last scan has no row for (the companion
    // checks those when removing); the rest are kept, and listed with why before anything is clicked.
    const archived = rows.filter(r => r.archived), archGo = archived.filter(r => r.safe), archKeep = archived.filter(r => !r.safe), unscanned = d.unscanned || [];
    const archN = archGo.length + unscanned.length, out = !job && d.results.length ? diskOutcome(d.resultsOf, d.results) : null, count = diskCount;
    const keptRow = r => diskItem({ key: r.id, title: r.title, why: keepReason(r), bytes: r.bytes, force: !r.busy && !r.error && !!r.lost?.length }, off);
    const keptResult = r => diskItem({ key: r.key, title: r.title, orphan: r.orphan, why: 'Would lose ' + r.lost.join(' and '), bytes: r.bytes, force: true }, off);
    const failedResult = r => diskItem({ key: r.key, title: r.title, orphan: r.orphan, why: r.error }, off);
    const keepWhy = [[archKeep.filter(r => !r.busy && !r.error && r.lost?.length).length, 'would lose work'], [archKeep.filter(r => r.busy).length, 'in use'], [archKeep.filter(r => !r.busy && r.error).length, 'unreadable']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(', ');
    // A collapsible block: open as the user left it (S.disk.open, set by the toggle listener), else open by default.
    const group = (key, open, sum, body) => `<details class="disk-group" data-key="disk:${esc(key)}" data-def="${open ? 1 : 0}"${(D.open.get('disk:' + key) ?? open) ? ' open' : ''}><summary>${sum}</summary>${body}</details>`;
    const linkedTitle = r => r.linked ? ` title="${fmtSize(r.linked)} of it is hardlinked from elsewhere and is not freed"` : '';
    const byProject = [...rows.reduce((m, r) => m.set(r.project || 'No project', [...(m.get(r.project || 'No project') || []), r]), new Map())].sort((a, b) => sum(b[1], r => r.bytes) - sum(a[1], r => r.bytes));
    const worktreeRow = r => `<tr><td><input type="checkbox" data-disksel="${esc(r.id)}" aria-label="Select ${esc(r.title)}"${D.sel.has(r.id) ? ' checked' : ''}${removable(r) && !job ? '' : ' disabled'}></td>
          <td><a href="#/s/${encodeURIComponent(r.id)}">${esc(r.title || r.id)}</a><div class="muted">${r.mode === 'copy' ? `<span class="tag" title="${esc('Copy of ' + (r.copyOf || 'the project folder'))}">folder copy</span> ` : ''}<code>${esc(r.branch)}</code></div></td>
          <td>${diskState(r)}</td><td class="num"${linkedTitle(r)}>${fmtSize(r.bytes)}</td><td class="num">${r.tracked == null ? '' : fmtSize(r.bytes - r.tracked)}</td>
          <td class="num"><button class="btn sm ghost" data-disk="clean" data-id="${esc(r.id)}"${off || (r.busy || !r.exists || r.error || r.mode === 'copy' ? ' disabled' : '')} title="${r.mode === 'copy' ? 'A folder copy is made without build output; remove it instead' : 'Delete only files .gitignore matches; keep the worktree and branch'}">Clean build output</button> <button class="btn sm danger" data-disk="remove" data-id="${esc(r.id)}"${off || (r.busy || r.error ? ' disabled' : '')}>Remove</button></td></tr>`;
    const locGroups = [['companion', 'Companion data'], ['omp', 'OMP']].map(([g, name]) => [g, name, locations.filter(l => l.group === g)]).filter(x => x[2].length);
    // A clearable location (PDF attachments) gets its own Clear button.
    const locRow = l => `<tr><td>${esc(l.label)}${l.cap ? `<div class="muted">capped at ${fmtSize(l.cap)}</div>` : ''}${l.clearable && !l.missing && l.bytes ? ` <button class="btn sm ghost" data-disk="clearAttachments"${off} title="Delete every stored PDF; messages keep their chips, but the files can no longer be opened">Clear</button>` : ''}</td><td><code>${esc(l.path)}</code></td><td class="num"${linkedTitle(l)}>${l.missing ? '<span class="muted">not present</span>' : fmtSize(l.bytes)}</td></tr>`;
    const total = sum(locations, l => l.bytes);
    setIfChanged(el, `<section class="set-group tool-pane"><h2>Disk space</h2>
      <p class="set-desc">Each isolated session works in its own Git worktree: a full checkout of the project plus whatever was installed or built in it (node_modules, target/…). A session in a folder without Git works in a folder copy instead (made without node_modules and build output); its changes not yet applied to the folder are counted as unapplied. Archiving or finishing a session keeps that folder, so they pile up. Measure them here, then remove the ones you are done with, or delete only their ignored build output. Measuring also sizes everything else the companion and OMP keep on disk.</p>
      <div class="disk-acts"><button class="btn sm primary" data-disk="scan"${off}>${d.scannedAt ? 'Measure again' : 'Measure worktrees'}</button>
        <span class="muted">${job ? `<span class="spinner"></span> ${job.kind === 'scan' ? 'Measuring' : job.kind === 'clean' ? 'Cleaning' : 'Removing'} ${job.done} of ${job.total}…` : d.scannedAt ? `Measured ${esc(ago(d.scannedAt))}` : 'Not measured yet: walking big worktrees can take a few minutes.'}</span></div>
      ${d.error ? `<div class="msg system err"><div class="bubble">${esc(d.error)}</div></div>` : ''}
      ${out ? `<div class="disk-outcome${out.failed.length ? ' err' : out.ok.length ? '' : ' warn'}" role="status"><p><b>${esc(out.text)}.</b></p>
        ${out.kept.length ? `<p class="muted">${out.kept.length === 1 ? 'This one has' : 'These have'} work that is not in the project yet. Open the session to merge, apply or commit what you want to keep, then remove it, or remove it anyway.</p><ul class="disk-items">${out.kept.map(keptResult).join('')}</ul>` : ''}
        ${out.failed.length ? `<ul class="disk-items err">${out.failed.map(failedResult).join('')}</ul>` : ''}</div>` : ''}
      ${all.length || locations.length ? group('overview', true, `Overview <span class="muted">${fmtSize(locations.length ? total : sum(all, r => r.bytes))}</span>`, `<div class="spend-cards">${locations.length ? `<div title="Every location under All OMP data${sum(locations, l => l.linked) ? `; ${fmtSize(sum(locations, l => l.linked))} of it is hardlinked from elsewhere` : ''}"><span>All OMP data</span><b>${fmtSize(total)}</b></div>` : ''}
        <div><span>${count(all.length, 'worktree folder', 'worktree folders')}</span><b>${fmtSize(sum(all, r => r.bytes))}</b></div>
        <div><span>Build output and untracked files</span><b>${fmtSize(sum(all, r => r.bytes - (r.tracked ?? 0)))}</b></div>
        <div title="Hardlinked files are not counted: removing one copy frees nothing"><span>Safe to remove (${safe.length})</span><b>${fmtSize(sum(safe, r => r.bytes - (r.linked || 0)))}</b></div></div>`) : ''}
      </section>
      ${locations.length ? `<section class="set-group">${group('data', true, `<h2>All OMP data</h2> <span class="muted">${count(locations.length, 'location', 'locations')} · ${fmtSize(total)}</span>`, `<p class="set-desc">Shown only. Session worktrees are removed below; OMP's own session store and blobs are cleaned with <a href="#" data-tool="gc">Storage cleanup (gc)</a>. Deleting these folders by hand can break running sessions.</p>
        ${locGroups.map(([g, name, list]) => group('data:' + g, true, `${esc(name)} <span class="muted">${fmtSize(sum(list, l => l.bytes))}</span>`, `<div class="md"><div class="table-wrap"><table><thead><tr><th>Location</th><th>Path</th><th class="num">Size</th></tr></thead><tbody>${[...list].sort((a, b) => b.bytes - a.bytes).map(locRow).join('')}</tbody></table></div></div>`)).join('')}`)}</section>` : ''}
      ${rows.length ? `<section class="set-group">${group('worktrees', true, `<h2>Session worktrees and folder copies</h2> <span class="muted">${count(rows.length, 'folder', 'folders')} · ${fmtSize(sum(rows, r => r.bytes))}</span>`, `
        <div class="disk-acts"><button class="btn sm danger" data-disk="removeSelected"${off || (sel.length ? '' : ' disabled')}>Remove selected (${sel.length}, ${fmtSize(sum(sel, r => r.bytes))})</button><button class="btn sm danger" data-disk="removeArchived"${off || (archN ? '' : ' disabled')}${archN ? '' : ` title="${archived.length ? 'Every archived worktree is kept; see the list below' : 'No archived session has a worktree'}"`}>Remove all archived (${archN}, ${fmtSize(sum(archGo, r => r.bytes))}${unscanned.length ? ' + unmeasured' : ''})</button><span class="muted">Measuring selects the safe worktrees: archived, hidden or done, with nothing uncommitted and every commit already in the project's branch (a folder copy: every change applied to the folder). You can select others too, except ones OMP is working in; removing them first says what would be lost. Remove all archived removes only the safe archived ones and keeps the rest.${unscanned.length ? ` ${count(unscanned.length, 'archived session is', 'archived sessions are')} not measured yet; ${unscanned.length === 1 ? 'it is' : 'they are'} checked when removing and kept if removing would lose work.` : ''}</span></div>
        ${archKeep.length && !out?.kept.length ? group('kept', archKeep.length <= 3, `${count(archKeep.length, 'archived worktree', 'archived worktrees')} kept by Remove all archived <span class="muted">${esc(keepWhy)}</span>`, `<ul class="disk-items">${archKeep.map(keptRow).join('')}</ul>`) : ''}
        ${byProject.map(([name, list]) => group('project:' + name, list.some(r => r.safe || r.archived), `${esc(name)} <span class="muted">${count(list.length, 'worktree', 'worktrees')} · ${fmtSize(sum(list, r => r.bytes))}</span>`, `<div class="md"><div class="table-wrap"><table><thead><tr><th></th><th>Session</th><th>State</th><th class="num">Size</th><th class="num">Build output</th><th></th></tr></thead><tbody>
        ${list.map(worktreeRow).join('')}
        </tbody></table></div></div>`)).join('')}`)}</section>` : ''}
      ${orphans.length ? `<section class="set-group">${group('orphans', true, `<h2>Orphaned folders</h2> <span class="muted">${count(orphans.length, 'folder', 'folders')} · ${fmtSize(sum(orphans, o => o.bytes))}</span>`, `<p class="set-desc">Worktree folders no session uses: left behind when Windows held a folder during removal, or by a session that is gone. Removing one also prunes Git's record of it; its branch stays.</p>
        <div class="md"><div class="table-wrap"><table><thead><tr><th>Folder</th><th>State</th><th class="num">Size</th><th></th></tr></thead><tbody>
        ${orphans.map(o => `<tr><td><code>${esc(o.dir)}</code></td><td>${o.kind === 'removed' ? `worktree of ${esc(o.title || o.sessionId)}, already removed` : 'no session'}${o.branch ? ` · <code>${esc(o.branch)}</code>` : ''}${o.dirty ? ` · <span class="err">${o.dirty} uncommitted</span>` : ''}${o.root ? '' : ' · not part of a repository'}</td><td class="num">${fmtSize(o.bytes)}</td>
          <td class="num"><button class="btn sm danger" data-disk="removeOrphan" data-dir="${esc(o.dir)}"${off}>Remove</button></td></tr>`).join('')}
        </tbody></table></div></div>`)}</section>` : ''}`);
  }
  async function diskAct(btn) {
    const d = S.disk.data, act = btn.dataset.disk, r = d?.worktrees.find(x => x.id === btn.dataset.id);
    if (act === 'scan') return diskStart('scan', {});
    if (act === 'clearAttachments') {
      const l = d?.locations?.find(x => x.key === 'data:attachments');
      if (!await askConfirmation(`Delete every stored PDF and video attachment${l?.bytes ? ` (${fmtSize(l.bytes)})` : ''}?\n\nMessages keep their PDF chips and video lines, but the files can no longer be opened, and OMP can no longer read them when a message is retried. Attachments waiting in a queued message are kept.`)) return;
      return api('/storage/clear-attachments', {}).then(r => { setDisk(r); toast(`Cleared ${r.cleared.count} ${r.cleared.count === 1 ? 'attachment' : 'attachments'} · freed ${fmtSize(r.cleared.freed)}`); renderDisk(); renderToolNav(); }, e => toast(e.message, 'err'));
    }
    if (act === 'removeSelected') {
      const sel = d.worktrees.filter(x => S.disk.sel.has(x.id)), one = sel.length === 1, lossy = sel.filter(x => x.lost?.length);
      const losses = lossy.slice(0, 8).map(x => `• ${x.title || x.id}: ${x.lost.join(' and ')}`).concat(lossy.length > 8 ? [`• and ${lossy.length - 8} more`] : []);
      if (!sel.length || !await askConfirmation(`Remove ${diskCount(sel.length, 'worktree', 'worktrees')} (${fmtSize(sel.reduce((n, x) => n + x.bytes, 0))}) and ${one ? 'its omp-web/ branch' : 'their omp-web/ branches'}?\n\n${lossy.length ? `This loses work in ${lossy.length} of ${sel.length}; commits survive only if they were pushed somewhere else:\n${losses.join('\n')}` : `${one ? 'It has' : 'Each has'} nothing uncommitted and every commit is already in its project's branch.`}\n\n${one ? 'The session leaves the panel; its transcript stays' : 'The sessions leave the panel; their transcripts stay'} in OMP history.`)) return;
      // Confirms only the ones whose loss was shown: one that changed since the measure is kept and reported.
      return diskStart('remove', { sessions: sel.map(x => x.id), ...(lossy.length ? { confirm: lossy.map(x => x.id) } : {}) });
    }
    if (act === 'removeArchived') {
      const arch = d.worktrees.filter(x => x.archived), go = arch.filter(x => x.safe), keep = arch.filter(x => !x.safe), un = d.unscanned || [], n = go.length + un.length;
      const kept = keep.slice(0, 8).map(x => `• ${x.title || x.id}: ${keepReason(x)}`).concat(keep.length > 8 ? [`• and ${keep.length - 8} more`] : []);
      if (!n || !await askConfirmation(`Remove ${diskCount(n, 'archived worktree', 'archived worktrees')}${go.length ? ` (${fmtSize(go.reduce((s, x) => s + x.bytes, 0))}${un.length ? ' + unmeasured' : ''})` : ''} and ${n === 1 ? 'its omp-web/ branch' : 'their omp-web/ branches'}?\n\n${go.length ? `${go.length === 1 ? 'It has' : `${go.length === n ? 'Each has' : `${go.length} of them have`}`} nothing uncommitted and every commit already in its project's branch.` : ''}${un.length ? ` ${diskCount(un.length, 'archived session was', 'archived sessions were')} archived since the last measure: each is checked first and kept if removing it would lose work.` : ''}${keep.length ? `\n\nKept (${keep.length}):\n${kept.join('\n')}` : ''}\n\n${n === 1 ? 'The session leaves the panel; its transcript stays' : 'The sessions leave the panel; their transcripts stay'} in OMP history.`)) return;
      return diskStart('remove', { archived: true });
    }
    if (act === 'removeAnyway') {
      // From a kept result (fresh from the removal) or a kept scan row: what removing it anyway loses, said exactly.
      const key = btn.dataset.key, x = d.results.find(y => y.skipped && y.key === key), row = d.worktrees.find(y => y.id === key);
      const lost = x?.lost || row?.lost || [], orphan = !!x?.orphan, copy = x ? !!x.copy : row?.mode === 'copy', branch = x?.branch || row?.branch, bytes = x?.bytes ?? row?.bytes;
      if (!lost.length) return;
      const size = bytes != null ? ` (${fmtSize(bytes)})` : '';
      if (!await askConfirmation(orphan ? `Delete the folder ${key}${size} anyway?\n\nThis loses ${lost.join(' and ')}. Its branch stays.` : `Remove ${x?.title || row?.title || key} anyway?\n\nThis deletes ${copy ? `its folder copy${size}` : `its worktree folder${size} and branch ${branch}`} and loses ${lost.join(' and ')}.${copy ? ' The project folder is not touched.' : ' Commits survive only if they were pushed somewhere else.'}\n\nThe session leaves the panel; its transcript stays in OMP history.`)) return;
      return diskStart('remove', orphan ? { orphans: [key], confirm: true } : { sessions: [key], confirm: true });
    }
    if (act === 'remove' && r) {
      const loses = r.dirty || r.ahead || !r.base || r.problem;
      if (!await askConfirmation(`Delete the worktree folder (${fmtSize(r.bytes)}) and branch ${r.branch}?${r.ahead ? `\n\n${r.ahead} ${r.ahead === 1 ? 'commit is' : 'commits are'} not in ${r.base} and will be lost unless pushed.` : ''}${r.problem ? `\n\n${r.problem} Any commits not in the project branch and any uncommitted changes in it will be lost.` : r.base ? '' : '\n\nThe project folder is not on a branch, so whether its commits were merged is unknown; they will be lost unless pushed.'}${r.dirty ? `\n\n${r.dirty} uncommitted ${r.dirty === 1 ? 'change' : 'changes'} will be lost.` : ''}\n\nThe session leaves the panel; its transcript stays in OMP history.`)) return;
      return diskStart('remove', { sessions: [r.id], confirm: !!loses });
    }
    if (act === 'clean' && r) {
      if (!await askConfirmation(`Delete every file .gitignore matches in this worktree (${fmtSize(r.bytes - (r.tracked ?? 0))} of build output and untracked files): dependencies and build output, but also ignored local files such as .env?\n\nTracked files, untracked work, the folder and branch ${r.branch} stay. Rebuilding there reinstalls what it needs.`)) return;
      return diskStart('clean', { sessions: [r.id] });
    }
    if (act === 'removeOrphan') {
      const o = d.orphans.find(x => x.dir === btn.dataset.dir);
      if (!o || !await askConfirmation(`Delete the folder ${o.dir} (${fmtSize(o.bytes)})?${o.dirty ? `\n\n${o.dirty} uncommitted ${o.dirty === 1 ? 'change' : 'changes'} in it will be lost.` : ''}${o.branch ? `\n\nBranch ${o.branch} stays.` : ''}`)) return;
      return diskStart('remove', { orphans: [o.dir], confirm: !!o.dirty });
    }
  }

  return { buildTools, refreshJobs, openTool, renderTools, renderToolNav, runTool, fmtSize, renderDisk, diskAct };
}

// Session actions shared by all four engines. Every operation names the session
// that opened the dialog, even if a later event switches views.
export function createCrossEngineUI({ $, esc, S, api, modal, closeModal, askConfirmation, toast, current, refresh, openItem }) {
 const engines = () => S.store?.engines || [];
 const label = id => engines().find(x => x.id === id)?.name || id;
 const menu = s => !engines().length || S.role === 'read' ? '' : `
   <details class="menu-group" data-key="mg:engines"><summary>Other engines</summary>
    <button data-cross="compare">Compare engines…</button>
    <button data-cross="review">Read-only review…</button>
    <button data-cross="quota">Quota transfer${s.quotaPending ? ' · Approval needed' : s.quotaHandoff ? ' · ' + esc(label(s.quotaHandoff.engine)) : ''}…</button>
   </details>`;
 const button = (action, title, key = '') => `<button class="btn sm" type="button" data-cross="${action}" data-id="${esc(key)}">${esc(title)}</button>`;
 const picker = (s, selected, off) => `<label>Engine<select name="engine">${off ? '<option value="">Off</option>' : ''}${engines().filter(e => e.id !== (s.engine || 'omp')).map(e => `<option value="${esc(e.id)}" ${selected === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>`;
 const page = (d, html) => { if (d?.isConnected) $('.modal-body', d).innerHTML = html; };
 const delay = (d, fn) => setTimeout(() => { if (d.isConnected) void fn().catch(e => toast(e.message, 'err')); }, 2500);

 function compareForm() {
  return `<p>Each engine gets a separate folder and the same task. Git worktrees start from the project commit. Each engine uses its own sign-in and may incur charges.</p>
    <fieldset><legend>Choose at least two engines</legend>${engines().map(e => `<label class="check"><input type="checkbox" value="${esc(e.id)}" name="compareEngine"> ${esc(e.name)}</label>`).join('')}</fieldset>
    <label>Task<textarea rows="5" name="task" required placeholder="What should each engine do?"></textarea></label>
    <div class="question-actions">${button('run', 'Start comparison')}</div>`;
 }
 function comparison(data) {
  if (!data.entries.length) return compareForm();
  const cards = data.entries.map(x => {
   const selected = data.winner === x.id && x.id;
   const state = x.removed ? 'Removed' : x.status;
   const cost = typeof x.cost === 'number' ? '$' + x.cost.toFixed(4) : 'Cost not reported';
   return `<section><h3>${esc(label(x.engine))}${selected ? ' · Selected' : ''}</h3>
    <p class="muted">${esc(state)} · ${Math.round(x.elapsedMs / 1000)} s · ${cost}</p>
    ${x.error ? `<p role="alert">${esc(x.error)}</p>` : ''}
    ${x.removed ? '' : `<div class="question-actions">${button('open', 'Open', x.id)}${!data.winner ? button('choose', 'Keep this result', x.id) : ''}</div>`}
    ${x.files.map(f => `<details open><summary>${esc(f.path)}</summary><pre>${esc(f.diff)}</pre></details>`).join('') || (x.removed ? '' : '<p class="muted">No changes yet</p>')}
   </section>`;
  }).join('');
  const others = data.entries.some(e => e.id !== data.winner && !e.removed);
  return `<div class="compare-grid">${cards}</div><div class="question-actions">${button('reload', 'Refresh changes')}
   ${data.winner && others ? button('cleanup', 'Delete other folders…', data.winner) : !others ? button('again', 'New comparison') : ''}</div>`;
 }
 async function compare(d, data) {
  data ||= await api('/compare?session=' + encodeURIComponent(d._session));
  if (!d.isConnected) return;
  page(d, comparison(data));
  if (data.entries.some(x => !x.removed && ['running','queued','Copying'].includes(x.status))) {
   const version = d._version;
   delay(d, async () => {
    if (d._version !== version || d._busy) return;
    const next = await api('/compare?session=' + encodeURIComponent(d._session));
    if (d._version !== version || d._busy || !d.isConnected) return;
    const grid = $('.compare-grid', d), scroll = grid?.scrollLeft || 0;
    const focus = document.activeElement;
    if (grid?.contains(focus) || grid?.querySelector('details:not([open])')) return;
    await compare(d, next);
    const updated = $('.compare-grid', d);
    if (updated) updated.scrollLeft = scroll;
   });
  }
 }
 async function review(d, s, data) {
  data ||= await api('/review?session=' + encodeURIComponent(d._session));
  if (!d.isConnected) return;
  const running = data.status === 'running';
  const text = data.text ? `<pre>${esc(data.text)}</pre>` : '';
  page(d, `<p>Share the working diff with another engine. It runs outside your project with write access denied. Its own usage charges may apply.</p>
    ${data.error ? `<p role="alert">${esc(data.error)}</p>` : ''}
    ${text}${running ? `<div class="working"><span class="spinner"></span> Reviewing with ${esc(label(data.engine))}…</div>` :
    `${picker(s, data.engine, false)}<div class="question-actions">${button('runReview', 'Run review')}${data.status === 'done' ? button('changes', 'Request changes', data.id) : data.status === 'sent' ? '<span>Changes requested</span>' : ''}</div>`}`);
  if (running) delay(d, () => review(d, s));
 }
 function quota(s) {
  const pending = s.quotaPending;
  return `${pending ? `<p>The task moved to ${esc(label(pending.engine))}. No message has been sent. Continuing can incur charges.</p>${button('approve', 'Approve charges and continue', pending.engine)}<hr>` : ''}
   <p>Transfer once when this engine reports an exhausted quota. The selected engine gets recent chat context in this folder. The transfer is visible in the conversation.</p>
   ${picker(s, s.quotaHandoff?.engine, true)}
   <label class="check"><input type="checkbox" name="allowMetered" ${s.quotaHandoff?.allowMetered ? 'checked' : ''}> Allow possible usage charges in advance</label>
   <p class="muted">Leave unchecked to pause for approval before the first message. Spending limits still apply.</p>
   <div class="question-actions">${button('save', 'Save transfer setting')}</div>`;
 }
 async function run(b) {
  const action = b.dataset.cross, id = b.dataset.id;
  const d = b.closest('#modal'), session = d?._session || current().id, s = S.store?.sessions.find(x => x.id === session);
  if (!s) return;
  if (!d) {
   const title = { compare: 'Compare engines', review: 'Read-only review', quota: 'Quota transfer' }[action];
   const dialog = modal(title, action === 'quota' ? quota(s) : '<div class="working"><span class="spinner"></span> Loading…</div>');
   if (!dialog) return;
   dialog._session = session; dialog._version = 0; dialog._lastId = s.quotaPending?.lastId;
   dialog.classList.add('cross-engine');
   if (action === 'compare') { dialog.classList.add('compare'); await compare(dialog); }
   if (action === 'review') await review(dialog, s);
   return;
  }
  if (d._busy) return;
  d._busy = true; ++d._version;
  b.disabled = true;
  try {
   const post = (path, values) => api(path, { session, ...values }, { timeout: 180000 });
   if (action === 'open') { closeModal(); openItem('s:' + id); return; }
   if (action === 'again') { page(d, compareForm()); return; }
   if (action === 'reload') return await compare(d);
   if (action === 'run') {
    const engines = [...d.querySelectorAll('input[name=compareEngine]:checked')].map(el => el.value);
    const task = $('textarea', d).value.trim();
    if (!task || engines.length < 2) return toast('Enter a task and select at least two engines.', 'err');
    b.textContent = 'Preparing folders…';
    await compare(d, await post('/compare', { task, engines }));
   }
   if (action === 'choose' || action === 'cleanup') {
    const cleanup = action === 'cleanup';
    if (cleanup && !await askConfirmation('Delete the other isolated folders, their branches and all changes in them? The selected result stays in its folder.', 'Delete others')) return;
    await compare(d, await post('/compare/choose', { winner: id, cleanup }));
   }
   if (action === 'runReview') await review(d, s, await post('/review', { engine: $('select', d).value }));
   if (action === 'changes') await review(d, s, await post('/review/changes', { reviewId: id }));
   if (action === 'save' || action === 'approve') {
    const engine = action === 'approve' ? id : $('select', d).value;
    const allowMetered = !!engine && $('input[name=allowMetered]', d).checked;
    if (action === 'save' && allowMetered && !await askConfirmation('Allow ' + label(engine) + ' to continue automatically, even if it bills for usage?', 'Allow charges')) return;
    await post('/quota-handoff', { engine, allowMetered, approve: action === 'approve', lastId: d._lastId });
    if (d.isConnected) closeModal();
    toast(action === 'approve' ? 'Transfer approved' : 'Transfer setting saved');
   }
   await refresh();
  } finally {
   d._busy = false; b.disabled = false;
   if (action === 'run') b.textContent = 'Start comparison';
  }
 }
 function actions(e) {
  const button = e.target.closest?.('[data-cross]');
  if (!button) return false;
  void run(button).catch(e => toast(e.message, 'err'));
  return true;
 }
 return { menu, actions };
}

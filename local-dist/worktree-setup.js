// Project setup and pull requests use the same dialogs as Finish worktree.
export function worktreeTools({ $, S, esc, toast, modal, closeModal, askConfirmation, api, refresh }) {
  const request = (route, body) => api('/worktree/' + route, body, { timeout: 180000 });
  const setupButton = path => ` <button class="btn sm" type="button" data-setup-path="${esc(path)}">Worktree setup…</button>`;
  const sessionButton = (id, action, label) => `<button type="button" class="btn sm" data-setup-session="${esc(id)}" data-setup-action="${action}">${esc(label)}</button>`;
  const summary = pr => {
    const checks = pr.checks || [];
    const passed = checks.filter(c => c.status === 'SUCCESS').length;
    return [pr.state, pr.reviewDecision?.replaceAll('_',' '), checks.length && `${passed}/${checks.length} checks passed`].filter(Boolean).join(' · ');
  };

  function banner(s) {
    if (!s || S.role === 'read') return '';
    const { setup, pr } = s, out = [];
    if (setup) {
      const ports = setup.portStart ? ` · Ports ${setup.portStart}–${setup.portEnd}` : '';
      const detail = setup.status === 'failed' ? setup.error : ({ ready: 'Setup complete', skipped: 'Setup skipped' }[setup.status] || 'Setting up the worktree…');
      out.push(`<div class="extra-link"><span class="grow">${esc(detail)}${ports}</span>${sessionButton(s.id, 'status', 'Setup details')}</div>`);
    }
    if (pr?.number) out.push(`<div class="extra-link"><span class="grow">PR #${Number(pr.number)} · ${esc(summary(pr))}</span>${sessionButton(s.id, 'review', 'Review checks')}</div>`);
    return out.join('');
  }

  async function configure(path) {
    const config = await request('setup', { path });
    const hint = config.source === 'repository' ? 'Suggested by .omp-worktree.json. Review the command and files before approving them.' : config.warning || 'Only new worktrees for this project will use these settings.';
    const number = (key, label) => `<label>${label}<input type="number" min="0" max="65535" step="1" name="${key}" value="${Number(config[key]) || 0}" required></label>`;
    const el = modal('Worktree setup', `<form class="wt-setup"><p class="muted">${esc(path)}</p><p>${esc(hint)}</p>
      <label>Setup command<textarea rows="3" name="command" spellcheck="false" maxlength="8192" placeholder="npm ci">${esc(config.command)}</textarea></label>
      <label>Ignored files to copy, one relative path per line<textarea rows="3" name="files" spellcheck="false" placeholder=".env">${esc(config.files.join('\n'))}</textarea></label>
      <div class="wt-ports">${number('portStart','First port')}${number('portEnd','Last port')}${number('ports','Per worktree')}</div>
      <p class="muted">Set all three to zero to disable ports. The setup command and session host get PORT, OMP_PORT_START and OMP_PORT_END.</p>
      <button class="btn primary">Review and save…</button></form>`);
    el?.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.currentTarget.elements;
      const command = f.command.value.trim(), files = f.files.value.split('\n').map(x => x.trim()).filter(Boolean);
      const proposed = { path, command, files, portStart: +f.portStart.value, portEnd: +f.portEnd.value, ports: +f.ports.value };
      if (!await askConfirmation(`Approve this setup for future worktrees of ${path}?\n\nCommand\n${command || 'None'}\n\nFiles to copy\n${files.join('\n') || 'None'}`, 'Approve and save')) return;
      try {
        await request('setup', { ...proposed, approved: true });
        if (el.isConnected) closeModal();
        toast('Saved worktree setup');
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  async function setupAction(id, action) {
    if (action === 'review') {
      const s = S.store.sessions.find(s => s.id === id);
      if (s && modal('Pull request', '<section data-wtsession></section>')) pullRequest(s, {});
      return;
    }
    if (action === 'continue' && !await askConfirmation('Skip setup and send any waiting message in this worktree?', 'Continue anyway')) return;
    const info = await request('session', { id, action });
    if (action !== 'status') { closeModal(); await refresh(); return; }
    const buttons = info.status === 'failed' ? sessionButton(id, 'retry', 'Retry setup') + sessionButton(id, 'continue', 'Continue anyway') : sessionButton(id, 'status', 'Refresh');
    modal('Worktree setup', `<p>${esc(info.error || info.status)}</p><pre class="wt-output">${esc(info.output || 'No command output.')}</pre><div class="wt-acts">${buttons}</div>`);
  }
  function onClick(event) {
    const b = event.target.closest?.('[data-setup-path],[data-setup-session]');
    if (!b || b.disabled) return;
    b.disabled = true;
    const p = b.dataset.setupPath ? configure(b.dataset.setupPath) : setupAction(b.dataset.setupSession, b.dataset.setupAction);
    p.catch(e => toast(e.message, 'err')).finally(() => { b.disabled = false; });
  }

  function pullRequest(s, st) {
    const box = $('#modal')?.querySelector('[data-wtsession]');
    if (!box || !s || S.role === 'read') return;
    const area = document.createElement('section');
    area.className = 'wt-setup';
    area.setAttribute('aria-live','polite');
    box.append(area);
    const button = (action, label) => `<button type="button" class="btn sm" data-pr="${action}">${label}</button>`;
    const reload = button('status','Refresh PR');
    let target;
    async function run(action) {
      const body = { id: s.id, action };
      if (action === 'create') {
        body.target = target;
        body.commit = !!area.querySelector('[name="commit"]')?.checked;
        body.title = area.querySelector('[name="pr-title"]').value;
        body.body = area.querySelector('[name="pr-description"]').value;
        if (!await askConfirmation(`${body.commit ? 'Commit worktree changes, excluding copied private files. ' : ''}Push ${target.branch} (${target.head.slice(0, 10)}) to ${target.remote} · ${target.repo} and open a pull request into ${target.base}?\n\n${body.title}`, 'Push and open PR')) return;
      }
      area.innerHTML = '<p class="muted">Checking GitHub…</p>';
      try {
        const pr = await request('pr', body);
        if (!pr.number) {
          target = pr.target;
          area.innerHTML = st.base && target ? `<h3>Open a GitHub pull request</h3>
            <label>Title<input name="pr-title" maxlength="240" value="${esc(s.title)}"></label>
            <label>Description<textarea rows="2" name="pr-description"></textarea></label>
            ${st.dirty ? '<label class="check"><input type="checkbox" name="commit"> Commit worktree changes first</label>' : ''}
            <div class="wt-acts">${button('create','Create pull request…')}${reload}</div>` : '<p>No open pull request.</p>' + reload;
          return;
        }
        const text = `#${Number(pr.number)} ${esc(pr.title)}`;
        const title = /^https:\/\/github\.com\//i.test(pr.url) ? `<a href="${esc(pr.url)}" target="_blank" rel="noopener noreferrer">${text}</a>` : text;
        area.innerHTML = `<strong>${title}</strong><span>${esc(summary(pr))}</span>
          <ul>${pr.checks.map(c => `<li>${esc(c.name)} · ${esc(c.status)}</li>`).join('')}</ul>
          <div class="wt-acts">${reload}${button('logs','Send failed CI logs')}${button('comments','Send PR comments')}</div>`;
        if (pr.sent) { if (area.isConnected) closeModal(); toast('Sent to the session'); }
        await refresh();
      } catch (e) { area.innerHTML = `<p>${esc(e.message)}</p>${reload}`; }
    }
    area.addEventListener('click', e => {
      const b = e.target.closest('[data-pr]');
      if (b) void run(b.dataset.pr);
    });
    void run('status');
  }
  return { setupButton, banner, pullRequest, onClick };
}

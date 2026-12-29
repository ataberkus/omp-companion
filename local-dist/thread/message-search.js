import { $, esc } from '../core/format.js';

// A search result holds a bounded, independent window. The live subscription keeps
// merging its own tail while the reader is far back in a conversation.
export function createMessageSearch({ S, api, modal, closeModal, toast, engineName, openItem, setNav, update, jumpLatest, markReading }) {
  let active, query = '', ticket = 0;
  function open() {
    const dialog = modal('Search messages', `<input type="search" aria-label="Find text in messages" value="${esc(query)}" placeholder="Search all four engines…" autocomplete="off" maxlength="240"><p role="status"></p><div class="modal-list"></div>`);
    if (!dialog) return;
    dialog.classList.add('message-search');
    const input = $('input', dialog), status = $('[role="status"]', dialog), list = $('.modal-list', dialog);
    let request = 0, rows = [], timer;
    async function refresh(offset = 0) {
      if (!dialog.isConnected) return;
      const id = ++request, q = input.value.trim();
      try {
        const result = await api('/search/messages?' + new URLSearchParams({ q, limit: 40, offset }));
        if (!dialog.isConnected || request !== id) return;
        const { results, hasMore, progress } = result;
        const note = progress.running ? `Indexing ${progress.done} of ${progress.total} conversations` : `${progress.done} conversations indexed`;
        status.textContent = (q && !results.length && !offset ? 'No matches. ' : '') + note + (progress.damaged ? ` · ${progress.damaged} unreadable` : '');
        rows = offset ? [...rows, ...results] : results;
        const html = rows.map((r, i) => `<button type="button" data-result="${i}"><b>${esc(r.title)}</b><small>${esc(engineName(r.engine))} · ${r.sessionId ? 'Panel' : 'History'} · ${esc(r.role)}</small><span>${esc(r.snippet)}</span></button>`).join('') + (hasMore ? '<button type="button" data-more>More results</button>' : '');
        if (html !== list._html) { list.innerHTML = html; list._html = html; }
        if (progress.running && !offset) timer = setTimeout(() => refresh(), 1000);
      } catch (e) { if (id === request) status.textContent = e.message; }
    }
    input.addEventListener('input', () => {
      query = input.value;
      ++request; clearTimeout(timer);
      list.innerHTML = list._html = '';
      timer = setTimeout(() => refresh(), 200);
    });
    list.addEventListener('click', async e => {
      clearTimeout(timer);
      if (e.target.closest('[data-more]')) return refresh(rows.length);
      const b = e.target.closest('[data-result]');
      if (!b || b.disabled) return;
      const row = rows[+b.dataset.result], id = ++request;
      b.disabled = true;
      try {
        const page = await load(row, 'around', row.messageId);
        if (!dialog.isConnected || request !== id) return;
        const owner = row.sessionId || row.file;
        active = { ...page, owner, row, target: row.messageId };
        if (row.file && !S.previews.has(row.file)) S.previews.set(row.file, page);
        closeModal(); setNav(false);
        const view = (row.sessionId ? 'session:' : 'native:') + owner;
        if (S.view === view) { S.lastSig = ''; update(); }
        else openItem((row.sessionId ? 's:' : 'f:') + owner);
      } catch (e) { status.textContent = e.message; b.disabled = false; }
    });
    input.focus(); input.select();
    void refresh();
  }
  function load(row, key, id) {
    // Keep the page controls visible even in the 30-part low-data view.
    const params = new URLSearchParams({ [key]: id, limit: 28 });
    if (row.sessionId) return api('/sessions/' + encodeURIComponent(row.sessionId) + '/messages?' + params);
    params.set('file', row.file);
    return api('/search/history?' + params);
  }
  function clear() {
    ++ticket;
    if (!active) return;
    if (active.row.file && S.previews.get(active.row.file)?.searchWindow) S.previews.delete(active.row.file);
    active = null;
    S.lastSig = '';
  }
  async function navigate(direction) {
    if (direction === 'results') return open();
    if (direction === 'latest') { clear(); update(); jumpLatest(); return; }
    const prev = active, n = ++ticket;
    if (!prev) return;
    const before = direction === 'before';
    try {
      const page = await load(prev.row, direction, prev.messages.at(before ? 0 : -1).id);
      if (n !== ticket || active !== prev) return;
      active = { ...prev, ...page, target: page.messages.at(before ? -1 : 0)?.id };
      S.lastSig = ''; update();
    } catch (e) { toast(e.message, 'err'); }
  }
  $('#searchMessages')?.addEventListener('click', open);
  function page(owner) {
    if (!active || active.owner !== owner) return null;
    const button = (key, label) => `<button class="btn sm ghost" data-search-page="${key}">${label}</button>`;
    return {
      messages: active.messages,
      head: `<div class="search-pages">${button('results', 'Results')}${active.hasMore ? button('before', 'Earlier') : ''}${active.hasNewer ? button('after', 'Later') : ''}${button('latest', 'Latest')}</div>`,
    };
  }
  function reveal() {
    const id = active?.target;
    if (!id) return;
    const thread = $('#thread'), at = thread._parts.findIndex(([k]) => k === 'msg:' + id || k === 'act:' + id || k === 'upd:' + id);
    const node = thread.children[at];
    if (!node) return;
    active.target = null;
    if (node.tagName === 'DETAILS') node.open = true;
    node.classList.add('search-match');
    node.tabIndex = -1;
    markReading();
    requestAnimationFrame(() => {
      if (!node.isConnected) return;
      const row = node.querySelector('[data-rid]');
      if (row) row.open = true;
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: 'center' });
    });
  }
  return { page, reveal, clear, navigate, leave(view) {
    if (active && view !== (active.row.sessionId ? 'session:' : 'native:') + active.owner) clear();
  } };
}

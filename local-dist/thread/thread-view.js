import { $, trim } from '../core/format.js';
import { extendWindow, latestWindow, liveMessages, PAGE_SIZE } from './transcript-pages.js';

export function createThreadView({ S, api, toast, update, current, lean, lowData, messageSearch }) {
  // ---------- phone reading mode: scrolled up, the stack steps aside ----------
  // Reading older output (well above the bottom) hides the plugin strip and the queue tab and shows "↓ Latest" with the
  // number of new thread parts since; back near the bottom (hysteresis, so the stack's own change can't flip it) undoes it.
  // jumpUntil: "↓ Latest" brings the stack back first and then scrolls; its own smooth scroll must not count as reading.
  let readBase = 0, jumpUntil = 0, scrollGeneration = 0;
  function setReading(on) {
    const wrap = $('.composer-wrap'), btn = $('#jumpLatest');
    if (!!S.reading === on || !wrap || !btn) return;
    S.reading = on;
    if (on) readBase = $('#thread')?.children.length || 0;
    wrap.classList.toggle('reading', on); btn.hidden = !on;
  }
  function syncReading() {
    const sc = $('#scroller'), btn = $('#jumpLatest');
    if (!sc || !btn) return;
    const d = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
    if (d < 80) { jumpUntil = 0; setReading(false); }
    else if (d > 240 && Date.now() > jumpUntil) setReading(true);
    if (!S.reading) return;
    const n = Math.max(0, ($('#thread')?.children.length || 0) - readBase), label = n ? `${n} new` : 'Latest';
    const el = $('#jumpLatestLabel');
    if (el && el.textContent !== label) { el.textContent = label; btn.setAttribute('aria-label', n ? `Jump to the latest output, ${n} new` : 'Jump to the latest output'); }
  }
  function jumpLatest() {
    const id = threadWin.owner, tx = S.tx, generation = ++scrollGeneration;
    const search = messageSearch.page(id);
    if (search) messageSearch.clear();
    const live = current().kind === 'session' && tx?.session === id;
    if (live) pageLoads.delete(id);
    if (live && (tx.reading || tx.older.length)) {
      latestWindow(tx);
      const session = S.store?.sessions.find(s => s.id === id);
      if (session) session.messages = tx.messages;
      S.lastSig = ''; update();
    } else if (search) update();
    const sc = $('#scroller');
    if (!sc) return;
    jumpUntil = Date.now() + 1500; userUpAt = 0; setReading(false); threadWin.pinned = false; // the next render trims "Show earlier" again
    // One scrollTo could stop short: a smooth scroll cut off by a poll re-rendering the thread, a flick's leftover momentum,
    // or a height still settling (images, math). Jump straight there and re-apply each frame until it stays at the bottom.
    let frames = 0, settled = 0;
    const step = () => {
      if (scrollGeneration !== generation) return;
      const d = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
      if (d > 2) { sc.scrollTop = sc.scrollHeight; settled = 0; } else settled++;
      if (settled < 6 && ++frames < 90) requestAnimationFrame(step);
      else { scrollStuck = true; syncReading(); }
    };
    step();
  }
  // The chat's box shrinks when the stack grows (composer opening, keyboard, a question arriving): one read at the bottom stays there.
  let scrollStuck = true;
  // The thumb wins: while a finger is on the chat, or just after a finger, a flick's momentum or a wheel moved it up, no
  // render and no resize pulls it back to the bottom (userScrolling). Set by the touch, wheel and scroll listeners.
  let thumbDown = false, userUpAt = 0, gestureAt = 0, lastTop = 0;
  function userScrolling() {
    if (thumbDown || Date.now() - userUpAt < 1200) return true;
    const selection = document.getSelection?.();
    return selection && !selection.isCollapsed && $('#thread')?.contains?.(selection.anchorNode);
  }
  const stickObserver = new ResizeObserver(() => { const sc = $('#scroller'); if (sc && scrollStuck && !userScrolling()) sc.scrollTop = sc.scrollHeight; });

  // ---------- thread window: a lean screen keeps a long thread's latest parts in the DOM ----------
  // The latest THREAD_WINDOW parts (fewer on a data-saving or slow link) show, with "Show earlier" above them; the parts
  // above are not even built. While the user reads above the bottom, the first part shown stays put and new output only
  // appends; back at the bottom the window shrinks to the latest again, unless the user asked for earlier ones (pinned).
  // Per thread owner: another session starts at its latest. Wide screens with a fine pointer show every part.
  const THREAD_WINDOW = 50;
  const threadWin = { owner: null, start: '', pinned: false, keys: [] };
  function windowParts(parts, owner, atBottom) {
    const w = threadWin;
    if (w.owner !== owner) Object.assign(w, { owner, start: '', pinned: false }, savedWindow(owner));
    w.keys = parts.map(p => p[0]);
    if (w.reveal) { w.reveal = false; w.start = parts[0]?.[0] || ''; return parts; }
    if (!lean() || parts.length <= THREAD_WINDOW) { w.start = ''; return parts; }
    let from = w.start ? w.keys.indexOf(w.start) : -1;
    if (from < 0 || (atBottom && !w.pinned)) { from = Math.max(0, parts.length - (lowData() ? 30 : THREAD_WINDOW)); w.pinned = false; }
    w.start = w.keys[from];
    if (!from) return parts;
    return [['earlier', `<div class="thread-earlier"><button type="button" class="btn sm ghost" data-act="threadEarlier" aria-label="Show ${from} earlier ${from === 1 ? 'item' : 'items'} of this conversation">↑ Show earlier <span class="muted">(${from})</span></button></div>`], ...parts.slice(from)];
  }
  const pageLoads = new Map();
  async function loadPage(earlier) {
    const view = current(), id = view.id, tx = S.tx;
    if (view.kind !== 'session' || !id || tx?.session !== id || pageLoads.has(id)) return;
    if (!(earlier ? tx.hasMore : tx.reading)) return;
    const boundary = t => earlier ? (t.reading?.[0] || t.older[0] || t.messages[0])?.id : t.reading?.at(-1)?.id;
    const edge = boundary(tx);
    if (!edge) return;
    const request = Symbol();
    pageLoads.set(id, request);
    const action = earlier ? 'loadEarlier' : 'loadNewer';
    const button = $(`#thread [data-act="${action}"]`);
    if (button) { button.disabled = true; button.textContent = 'Loading…'; }
    try {
      const query = (earlier ? 'before=' : 'after=') + encodeURIComponent(edge);
      const page = await api(`/sessions/${encodeURIComponent(id)}/messages?${query}&limit=${PAGE_SIZE}`);
      const live = S.tx, s = S.store?.sessions.find(x => x.id === id);
      if (!s || current().kind !== 'session' || current().id !== id || live?.session !== id ||
          live.epoch !== tx.epoch || pageLoads.get(id) !== request || boundary(live) !== edge || messageSearch.page(id)) return;
      // Migration can finish between the page being read and its reply arriving.
      if (tx.historyIncomplete && !live.historyIncomplete) {
        page.historyIncomplete = false;
        if (earlier) page.hasMore = true;
      }
      extendWindow(live, page, earlier);
      s.messages = liveMessages(live);
      revealPage(action, () => { threadWin.reveal = true; });
    } catch (e) { if (!e.auth) toast(e.message, 'err'); }
    finally {
      if (pageLoads.get(id) === request) pageLoads.delete(id);
      if (button?.isConnected) { button.disabled = false; button.textContent = earlier ? '↑ Load earlier messages' : '↓ Load newer messages'; }
    }
  }
  function threadEarlier() {
    const w = threadWin, from = w.keys.indexOf(w.start);
    if (from <= 0) return;
    revealPage('threadEarlier', () => { w.start = w.keys[Math.max(0, from - THREAD_WINDOW)]; });
  }
  // Keep the first visible part in place while the added parts take their real heights.
  function revealPage(action, reveal) {
    const sc = $('#scroller'), control = $(`#thread [data-act="${action}"]`)?.closest?.('.thread-earlier');
    const anchor = action === 'loadNewer' ? control?.previousElementSibling : control?.nextElementSibling;
    const y = anchor?.getBoundingClientRect?.().top, back = sc ? sc.scrollHeight - sc.scrollTop : 0;
    reveal(); threadWin.pinned = true; scrollStuck = false; userUpAt = Date.now();
    S.lastSig = ''; update();
    const keep = () => { if (sc && anchor?.isConnected && y !== undefined) sc.scrollTop += anchor.getBoundingClientRect().top - y; };
    if (sc && action !== 'loadNewer' && !anchor?.isConnected) sc.scrollTop = sc.scrollHeight - back;
    // Parts skipped by content-visibility take their real heights over several frames: hold the anchor for about half a
    // second (30 frames), or until a finger or wheel takes over.
    const generation = ++scrollGeneration;
    let frames = 0;
    const settle = () => {
      if (generation !== scrollGeneration || thumbDown) return;
      keep();
      if (++frames < 30) requestAnimationFrame(settle);
    };
    settle();
    if (!$('#thread .thread-earlier')) $('#thread')?.firstElementChild?.querySelector?.('button, summary, [tabindex]')?.focus?.({ preventScroll: true });
  }
  // Scroll position and window across a suspended or discarded tab (a phone switching apps, a Tailscale reconnect that
  // reloads the page): kept in sessionStorage when the page is hidden, applied by the first render of the same thread.
  const SCROLL_KEY = 'omp-scroll';
  let savedScroll = null;
  try { const v = JSON.parse(sessionStorage.getItem(SCROLL_KEY)); if (v && typeof v.owner === 'string' && Date.now() - v.at < 3600e3) savedScroll = v; } catch {}
  const savedWindow = owner => savedScroll?.owner === owner && typeof savedScroll.start === 'string' ? { start: savedScroll.start, pinned: !!savedScroll.pinned } : {};
  function saveScroll() {
    const sc = $('#scroller');
    if (!sc || threadWin.owner == null || !$('#thread')?.children.length) return;
    try { sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ owner: threadWin.owner, start: threadWin.start, pinned: threadWin.pinned, top: sc.scrollTop, bottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160, at: Date.now() })); } catch {}
  }
  // True when it put the thread back where it was read (not at the bottom); only the first thread rendered may use it.
  function restoreScroll(owner, sc) {
    const v = savedScroll;
    savedScroll = null;
    if (!v || v.owner !== owner) return false;
    if (v.bottom || !(v.top >= 0)) return false;
    sc.scrollTop = v.top; userUpAt = Date.now();
    return true;
  }
  // Where each view was left while reading above its end (view → its first part on screen and that part's offset), so coming
  // back from another session, the diff or a page opens it there. Left at the bottom, a conversation opens at its latest.
  const readPlaces = new Map();
  function keepPlace(view) {
    scrollGeneration++;
    pageLoads.delete(threadWin.owner);
    const sc = $('#scroller'), th = $('#thread');
    if (sc?.getBoundingClientRect && th?.children.length && threadWin.view === view) {
      readPlaces.delete(view);
      const top = sc.getBoundingClientRect().top, i = [...th.children].findIndex(n => n.getBoundingClientRect().bottom > top);
      if (i >= 0 && sc.scrollHeight - sc.scrollTop - sc.clientHeight >= 160) {
        readPlaces.set(view, { i, part: th._parts?.[i]?.[0], y: th.children[i].getBoundingClientRect().top - top, top: sc.scrollTop, start: threadWin.start, pinned: threadWin.pinned });
        trim(readPlaces, 50);
      }
    }
    threadWin.view = null;
  }
  // Parts off screen have estimated heights (content-visibility) and images load late, so the part is held at its offset for
  // the first frames; a scroll by the user ends that.
  function restorePlace(v) {
    const sc = $('#scroller'), th = $('#thread'), at = v.part == null ? v.i : (th._parts || []).findIndex(p => p[0] === v.part), n = th.children[at];
    const generation = ++scrollGeneration;
    let frames = 0;
    markReading();
    if (!n) { sc.scrollTop = v.top; return; }
    const step = () => {
      if (!n.isConnected || thumbDown || generation !== scrollGeneration) return;
      const off = n.getBoundingClientRect().top - sc.getBoundingClientRect().top - v.y;
      if (Math.abs(off) >= 1) sc.scrollTop += off;
      if (++frames < 20) requestAnimationFrame(step);
    };
    step();
  }
  // userScrolling's inputs: a finger on the chat, and when a finger, a flick or a wheel last moved it.
  const onScroller = e => !!e.target?.closest?.('#scroller');
  document.addEventListener('touchstart', e => { if (onScroller(e)) { scrollGeneration++; thumbDown = true; gestureAt = Date.now(); } }, { passive: true, capture: true });
  const lift = () => { if (thumbDown) { thumbDown = false; gestureAt = Date.now(); } };
  document.addEventListener('touchend', lift, { passive: true, capture: true });
  document.addEventListener('touchcancel', lift, { passive: true, capture: true });
  document.addEventListener('wheel', e => { if (onScroller(e)) { scrollGeneration++; gestureAt = Date.now(); if (e.deltaY < 0) userUpAt = gestureAt; } }, { passive: true, capture: true });

  function followScroll(sc) {
    if (sc.scrollTop < lastTop - 1 && (thumbDown || Date.now() - gestureAt < 1000)) userUpAt = Date.now();
    lastTop = sc.scrollTop;
    scrollStuck = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48;
    syncReading();
  }
  function isStuck() {
    return scrollStuck && !userScrolling();
  }
  function observe(sc) {
    stickObserver.disconnect(); stickObserver.observe(sc);
    S.reading = false; scrollStuck = true;
  }
  function markReading() {
    scrollStuck = false;
    userUpAt = Date.now();
  }
  function viewPlace(ownerId) {
    if (threadWin.view === S.view) return null;
    threadWin.view = S.view;
    const place = readPlaces.get(S.view);
    if (place && ownerId) Object.assign(threadWin, { owner: ownerId, start: place.start, pinned: place.pinned });
    return place;
  }
  function pageControls(shown, page) {
    // Expand the existing lean window first. Only the first visible page needs a network request.
    if (page && shown[0]?.[0] !== 'earlier') {
      if (page.hasMore) shown.unshift(['page', '<div class="thread-earlier"><button type="button" class="btn sm ghost" data-act="loadEarlier">↑ Load earlier messages</button></div>']);
      if (page.historyIncomplete) shown.unshift(['incomplete', '<div class="history-note" role="status">Some earlier messages could not be recovered.</div>']);
    }
    if (page?.reading) shown.push(['newer', '<div class="thread-earlier"><button type="button" class="btn sm ghost" data-act="loadNewer">↓ Load newer messages</button><button type="button" class="btn sm ghost" data-act="jumpLatest">Latest</button></div>']);
  }
  return { isStuck, userScrolling, observe, followScroll, syncReading, jumpLatest, markReading, keepPlace,
    viewPlace, restorePlace, saveScroll, restoreScroll, windowParts, threadEarlier, pageControls, pageLoads, loadPage };
}

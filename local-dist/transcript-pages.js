// The wire window is always the base for the next orderEdit. Earlier pages attach
// to its left until the reader is far enough away to need a separate window.
export const PAGE_SIZE = 80;
const WINDOW = 4 * PAGE_SIZE;

export function mergeWindow(prev, t, messages, following) {
  const historyIncomplete = !!t.historyIncomplete, liveHasMore = !!t.hasMore;
  const next = { session: t.session, epoch: t.epoch, rev: t.rev, messages, older: [],
    reading: null, hasMore: liveHasMore, liveHasMore, historyIncomplete };
  if (!liveHasMore || !prev || prev.epoch !== t.epoch) return next;

  // A recovered prefix does not affect the last 80 IDs. Revalidate the oldest
  // displayed ID on the next earlier-page request even after reaching the start.
  const recovered = prev.historyIncomplete && !historyIncomplete;
  if (prev.reading) {
    next.reading = prev.reading;
    next.hasMore = prev.hasMore || recovered;
    return next;
  }
  if (!prev.older.length && following) return next;
  const all = [...prev.older, ...prev.messages];
  const at = all.findIndex(m => m.id === messages[0]?.id);
  if (at <= 0) return next;
  const live = new Set(messages.map(m => m.id));
  const older = all.slice(0, at).filter(m => !live.has(m.id));
  next.hasMore = prev.hasMore || recovered;
  if (older.length + messages.length <= WINDOW) {
    next.older = older;
  } else if (following) {
    // Drop a page at a time while following the tail.
    next.older = older.slice(-(WINDOW - PAGE_SIZE - messages.length));
    next.hasMore = true;
  } else {
    // Freeze the visible range during reading or selection. The stream keeps
    // advancing independently, so Latest can return without another request.
    next.reading = all.slice(0, WINDOW);
  }
  return next;
}

export function liveMessages(tx) {
  return tx.older.length ? [...tx.older, ...tx.messages] : tx.messages;
}

export function latestWindow(tx) {
  tx.reading = null;
  tx.older = [];
  tx.hasMore = tx.liveHasMore;
}

export function extendWindow(tx, page, earlier) {
  const shown = tx.reading || liveMessages(tx);
  const held = new Set(shown.map(m => m.id));
  const fresh = page.messages.filter(m => !held.has(m.id));
  if (!fresh.length && (earlier ? page.hasMore : page.hasNewer)) throw new Error('The messages changed. Try again.');
  tx.historyIncomplete = !!page.historyIncomplete;
  if (earlier) {
    tx.hasMore = !!page.hasMore;
    if (tx.reading || fresh.length + shown.length > WINDOW) {
      tx.reading = [...fresh, ...shown].slice(0, WINDOW);
      tx.older = [];
    } else tx.older = [...fresh, ...tx.older];
    return;
  }

  // Rejoin only at an ID that is still present in the live window. Appends can
  // move this boundary between requesting a page and receiving it.
  const combined = [...shown, ...fresh];
  const overlap = combined.findIndex(m => m.id === tx.messages[0]?.id);
  if (overlap >= 0) {
    tx.hasMore ||= overlap + tx.messages.length > WINDOW;
    tx.older = combined.slice(Math.max(0, overlap + tx.messages.length - WINDOW), overlap);
    tx.reading = null;
  } else {
    tx.hasMore ||= combined.length > WINDOW;
    tx.reading = combined.slice(-WINDOW);
  }
}

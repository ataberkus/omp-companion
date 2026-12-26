import { trim } from './format.js';

export function createRevisions({ S, isStuck, pageLoads }) {
  function mergeStore(st, view) {
    const x = st.sx;
    if (!x) { S.sx = null; return st; }
    const held = S.sx?.epoch === x.epoch ? S.sx : null, byId = new Map(held?.sessions.map(s => [s.id, s]));
    for (const s of x.changed || []) byId.set(s.id, s);
    const top = x.top || held?.top, order = x.order || held?.order, sessions = top && order?.map(id => byId.get(id));
    if (!sessions || sessions.some(s => !s)) { S.sx = null; return null; }
    S.sx = { epoch: x.epoch, rev: x.rev, top, order, sessions };
    // Only the viewed session holds its transcript (mergeTx) and /btw answers; a summary kept from an earlier view lets go of
    // them (the last views' transcripts wait in S.txPrev, apart from the summaries).
    for (const s of sessions) if (s.id !== view && ('messages' in s || '_btw' in s)) { delete s.messages; delete s._btw; }
    const v = view && byId.get(view);
    if (v) { if (st.btw) v._btw = st.btw; else delete v._btw; }
    return { ...top, sessions, tx: st.tx };
  }
  // Once this page holds the viewed transcript, polls ask only for what changed (since=<epoch>.<rev>): the reply's tx lists
  // the messages changed after that rev, and the message order when it changed (od=1: tx.orderEdit, an edit of the order
  // held when the poll was sent, see editOrder; whole from an older companion); the rest are the objects already held.
  // A reply with the full transcript (first poll, a restarted companion, or an older one that ignores since) replaces it:
  // tx.messages from a companion that sends the store as changes (summaries are kept across polls), else the session's own.
  // False when the delta doesn't fit what is held: the caller drops the reply and polls the full transcript instead.
  // The transcripts of the sessions viewed just before (2, 1 in the phone layout) wait in S.txPrev: switching back to one
  // asks for its changes the same way (refresh), instead of the whole transcript again (~0.5-0.9 MB gzipped at 600 messages).
  function mergeTx(st, view, kept, sent) {
    const t = st.tx, s = view ? st.sessions?.find(x => x.id === view) : null;
    S.txPrev.delete(view);
    if (S.tx && S.tx.session !== view) { S.txPrev.set(S.tx.session, S.tx); trim(S.txPrev, innerWidth <= 820 ? 1 : 2); S.tx = null; }
    if (!t || !s || t.session !== view) { S.tx = null; return true; }
    const whole = kept ? t.messages : s.messages;
    if (whole) return holdTranscript(s, t, whole, sent);
    // The changes are of the transcript this poll was sent with (sent, whose rev it sent): merged into that one they give the
    // companion's at t.rev exactly. Not into the one held now: a poll out at the same time may have landed meanwhile, one
    // the companion answered later (held moved on: an edit applied there can fit and be wrong) or earlier (held moved back
    // under a later rev: kept as the base, its order and newer messages would be labelled with this rev, and the next edit,
    // of this rev's order, would fit them and show a message twice).
    const base = sent?.epoch === t.epoch ? sent.messages : null;
    const byId = base && new Map(base.map(m => [m.id, m]));
    if (byId) for (const m of t.changed || []) byId.set(m.id, m);
    const ids = base?.map(m => m.id), order = t.orderEdit ? editOrder(ids, t.orderEdit) : t.order || ids;
    const messages = byId && order?.map(id => byId.get(id));
    if (!messages || messages.some(m => !m)) { S.tx = null; return false; }
    return holdTranscript(s, t, messages, sent);
  }
  // Keep the wire order separate from earlier pages: orderEdit always describes the live window alone.
  function holdTranscript(s, t, messages, sent) {
    const prev = S.tx?.session === s.id ? S.tx : sent;
    let older = [], hasMore = !!t.hasMore;
    if (hasMore && prev && prev.epoch === t.epoch && (prev.older.length || !isStuck() || pageLoads.has(s.id))) {
      const all = [...prev.older, ...prev.messages], at = all.findIndex(m => m.id === messages[0]?.id);
      if (at >= 0) {
        // An append moves the first message out of the window. Keep it for the reader.
        const live = new Set(messages.map(m => m.id));
        older = all.slice(0, at).filter(m => !live.has(m.id));
        hasMore = prev.hasMore;
      }
    }
    if (t.hasPrompt != null) s.hasPrompt = t.hasPrompt;
    s.messages = older.length ? [...older, ...messages] : messages;
    S.tx = t.epoch ? { session: s.id, epoch: t.epoch, rev: t.rev, messages, older, hasMore, historyIncomplete: !!t.historyIncomplete } : null;
    return true;
  }
  // tx.orderEdit { drop, at, del, add, n }: the held order's IDs with the first `drop` dropped, then the `del` at `at`
  // replaced with `add`, n in all (companion/sync.mjs). Null when it does not fit them: out of bounds, or another length.
  const quiet = st => !!st.sx && !st.sx.changed?.length && !st.sx.top && !st.sx.order && !st.btw && !(st.tx && (st.tx.messages || st.tx.changed?.length || st.tx.order || st.tx.orderEdit));
  return { mergeStore, mergeTx, quiet };
}

export function editOrder(ids, e) {
  const ok = x => Number.isInteger(x) && x >= 0;
  if (!ids || !e || !Array.isArray(e.add) || ![e.drop, e.at, e.del, e.n].every(ok) || e.drop + e.at + e.del > ids.length) return null;
  const out = [...ids.slice(e.drop, e.drop + e.at), ...e.add, ...ids.slice(e.drop + e.at + e.del)];
  return out.length === e.n ? out : null;
}
// A reply that changes nothing: no summary, order or other store field, no transcript change and no /btw answers.

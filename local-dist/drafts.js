export function createDrafts({ S, api, changedDraft }) {
  // Composer drafts per view, text and attached images and PDFs, saved to the companion (debounced) so they survive reloads
  // and show up on other devices. draftSynced: view → { text, names, at } last agreed with the server, names being the
  // attachments' names (images, then PDFs). A remote change replaces the composer only while it still shows that draft;
  // an edit made here since then (text or attachments) is saved over the remote one instead.
  // draftSaving: view → its save under way; draftRetry: views whose last save failed (offline, companion error).
  const draftSynced = new Map(), draftTimers = new Map(), draftSaving = new Map(), draftRetry = new Set();
  const draftKey = view => /^(session|native):./.test(view) ? view : '';
  // A PDF still being read (attachPdf) is not part of the draft until it is ready.
  const viewImages = view => S.attachments.filter(a => a.view === view && !a.loading);
  const imageNames = list => [...list.filter(a => a.image), ...list.filter(a => a.pdf)].map(a => a.name).join('\n');
  function saveDraft(view) {
    if (!draftKey(view) || !S.token) return;
    clearTimeout(draftTimers.get(view));
    draftTimers.set(view, setTimeout(() => sendDraft(view), 700));
  }
  function sendDraft(view, opts) {
    draftTimers.delete(view);
    // One save per view at a time, so the companion stores them, and this page records them, in the order they were made.
    const saving = draftSaving.get(view);
    if (saving) return saving.then(() => sendDraft(view, opts));
    const text = drafts.get(view) || '', list = viewImages(view), names = imageNames(list), known = draftSynced.get(view);
    const sameImages = (known?.names ?? '') === names;
    if ((known?.text ?? '') === text && sameImages) return;
    // Attachments go only when the set changed: a text edit leaves the companion's copies as they are.
    const images = sameImages ? {} : { images: list.filter(a => a.image).map(({ image, preview, name, tokens }) => ({ image, preview, name, tokens })), pdfs: list.filter(a => a.pdf).map(({ pdf, name, tokens }) => ({ pdf, name, tokens })) };
    const save = api('/draft', { key: view, text, ...images }, opts).then(r => {
      if (draftSaving.get(view) !== save) return;
      draftRetry.delete(view);
      const synced = [...(r.images || []), ...(r.pdfs || [])].join('\n');
      draftSynced.set(view, { text, names: synced, at: r.at });
      // The companion kept other images (another device changed them since the last pull): save this composer's over them.
      if (synced !== names) saveDraft(view);
    }, e => {
      // Unreachable or failing companion: saved again after the next poll that gets through (retryDrafts).
      // A refused draft (too large, session gone) would only be refused again.
      if (draftSaving.get(view) === save && (!e.status || e.status >= 500)) draftRetry.add(view);
    }).finally(() => { if (draftSaving.get(view) === save) draftSaving.delete(view); });
    draftSaving.set(view, save);
    return save;
  }
  const retryDrafts = () => { for (const view of draftRetry) saveDraft(view); draftRetry.clear(); };
  // Sends drafts still waiting out their debounce now, e.g. before the page reloads or is hidden (opts: api's keepalive).
  const flushDrafts = opts => Promise.all([...draftTimers].map(([view, timer]) => { clearTimeout(timer); return sendDraft(view, opts); }));
  // This page holds the view's current draft: edited here and not saved yet, or agreeing with the companion's latest one.
  const draftKnown = view => {
    if (!draftKey(view) || draftTimers.has(view) || draftSaving.has(view)) return true;
    const at = S.store?.drafts?.[view] ?? null, known = draftSynced.get(view);
    return known ? known.at === at : !at;
  };
  async function pullDraft() {
    const view = S.view;
    // A running enhance is about to replace the draft: the composer stays as it is until it ends.
    if (!draftKey(view) || draftTimers.has(view) || draftSaving.has(view) || !S.store || S.enhance.has(view)) return;
    const at = S.store.drafts?.[view] ?? null, known = draftSynced.get(view);
    if (known ? known.at === at : !at) return;
    let remote = { text: '', at: null, images: [] };
    // Images this composer already holds come back by name only, without their data.
    const have = viewImages(view).map(a => '&have=' + encodeURIComponent(a.name)).join('');
    if (at) try { remote = await api('/draft?key=' + encodeURIComponent(view) + have); } catch { return; }
    // A save made or answered meanwhile is newer than this answer: the next poll compares against it.
    if (S.view !== view || draftTimers.has(view) || draftSaving.has(view) || draftSynced.get(view) !== known || S.enhance.has(view)) return;
    const list = viewImages(view), local = drafts.get(view) || '', localNames = imageNames(list);
    const images = (remote.images || []).map(r => r.image ? { view, image: r.image, preview: r.preview, name: r.name, tokens: r.tokens } : list.find(a => a.image && a.name === r.name))
      .concat((remote.pdfs || []).map(r => r.pdf ? { view, pdf: r.pdf, name: r.name, tokens: r.tokens, pages: r.pages ?? null, bytes: r.bytes, title: r.title || '' } : list.find(a => a.pdf && a.name === r.name)));
    if (images.some(a => !a)) return; // an attachment sent by name is gone here: the next poll fetches the draft whole
    const remoteNames = imageNames(images);
    draftSynced.set(view, { text: remote.text, names: remoteNames, at: remote.at });
    if (local !== (known?.text ?? '') || localNames !== (known?.names ?? '')) { if (local !== remote.text || localNames !== remoteNames) saveDraft(view); return; }
    if (remote.text) Map.prototype.set.call(drafts, view, remote.text); else Map.prototype.delete.call(drafts, view);
    if (localNames !== remoteNames) S.attachments = S.attachments.filter(a => a.view !== view || a.loading).concat(images);
    changedDraft(remote.text);
  }
  class Drafts extends Map {
    set(k, v) { super.set(k, v); saveDraft(k); return this; }
    delete(k) { const had = super.delete(k); saveDraft(k); return had; }
  }
  const drafts = new Drafts();
  // Drafts not yet confirmed by the companion, kept in this tab's sessionStorage while the page is away (hidden, or a
  // reload over a dropped link): a discarded tab brings them back on load and saves them then. Images stay out (size).
  const DRAFT_BACKUP = 'omp-draft-backup';
  function backupDrafts() {
    const out = {};
    for (const view of new Set([...draftTimers.keys(), ...draftSaving.keys(), ...draftRetry])) { const t = drafts.get(view); if (t) out[view] = t; }
    try { Object.keys(out).length ? sessionStorage.setItem(DRAFT_BACKUP, JSON.stringify(out)) : sessionStorage.removeItem(DRAFT_BACKUP); } catch {}
  }
  try {
    const kept = JSON.parse(sessionStorage.getItem(DRAFT_BACKUP) || '{}');
    sessionStorage.removeItem(DRAFT_BACKUP);
    if (kept && typeof kept === 'object') for (const [view, text] of Object.entries(kept)) if (draftKey(view) && typeof text === 'string' && text) drafts.set(view, text);
  } catch {}
  // A removed session must never cause a late save to queue another attempt.
  function forgetDraft(view) {
    clearTimeout(draftTimers.get(view));
    draftTimers.delete(view);
    draftSaving.delete(view);
    draftRetry.delete(view);
    draftSynced.delete(view);
    const text = drafts.get(view) || '';
    Map.prototype.delete.call(drafts, view);
    return text;
  }
  const waitForDrafts = () => Promise.allSettled([...draftSaving.values()]);
  return { drafts, saveDraft, pullDraft, draftKnown, retryDrafts, backupDrafts, flushDrafts, forgetDraft, waitForDrafts };
}

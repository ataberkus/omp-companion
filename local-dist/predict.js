import { $, esc } from './format.js';

export function createPredict({ S, api, current, drafts, autosize, updateComposer }) {
  // ---------- ghost-text word completion (OMP predict_word, engine from spelling.autocomplete) ----------
  // ghost: { id, view, text, suffix, fb }; fb is the draft/suggestion as first shown, which OMP's feedback expects.
  // spaceAccept: { view, g, value } after a space took a suggestion on touch. The next keystroke decides: backspace takes
  // it back (rejected), anything else, a send or a view switch keeps it (accepted). One feedback per suggestion either way.
  let ghost = null, ghostTimer, ghostSeq = 0, spaceAccept = null;
  const ghostLive = input => !!ghost && !!input && ghost.view === S.view && input.value === ghost.text && input.selectionStart === input.value.length && input.selectionEnd === input.value.length && !S.slash;
  const ghostFeedback = (g, accepted) => api(`/sessions/${g.id}/command`, { type: 'predict_word_feedback', ...g.fb, accepted }).catch(() => {});
  function keepSpaceAccept() { if (spaceAccept) ghostFeedback(spaceAccept.g, true); spaceAccept = null; }
  function setDraft(input, value) {
    input.value = value; input.selectionStart = input.selectionEnd = value.length;
    drafts.set(S.view, value); autosize(input); updateComposer();
  }
  function renderGhost() {
    const input = $('#input'), el = $('#ghost');
    if (!el) return;
    const on = ghostLive(input);
    el.hidden = !on;
    if (!on) return;
    el.innerHTML = esc(ghost.text) + `<i>${esc(ghost.suffix)}</i>`;
    el.style.width = input.clientWidth + 'px'; el.style.height = input.clientHeight + 'px'; el.scrollTop = input.scrollTop;
  }
  // The composer flex-shrinks the textarea (images, toolbar wrap, window resize); the ghost must keep its box.
  const ghostObserver = new ResizeObserver(() => { if (ghost) renderGhost(); });
  function predictWord(input) {
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    const undo = spaceAccept; spaceAccept = null;
    if (undo && undo.view === S.view && atEnd && input.value === undo.value.slice(0, -1)) {
      ghost = null; ghostSeq++; clearTimeout(ghostTimer);
      ghostFeedback(undo.g, false); setDraft(input, undo.g.text); renderGhost();
      return;
    }
    if (undo) ghostFeedback(undo.g, true);
    const prev = ghost, typed = prev && prev.view === S.view && input.value.startsWith(prev.text) ? input.value.slice(prev.text.length) : null;
    // Typing the suggestion's own letters just shortens it.
    if (typed && prev.suffix.length > typed.length && prev.suffix.startsWith(typed)) { ghost = { ...prev, text: input.value, suffix: prev.suffix.slice(typed.length) }; renderGhost(); return; }
    // Touch keyboards have no Tab: a space typed over a live suggestion accepts it and keeps the space.
    if (typed === ' ' && atEnd && matchMedia('(hover: none)').matches) {
      ghost = null; ghostSeq++; clearTimeout(ghostTimer);
      setDraft(input, prev.text + prev.suffix + ' '); spaceAccept = { view: S.view, g: prev, value: input.value }; renderGhost();
      return;
    }
    // Feedback only for what the user did with it: typed it out (accepted) or typed past it (rejected). Backspace, clears and view switches say nothing.
    if (typed) ghostFeedback(prev, typed.startsWith(prev.suffix));
    ghost = null; renderGhost(); clearTimeout(ghostTimer);
    const c = current(), text = input.value, cursor = input.selectionStart, seq = ++ghostSeq, view = S.view;
    if (c.kind !== 'session' || cursor !== text.length || input.selectionEnd !== cursor || /^[/!]/.test(text) || !/[\p{L}\p{M}']$/u.test(text)) return;
    ghostTimer = setTimeout(async () => {
      try {
        const r = await api(`/sessions/${c.id}/command`, { type: 'predict_word', text, cursor }, { timeout: 160000 });
        if (seq !== ghostSeq || !r?.suffix) return;
        ghost = { id: c.id, view, text, suffix: r.suffix, fb: { text, cursor, suggestion: r.suffix } }; renderGhost();
      } catch { }
    }, 120);
  }
  function acceptGhost(input) {
    if (!ghostLive(input)) return false;
    const g = ghost; ghost = null; ghostSeq++;
    input.value = g.text + g.suffix; drafts.set(S.view, input.value); autosize(input);
    ghostFeedback(g, true); updateComposer(); renderGhost();
    return true;
  }
  function dismissGhost(input) {
    if (!ghostLive(input)) return false;
    ghost = null; ghostSeq++; renderGhost();
    return true;
  }

  return { ghost, keepSpaceAccept, renderGhost, ghostObserver, predictWord, acceptGhost, dismissGhost };
}

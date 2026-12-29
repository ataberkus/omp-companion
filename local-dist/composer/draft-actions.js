// Replacing, discarding and rescuing drafts.
import { route } from '../app/router.js';
import { askConfirmation, drafts, forgetDraft } from '../app/services.js';
import { refresh } from '../app/sync.js';
import { updateComposer } from './composer.js';
import { autosize } from './layout.js';
import { api } from '../core/api.js';
import { S } from '../core/state.js';
import { isCopyS } from '../home/isolation.js';
import { renderHome } from '../home/start-composer.js';
import { toast } from '../ui/toast.js';

// insertText keeps the swap on the browser's undo stack (Ctrl+Z); plain assignment is the fallback.
export function replaceDraft(input, text) {
  input.focus(); input.select?.();
  if (!document.execCommand?.('insertText', false, text)) input.value = text;
  input.selectionStart = input.selectionEnd = input.value.length;
  drafts.set(S.view, input.value); autosize(input); updateComposer();
}
// Discard draft (the composer's status line): the only way a draft session goes besides sending it. The companion
// removes the session with its draft, attachments, OMP process, session file and worktree or folder copy.
export const DISCARD_DRAFT_BTN = '<button class="btn sm ghost danger" data-act="discardDraft" title="Delete this draft session, its text and attachments">Discard draft</button>';
export async function discardDraft(view) {
  const s = S.store?.sessions.find(x => 'session:' + x.id === view);
  if (!s?.draft || !await askConfirmation(`Discard the draft “${s.title}”? Its text and attachments are deleted, with its ${isCopyS(s) ? 'folder copy' : s.isolated ? 'worktree and branch' : 'session'}.`)) return;
  if (S.view === view) location.hash = '#/new';
  discardView(view);
}
function discardView(view) {
  S.enhance.delete(view); S.enhanceFail.delete(view); S.enhanceUndo.delete(view); S.ownDrafts.delete(view); drafts.delete(view); S.attachments = S.attachments.filter(a => a.view !== view);
  api(`/sessions/${encodeURIComponent(view.slice('session:'.length))}/command`, { type: 'discard' }).then(() => refresh(), e => toast(e.message, 'err'));
}
// A draft session New-session Enhance made, removed by someone else (discarded or removed from the panel on another
// dashboard or the phone): its text and images go back to New session instead of staying in a view that no longer exists.
export function rescueDraft(view) {
  const { home } = S.ownDrafts.get(view);
  S.ownDrafts.delete(view); S.enhance.delete(view); S.enhanceFail.delete(view); S.enhanceUndo.delete(view);
  const text = forgetDraft(view);
  S.home.prompt = [S.home.prompt, text].filter(t => t.trim()).join('\n\n');
  for (const a of S.attachments) if (a.view === view) a.view = home;
  toast('The draft session is gone. Your draft is back in New session.', 'err');
  if (S.view === view) { location.hash = '#/new'; route(); } else if (S.view === home) renderHome();
}
// Own draft sessions leave S.ownDrafts once sent (no longer drafts), and are rescued once a state requested after
// the draft moved there no longer lists them.
export function checkOwnDrafts(seq) {
  for (const [view, own] of S.ownDrafts) {
    if (seq <= own.seq) continue;
    const s = S.store.sessions.find(x => 'session:' + x.id === view);
    if (!s || s.hidden) rescueDraft(view); else if (!s.draft) S.ownDrafts.delete(view);
  }
}

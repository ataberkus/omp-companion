// Enhance prompt: a read-only OMP run rewrites the draft with project context.
import { drafts, saveDraft } from '../app/services.js';
import { updateComposer } from './composer.js';
import { replaceDraft, rescueDraft } from './draft-actions.js';
import { attached, imagePayload } from './images.js';
import { autosize } from './layout.js';
import { composerIcons } from './queue.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/format.js';
import { S } from '../core/state.js';
import { agyRow, codexRow } from '../engines/labels.js';
import { enhanceFromHome } from '../home/draft-start.js';
import { renderHome, starting } from '../home/start-composer.js';
import { current } from '../sessions/model.js';
import { setIfChanged } from '../ui/dom-patch.js';
import { toast } from '../ui/toast.js';

// Enhanceable: text that is not a slash or shell command, or no text with images attached (as Send accepts).
export const enhanceBlocked = (v, images) => v.trim() ? /^[/!]/.test(v.trim()) : !images;
// Enhance modes (companion/enhance/enhance-prompts.mjs ENHANCE_MODES): fast, full and max are a ladder for software work, each
// holding everything of the one before it; video, polish and 3d each focus on one kind of work.
// The one picked in Settings › Enhance is S.store.enhanceMode; the Write new tests / Allow smoke runs settings
// (S.store.enhanceTests / enhanceSmoke) apply to every mode, Preview before render (enhanceVideoReview) to Video only.
export const ENHANCE_MODES = [
  ['fast', 'Fast', 'Minimal repair: only what the task is likely to fail without, and every place the change must reach (sibling screens, platforms, native folders). No added features. Up to 6 lookups.'],
  ['full', 'Full spec', 'Everything in Fast plus the complete core experience: the surfaces it reaches, the non-obvious required behaviour, and added features for open product work. Says what and where, leaves the how to the agent. Up to 9 lookups.'],
  ['max', 'Best-in-class', 'Full spec plus distinctive features for open-ended products, UI/UX and games. For a bounded task, focus on what could go wrong without expanding scope. Up to 12 lookups.'],
  ['video', 'Video', 'A creative brief for code-driven film, motion design or animation: one direction, visual identity, motion and timing, with a reliable render. The enhancer never renders. Up to 12 lookups.'],
  ['polish', 'Polish', 'Refines existing work: the most important friction and its observable improvement, keeping its identity and behaviour. No new features. Up to 12 lookups.'],
  ['3d', '3D', 'A 3D brief: form, scale, materials, lighting, camera and delivery for a model, scene or viewer. Up to 12 lookups.'],
];
export const enhanceModeLabel = mode => (ENHANCE_MODES.find(m => m[0] === mode) || ENHANCE_MODES[1])[1];
// The composer's lasting enhance control: Undo restores the pre-enhance draft, Redo puts the result back, and an offer
// applies a result that arrived after the draft changed. It sits in the toolbar (not a toast) until the draft is sent,
// discarded, dismissed, or replaced by another enhance, and its state is kept per view.
function enhanceUndoControl(view) {
  const st = S.enhanceUndo.get(view);
  if (!st || S.enhance.has(view)) return '';
  const offer = st.mode === 'offer', redo = st.mode === 'redo';
  const label = offer ? 'Use enhanced' : redo ? 'Redo' : 'Undo';
  const title = offer ? 'Apply enhanced prompt' : redo ? 'Reapply enhanced prompt' : 'Restore original prompt (Ctrl+Z)';
  return `<span class="enhance-undo" role="group" aria-label="Enhance result">`
    + `<button class="btn sm ghost enhance-undo-btn" data-act="enhanceUndo" type="button" aria-label="${esc(title)}" title="${esc(title)}">${label}</button>`
    + `<button class="btn sm ghost enhance-undo-dismiss" data-act="enhanceUndoDismiss" type="button" aria-label="Dismiss the enhance result" title="Dismiss the enhance result">×</button>`
    + `</span>`;
}
// The mode picker saves the choice for every composer.
export const enhanceModePick = () => { const mode = S.store?.enhanceMode || 'full'; return `<label class="menu-field"><span>Enhance as</span><select class="enhance-mode" data-enhmode aria-label="Enhance mode"${S.enhance.has(S.view) ? ' disabled' : ''}>${ENHANCE_MODES.map(([v, t, d]) => `<option value="${v}" title="${esc(d)}" ${v === mode ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`; };
export function enhanceButton(view, draft) {
  if (S.enhance.has(view)) return `<button class="btn sm ghost enhance-btn on" data-act="enhance" type="button" aria-label="Cancel enhance" title="Stop enhancing (Ctrl+Shift+E)">${composerIcons.close}</button>`;
  const images = S.attachments.some(a => a.view === view && a.image);
  const why = S.sending.has(view) ? 'Wait until the message is sent'
    : !enhanceBlocked(draft, images) ? '' : draft.trim() ? 'Slash and shell commands are not enhanced' : 'Type a draft or attach an image to enhance';
  const mode = S.store?.enhanceMode || 'full';
  return `<button class="btn sm ghost enhance-btn" data-act="enhance" type="button" aria-label="Enhance prompt" title="${why || `Rewrite this draft with project context: ${esc(enhanceModeLabel(mode))} (Ctrl+Shift+E)`}" ${why ? 'disabled' : ''}>${composerIcons.enhance}</button>`
    + enhanceUndoControl(view);
}
export const refreshComposer = () => {
  if (!starting()) return updateComposer();
  const he = $('#homeEnhance');
  if (he) setIfChanged(he, enhanceButton(S.view, S.home.prompt));
  else renderHome();
};
// An enhance counts as running from here (✕, read-only composer, no draft pull), before its request goes out.
export function enhanceJob(view, original) {
  const job = { id: null, original, model: '', mode: S.store?.enhanceMode, step: '' };
  S.enhanceFail.delete(view); S.enhance.set(view, job); refreshComposer();
  return job;
}
export async function startEnhance(view, body, original, job = enhanceJob(view, original)) {
  let r;
  try { r = await api('/enhance', { ...body, mode: job.mode || 'full' }, { timeout: 60000 }); }
  catch (e) {
    if (S.enhance.get(view) === job) { S.enhance.delete(view); refreshComposer(); }
    // The draft session New-session Enhance made is gone (another dashboard left it): its draft goes back to New session.
    if (e.status === 404 && S.ownDrafts.has(view)) return rescueDraft(view);
    toast(e.message, 'err'); return;
  }
  // Cancelled while the request was in flight: stop the job it just created.
  if (S.enhance.get(view) !== job) { api('/enhance/stop', { id: r.id }).catch(() => {}); return; }
  Object.assign(job, { id: r.id, model: r.model, mode: r.mode }); refreshComposer();
  pollEnhance(view);
}
// How long the companion may stay unreachable (no reply at all, or a 5xx/429 from a proxy) before a running enhance is
// given up on. Only time spent trying counts: a sleeping laptop or a hidden tab coming back starts the clock over.
const ENHANCE_UNREACHABLE_MS = 120000;
const enhanceTransient = e => !e.auth && (!e.status || e.status >= 500 || e.status === 429);
// Polls the view's job until it settles. A failed read is not the enhance failing: the job runs on the PC, so a link
// that dropped (Wi-Fi ↔ cellular, a Tailscale reconnect, a suspended tab) is retried, and the result read when it is back.
async function pollEnhance(view) {
  const job = S.enhance.get(view);
  if (!job?.id) return;
  clearTimeout(job.timer); job.timer = 0;
  if (job.polling) { job.again = true; return; }
  const at = Date.now();
  if (!job.lastContact || at - (job.lastTry || at) > 10000) job.lastContact = at;
  job.lastTry = at; job.polling = true; job.again = false;
  let r;
  try { r = await api('/enhance?id=' + encodeURIComponent(job.id)); }
  catch (e) {
    job.polling = false; job.lastTry = Date.now();
    if (S.enhance.get(view) !== job) return;
    if (enhanceTransient(e) && Date.now() - job.lastContact < ENHANCE_UNREACHABLE_MS) {
      if (!job.reconnecting) { job.reconnecting = true; refreshComposer(); }
      job.timer = setTimeout(() => pollEnhance(view), job.again ? 0 : 2000); return;
    }
    S.enhance.delete(view);
    const why = e.status === 404 ? 'This enhance is no longer on the companion (it restarted, or the result was kept too long). Run Enhance again.'
      : enhanceTransient(e) ? 'Lost contact with the companion while enhancing. Run Enhance again once it is reachable.' : e.message;
    S.enhanceFail.set(view, why); refreshComposer(); toast(why, 'err'); return;
  }
  job.polling = false; job.lastTry = Date.now();
  if (S.enhance.get(view) !== job) return;
  job.lastContact = Date.now();
  if (r.status === 'running') { job.reconnecting = false; job.step = r.step || ''; if (r.model) job.model = r.model; refreshComposer(); job.timer = setTimeout(() => pollEnhance(view), job.again ? 0 : 500); return; }
  S.enhance.delete(view);
  // A failed enhance leaves the draft exactly as it was: say why on it (the status line outlives the toast).
  if (r.status === 'error') S.enhanceFail.set(view, r.error || 'Enhance failed.');
  refreshComposer();
  if (r.status === 'done') applyEnhanced(view, job.original, r.text);
  else if (r.status === 'error') toast(S.enhanceFail.get(view), 'err');
}
// Back from a hidden tab, sleep or a dropped link: read every running enhance at once, with a fresh reachability clock.
export function resumeEnhance() {
  for (const [view, job] of S.enhance) if (job.id) { job.lastContact = Date.now(); pollEnhance(view); }
}
function applyEnhanced(view, original, text) {
  S.enhanceFail.delete(view);
  const input = S.view === view ? ($('#input') || $('#homePrompt')) : null;
  // Left the view while it ran: keep its draft (and the control) for the return, with the same offer rule.
  if (!input) {
    const draft = drafts.get(view) ?? '';
    if (draft === original) {
      drafts.set(view, text);
      S.enhanceUndo.set(view, { original, enhanced: text, mode: 'undo' });
    } else S.enhanceUndo.set(view, { original: draft, enhanced: text, mode: 'offer' });
    refreshComposer();
    return;
  }
  // The user (or an extension) changed the draft meanwhile: offer the result instead of overwriting.
  if (input.value !== original) {
    S.enhanceUndo.set(view, { original: input.value, enhanced: text, mode: 'offer' });
    refreshComposer();
    return;
  }
  replaceDraft(input, text);
  if (input.id === 'homePrompt') S.home.prompt = input.value;
  S.enhanceUndo.set(view, { original, enhanced: text, mode: 'undo' });
  refreshComposer();
}
// Undo/Redo/Use enhanced: swaps the composer between the enhance's two drafts and keeps the control in step. The record
// itself lives in S.enhanceUndo, so it is still there after reading the result, switching views, or a failed enhance.
export function enhanceUndoStep() {
  const view = S.view, st = S.enhanceUndo.get(view);
  if (!st) return;
  const input = $('#input') || $('#homePrompt');
  if (!input) return;
  const back = st.mode === 'undo';
  replaceDraft(input, back ? st.original : st.enhanced);
  if (input.id === 'homePrompt') S.home.prompt = input.value;
  S.enhanceUndo.set(view, { ...st, mode: back ? 'redo' : 'undo' });
  refreshComposer();
  const field = $('#homePrompt') || $('#input');
  if (field) { autosize(field); saveDraft(view); field.focus(); }
}
export function enhanceCurrent() {
  const c = current(), view = S.view;
  const running = S.enhance.get(view);
  if (running) { S.enhance.delete(view); if (running.id) api('/enhance/stop', { id: running.id }).catch(() => {}); refreshComposer(); return; }
  if (starting(c)) return enhanceFromHome();
  const input = $('#input');
  if (!input || enhanceBlocked(input.value, attached().filter(a => a.image).length) || S.sending.has(view)) return;
  // Enhance reads images only: PDFs stay attached and go with the message the enhanced draft becomes.
  const text = input.value.trim(), images = imagePayload(attached().filter(a => a.image));
  let body;
  if (c.kind === 'session') {
    body = { session: c.id, text, ...images };
    api('/commands?session=' + encodeURIComponent(c.id)).catch(() => {}); // starts OMP alongside, so Send is instant afterwards
  } else if (c.kind === 'native') {
    const n = S.native.find(x => x.file === c.file) || S.previews.get(c.file), ch = S.nativeChoice.get(c.file);
    if (!n?.cwd) return toast('This session has no folder to read.', 'err');
    body = { path: n.cwd, ...(agyRow(n) ? { engine: 'agy' } : codexRow(n) ? { engine: 'codex' } : {}), model: ch?.model || n.model || undefined, thinking: ch?.thinking || undefined, text, ...images };
  } else return;
  startEnhance(view, body, input.value);
}

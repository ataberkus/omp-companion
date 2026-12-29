// Starting a session from the New session draft.
import { route } from '../app/router.js';
import { drafts } from '../app/services.js';
import { refresh, stateSeq } from '../app/sync.js';
import { renderAttachments } from '../composer/attachment-preview.js';
import { enhanceBlocked, enhanceJob, startEnhance } from '../composer/enhance.js';
import { attached, imagePayload } from '../composer/images.js';
import { autosize } from '../composer/layout.js';
import { attachLoading } from '../composer/pdf.js';
import { homeVoice, voiceAction, voiceSession } from '../composer/voice.js';
import { api } from '../core/api.js';
import { $ } from '../core/format.js';
import { S } from '../core/state.js';
import { homeEngine } from '../engines/status.js';
import { confirmBigCopy } from './isolation.js';
import { rememberWsDefaults } from './new-session.js';
import { renderHome, starting } from './start-composer.js';
import { fastOk } from '../models/thinking-menu.js';
import { update } from '../thread/view.js';
import { toast } from '../ui/toast.js';

// Enhance on New session: create the session in the picked folder as a draft (no prompt yet), start its OMP,
// carry the draft and images over, and enhance there. A draft session stays until it is sent or discarded on purpose
// (Discard draft): leaving it, closing the tab or restarting the companion keeps it, its text, attachments and the
// enhance's result. From the click until the enhance runs, New session takes no second Enhance or Start. The draft
// moves once the session exists, also when New session was left meanwhile: the enhance then runs there in the
// background and its result lands in that draft; a failed start leaves the draft on New session.
export const homeStartBody = l => homeEngine() === 'claude'
  ? { path: l.path, engine: 'claude', isolate: S.home.isolate === true, model: S.home.claudeModel || S.claude?.prefs?.model || 'sonnet', ...(S.home.claudeEffort ? { thinking: S.home.claudeEffort } : {}), autoApprove: !!S.home.autoApprove, ...(S.home.launch ? { launch: S.home.launch } : {}) }
  : homeEngine() === 'codex'
    ? { path: l.path, engine: 'codex', isolate: S.home.isolate === true, model: S.home.codexModel || S.codex?.prefs?.model || '', ...(S.home.codexEffort ? { thinking: S.home.codexEffort } : {}), autoApprove: !!S.home.autoApprove, ...(S.home.launch ? { launch: S.home.launch } : {}) }
  : homeEngine() === 'agy'
    ? { path: l.path, engine: 'agy', isolate: S.home.isolate === true, model: S.home.agyModel || S.agy?.prefs?.model || 'gemini-4-carbon', ...(S.home.agyEffort ? { thinking: S.home.agyEffort } : {}), autoApprove: !!S.home.autoApprove, ...(S.home.launch ? { launch: S.home.launch } : {}) }
    : { path: l.path, isolate: S.home.isolate === true, model: S.home.model, thinking: S.home.thinking, fast: !!S.home.fast && fastOk(S.home.model), autoApprove: !!S.home.autoApprove, ...(S.home.advisor === undefined ? {} : { advisor: S.home.advisor }), ...(S.home.launch ? { launch: S.home.launch } : {}) };
export async function enhanceFromHome() {
  const l = S.home.listing, home = S.view;
  if (!l || S.sending.has(home) || enhanceBlocked(S.home.prompt, attached().filter(a => a.image).length)) return;
  if (!await confirmBigCopy(l)) return;
  S.sending.set(home, {}); renderHome();
  const end = () => { S.sending.delete(home); if (starting()) renderHome(); };
  let s;
  try { s = await api('/quick-start', { ...homeStartBody(l), draft: true }, { timeout: 90000 }); }
  catch (e) { end(); toast(e.message, 'err'); return; }
  api('/commands?session=' + encodeURIComponent(s.id)).catch(() => {}); // starts OMP in the picked folder
  await refresh(); // the session view renders from a state that lists the session
  const view = 'session:' + s.id, { draft, moved } = moveHomeDraft(home, view, l);
  S.ownDrafts.set(view, { home, seq: stateSeq });
  // Running before the session view is built, so its draft pull keeps the composer.
  const job = enhanceJob(view, draft);
  const opened = openFromHome(home, view, draft);
  end();
  if (!opened) toast(`Enhancing in “${s.title}”: your draft moved there and stays until you send or discard it.`);
  startEnhance(view, { session: s.id, text: draft.trim(), ...imagePayload(moved.filter(a => a.image)) }, draft, job);
}
// What New session holds now moves to the session created from it, including text typed or images attached during the start.
function moveHomeDraft(home, view, l) {
  const draft = S.home.prompt, moved = S.attachments.filter(a => a.view === home);
  for (const a of moved) a.view = view;
  if (draft || moved.length) drafts.set(view, draft);
  S.home.prompt = ''; rememberWsDefaults(l.path);
  return { draft, moved };
}
// Shows that session, unless New session was left for another view meanwhile (false).
function openFromHome(home, view, draft) {
  if (S.view === view) { const input = $('#input'); if (input && draft) { input.value = draft; autosize(input); } update(); renderAttachments(); }
  else if (S.view === home) { location.hash = '#/s/' + view.slice('session:'.length); route(); }
  else return false;
  return true;
}
// Live on New session: creates the session in the picked folder without a prompt and starts the call there. Typed text and
// attachments wait unsent in its composer. Left meanwhile, no microphone opens.
export async function startLiveFromHome() {
  const l = S.home.listing, home = S.view;
  if (!homeVoice()) return;
  if (attachLoading(attached())) return toast('Wait until the attachments finish loading.');
  if (!await confirmBigCopy(l)) return;
  if (S.home.listing !== l || S.view !== home || !homeVoice()) return;
  S.sending.set(home, {}); renderHome();
  try {
    const s = await api('/quick-start', homeStartBody(l), { timeout: 90000 });
    await refresh(); // the session view renders from a state that lists the session
    if (/^\/live(?:\s+start)?$/i.test(S.home.prompt.trim())) S.home.prompt = ''; // this call; sent later it would end it
    const view = 'session:' + s.id, { draft } = moveHomeDraft(home, view, l);
    S.enhanceUndo.delete(home);
    if (!openFromHome(home, view, draft)) toast(`“${s.title}” is ready. Open it to start Live.`);
    else if (voiceSession()) voiceAction('start');
    else toast(s.copying ? 'Start Live once the folder copy is ready.' : 'Live could not start. Try the Live button in this session.', s.copying ? undefined : 'err');
  } catch (e) { toast(e.message, 'err'); }
  S.sending.delete(home);
  if (starting()) renderHome();
}

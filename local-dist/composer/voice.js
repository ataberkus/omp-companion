// Voice sessions.
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import { cliLiveOfSession } from '../engines/live.js';
import { homeEngine } from '../engines/status.js';
import { features } from '../engines/views.js';
import { startLiveFromHome } from '../home/draft-start.js';
import { starting } from '../home/start-composer.js';
import { sessionAction } from '../sessions/actions.js';
import { current } from '../sessions/model.js';
import { toast } from '../ui/toast.js';

export const plain = v => String(v).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
export const voiceAvailable = s => !!s && features(s).voice && !s.copying && !s._unhosted?.includes('live') && !cliLiveOfSession(s);
export const voiceSession = () => {
  const c = current();
  return c.kind === 'session' && S.store?.sessions.find(s => s.id === c.id && (s._live || voiceAvailable(s)));
};
const voiceIcon = kind => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kind === 'mic' ? '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>' : '<path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/>'}</svg>`;
// New session can start a call too (startLiveFromHome): a folder is picked, OMP is the engine and nothing is starting.
export const homeVoice = () => starting() && !!S.home.listing && homeEngine() === 'omp' && !S.sending.has(S.view);
export const voiceChip = s => !voiceAvailable(s) || s._live ? '' : voiceStartButton();
export const voiceStartButton = (disabled = false) => `<button type="button" class="model-chip" data-act="voice" data-voice="start" ${disabled ? 'disabled ' : ''}aria-label="Start live voice on the companion computer" title="Start a voice call using the companion computer’s microphone and speakers (/live)">${voiceIcon('mic')} Live</button>`;
// Never send a toggle from a button: an out-of-date End button must not open a new microphone.
export function voiceAction(action) {
  if (action === 'start') {
    // A call goes on while other sessions are viewed; a second one would share the computer's microphone with it.
    const c = current(), other = S.store?.sessions.find(s => s._live && !s._live.remote && !(c.kind === 'session' && s.id === c.id));
    if (other) return toast(`A live call is running in “${other.title}”. End it there first.`, 'err');
    if (starting(c)) return startLiveFromHome();
  }
  if (!voiceSession()) return;
  return sessionAction(action === 'stop' ? { type: 'stop_commands', run: 'live' } : { type: 'prompt', message: '/live ' + action, control: true });
}
export function voiceBar(s) {
  const call = s._live, [title, heard] = s._widgets.live;
  const device = (kind, label, name) => `<button type="button" class="btn sm ghost" data-act="voice" data-voice="${kind}" ${call.ready ? '' : 'disabled'} title="${esc(label)}: ${esc(name || 'System default')}" aria-label="Choose ${label}: ${esc(name || 'System default')}">${voiceIcon(kind)}</button>`;
  return `<div class="live-call" role="group" tabindex="0" aria-label="Live voice on ${esc(call.remote || 'the companion computer')}">
      <div class="live-state"><strong role="status">${esc(title)}</strong><span>${esc(heard || `Audio on ${call.remote || 'the companion computer'}`)}</span></div>
      <div class="live-meters"><meter data-level="input" aria-label="Microphone level"></meter><meter data-level="output" aria-label="Speaker level"></meter></div>
      ${device('mic', 'microphone', call.microphone)}${device('speaker', 'speaker', call.speaker)}
      <button type="button" class="btn sm" data-act="voice" data-voice="${call.muted ? 'unmute' : 'mute'}">${call.muted ? 'Unmute' : 'Mute'}</button>
      <button type="button" class="btn sm danger" data-act="voice" data-voice="stop">End call</button>
    </div>`;
}

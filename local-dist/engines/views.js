// What differs between engines on screen: labels, settings pages, features.
import { S } from '../core/state.js';
import { agySection } from './antigravity-settings.js';
import { claudeSection, claudeSettingsLoad } from './claude-settings.js';
import { codexSection } from './codex-settings.js';
import {
  agyModelChip, agyModelLabel, claudeModelChip, claudeModelLabel, claudeRow, codexIdOfRow, codexModelChip,
  codexModelLabel,
} from './labels.js';
import { agyLiveOf, cliLiveOf, codexLiveOf, ompLiveOf } from './live.js';
import { openAgyModel, openClaudeModel, openCodexModel } from './menus.js';
import { agyLoad, claudeLoad, codexLoad } from './status.js';
import { modelLabel } from '../models/labels.js';

export const syncEngineFilter = () => document.querySelectorAll('[data-engine-filter]').forEach(b => { const on = b.dataset.engineFilter === S.engineFilter; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
// Engine-specific presentation and actions. The server advertises features in
// state. Defaults keep saved views usable before that first response arrives.
export const engineViews = {
  omp: {
    id: 'omp', name: 'OMP', key: 'sessionFile', prefix: 'o:', ready: 'ompLiveReady',
    capabilities: { goal: true, loop: true, voice: true, providerLogin: true, copyText: true, shell: true, transcriptEntries: true },
    modelLabel, live: id => ompLiveOf(id), historyId: n => n.file,
    takeover: t => t.file ? { file: t.file } : { sessionId: t.sessionId },
    takeoverNote: 'OMP closes in the terminal and the session continues here, from the same session file.',
    resume: s => `omp --resume "${s.sessionFile}"`,
    continuation: 'Its transcript is imported into OMP’s history and the next message runs on OMP.',
    clear: 'Start a fresh OMP session in this panel entry? The current conversation is kept in its own session file and stays in OMP history.',
    search: 'Search settings and plugins… (e.g. approval, compaction, theme)',
  },
  claude: {
    id: 'claude', name: 'Claude Code', key: 'claudeSessionId', prefix: '', ready: 'liveReady',
    capabilities: { panelSubagents: true, permissionModes: true },
    modelLabel: m => claudeModelLabel(m), chip: (m, t) => claudeModelChip(m, t), picker: o => openClaudeModel(o),
    live: id => cliLiveOf(id), historyId: n => n.id,
    takeover: t => t.file ? { file: t.file } : { claudeSessionId: t.id },
    sessionFile: id => S.native.find(n => claudeRow(n) && n.id === id)?.file || '',
    resume: s => 'claude --resume=' + s.claudeSessionId,
    continuation: 'The next message starts a Claude Code session from a summary of this one.',
    clear: 'Start a fresh Claude Code session in this panel entry (/clear)? The current conversation stays in Claude Code history.',
    section: () => claudeSection(), config: () => S.claudeSettings?.file,
    settings: () => Promise.all([claudeLoad, claudeSettingsLoad]), navigation: [['claude-settings', 'settings.json']],
    search: 'Search Claude Code settings… (e.g. effort, permission, code mode)',
  },
  agy: {
    id: 'agy', name: 'Antigravity CLI', key: 'agySessionId', prefix: 'a:', ready: 'agyLiveReady',
    capabilities: { permissionModes: true },
    modelLabel: m => agyModelLabel(m), chip: (m, t) => agyModelChip(m, t), picker: o => openAgyModel(o),
    live: id => agyLiveOf(id), historyId: n => n.id || n.agySessionId, previewById: true,
    takeover: t => ({ agySessionId: t.id }), resume: s => 'agy --resume=' + s.agySessionId,
    continuation: 'The next message starts an Antigravity CLI session from a summary of this one.',
    clear: 'Start a fresh Antigravity CLI session in this panel entry (/clear)? The current conversation stays in Antigravity CLI history.',
    section: () => agySection(), settings: () => agyLoad,
    search: 'Search Antigravity CLI settings… (e.g. model, effort, permission)',
  },
  codex: {
    id: 'codex', name: 'Codex CLI', shortName: 'Codex', key: 'codexThreadId', prefix: 'x:', ready: 'codexLiveReady',
    capabilities: { panelSubagents: true, permissionModes: true },
    modelLabel: m => codexModelLabel(m), chip: (m, t) => codexModelChip(m, t), picker: o => openCodexModel(o),
    live: id => codexLiveOf(id), historyId: n => codexIdOfRow(n), cachedLive: '_codexLive', modeTitle: 'mode',
    takeover: t => ({ codexThreadId: t.id }), resume: s => 'codex resume ' + s.codexThreadId,
    takeoverNote: 'Codex CLI closes in the terminal and the thread continues here, with its model, effort, mode and approvals managed from this panel.',
    continuation: 'The next message starts a Codex CLI thread from a summary of this one.',
    clear: 'Start a fresh Codex thread in this panel entry (/clear)? The current conversation stays in Codex CLI history.',
    section: () => codexSection(), config: () => (S.codexCfg || S.codex?.config)?.file, settings: () => codexLoad,
    search: 'Search Codex CLI settings… (e.g. effort, sandbox, mcp)',
  },
};
export function engineView(value) {
  const id = typeof value === 'string' ? value : value?.engine;
  return Object.hasOwn(engineViews, id) ? engineViews[id] : engineViews.omp;
}
export function features(value) {
  const view = engineView(value);
  return S.store?.engines?.find(e => e.id === view.id)?.capabilities || view.capabilities;
}
export const engineSpeaker = s => engineView(s).chip ? { speaker: engineView(s).name } : {};
export const engineBadge = s => engineView(s).chip ? `<span class="eng" title="${engineView(s).name} session">${engineView(s).name}</span>` : '';

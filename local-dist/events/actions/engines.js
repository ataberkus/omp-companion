// Actions of the CLI engines: permissions, MCP, imports, takeover.
import { askConfirmation, closeMenu, closeModal } from '../../app/services.js';
import { refreshNative } from '../../app/sync.js';
import { api } from '../../core/api.js';
import { $, reduceMotion } from '../../core/format.js';
import { S } from '../../core/state.js';
import { checkAgyMcp } from '../../engines/antigravity-settings.js';
import { checkClaudeMcp, loadClaudeSettings, saveClaudeSetting } from '../../engines/claude-settings.js';
import { checkCodexMcp, codexMcpChange, saveCodexConfig } from '../../engines/codex-settings.js';
import { agyRow, claudeRow, codexIdOfRow, codexRow } from '../../engines/labels.js';
import { cancelTakeover, doTakeover, handBack, openTakeover, takeoverTarget } from '../../engines/live.js';
import { cyclePermission } from '../../engines/menus.js';
import { loadAgy, loadClaude, loadCodex } from '../../engines/status.js';
import { openCodexDiag, openOmpWarnings, removeCodexMcpFromDiag } from '../../extensions/diagnostics.js';
import { sessionAction } from '../../sessions/actions.js';
import { itemHash } from '../../sessions/model.js';
import { renderSettings } from '../../settings/page.js';
import { continueEngine } from '../../thread/topbar.js';
import { toast } from '../../ui/toast.js';

export const engineActions = {
  permMode() { cyclePermission(); },
  codexDiag({ c }) { openCodexDiag(c.id); },
  ompWarnings({ c }) { openOmpWarnings(c.id); },
  // The Codex config details' MCP server: Settings › Codex CLI › MCP servers, or remove it there and then.
  codexDiagMcp() { closeModal(); location.hash = '#/settings/codex'; setTimeout(() => document.getElementById('cx-mcp-name')?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }), 400); },
  codexDiagRemove({ a }) { removeCodexMcpFromDiag(a.dataset.name); },
  permSet({ a }) { closeMenu(a.closest('.menu')); sessionAction({ type: 'permission_mode', mode: a.dataset.mode }); },
  continueOmp({ a, act, c }) { closeMenu(a.closest('.menu')); const s = S.store?.sessions.find(x => x.id === c.id); if (s) continueEngine(s, act === 'continueOmp' ? 'omp' : act === 'continueAgy' ? 'agy' : act === 'continueCodex' ? 'codex' : 'claude'); },
  continueClaude: ctx => engineActions.continueOmp(ctx),
  continueAgy: ctx => engineActions.continueOmp(ctx),
  continueCodex: ctx => engineActions.continueOmp(ctx),
  codexReview({ a }) { closeMenu(a.closest('.menu')); sessionAction({ type: 'prompt', message: '/review', control: true }).then(ok => { if (ok) toast('Codex is reviewing the uncommitted changes'); }); },
  claudeRecheck() { toast('Looking for the Claude Code CLI…'); loadClaude(true).then(d => toast(d.found ? `Found Claude Code${d.version ? ' ' + d.version : ''}` : 'Claude Code CLI not found', d.found ? undefined : 'err')); },
  agyRecheck() { toast('Looking for the Antigravity CLI…'); loadAgy(true).then(d => toast(d.found ? `Found Antigravity CLI${d.version ? ' ' + d.version : ''}` : 'Antigravity CLI not found', d.found ? undefined : 'err')); },
  claudeMcp() { checkClaudeMcp(); },
  agyMcp() { checkAgyMcp(); },
  codexRecheck() { toast('Looking for the Codex CLI…'); loadCodex(true).then(d => toast(d.found ? `Found Codex CLI${d.version ? ' ' + d.version : ''}${d.reason ? ' · ' + d.reason : ''}` : 'Codex CLI not found', d.found && !d.reason ? undefined : 'err')); },
  codexMcp() { checkCodexMcp(); },
  async codexMcpRemove({ a }) { if (await askConfirmation(`Remove the MCP server ${a.dataset.name} from Codex CLI? Every Codex session, in the panel or a terminal, stops loading it.`)) codexMcpChange({ action: 'remove', name: a.dataset.name }); },
  codexCfgReset({ a }) { saveCodexConfig(a.dataset.key, null); },
  claudeRawSave() { const t = $('#claudeRaw')?.value ?? ''; try { const v = JSON.parse(t); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('settings.json must be a JSON object.'); } catch (err) { toast(err.message.startsWith('settings.json') ? err.message : 'Not valid JSON: ' + err.message, 'err'); return; } saveClaudeSetting({ text: t }); },
  claudeRawReset() { S.claudeRaw = undefined; renderSettings(); },
  claudeSetReset({ a }) { saveClaudeSetting({ set: Object.fromEntries(a.dataset.keys.split(' ').map(k => [k, null])) }); },
  claudeSettingsReload() { S.claudeRaw = undefined; loadClaudeSettings(true); },
  codexImport({ a, c }) { closeMenu(a.closest('.menu')); toast('Importing into OMP…'); api('/codex-sessions/import', { file: c.file }, { timeout: 150000 }).then(async r => { await refreshNative(); toast('Imported into OMP history'); location.hash = itemHash('f:' + r.file); }).catch(err => toast(err.message, 'err')); },
  claudeImport({ a, c }) { closeMenu(a.closest('.menu')); toast('Importing into OMP…'); api('/claude-sessions/import', { file: c.file }, { timeout: 150000 }).then(async r => { await refreshNative(); toast('Imported into OMP history'); location.hash = itemHash('f:' + r.file); }).catch(err => toast(err.message, 'err')); },
  resumeOnly({ c }) { if (claudeRow(S.native.find(n => n.file === c.file))) { const ch = S.nativeChoice.get(c.file); api('/claude-sessions/resume', { file: c.file, ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) }).then(async s => { await refreshNative(); location.hash = '#/s/' + s.id; }).catch(err => toast(err.message, 'err')); }
  else if (codexRow(S.native.find(n => n.file === c.file))) { const rn = S.native.find(n => n.file === c.file), ch = S.nativeChoice.get(c.file); api('/codex-sessions/resume', { file: c.file, codexThreadId: codexIdOfRow(rn), ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) }, { timeout: 90000 }).then(async s => { await refreshNative(); location.hash = '#/s/' + s.id; }).catch(err => toast(err.message, 'err')); }
  else if (agyRow(S.native.find(n => n.file === c.file))) { const rn = S.native.find(n => n.file === c.file), ch = S.nativeChoice.get(c.file); api('/agy-sessions/resume', { id: rn.id || rn.agySessionId || c.file, ...(ch?.model ? { model: ch.model } : {}), ...(ch?.thinking ? { thinking: ch.thinking } : {}) }).then(async s => { await refreshNative(); location.hash = '#/s/' + s.id; }).catch(err => toast(err.message, 'err')); }
  else { const adv = S.nativeAdv.get(c.file); api('/omp-sessions/resume', { file: c.file, ...(adv === undefined ? {} : { advisor: adv }) }).then(async s => { await refreshNative(); location.hash = '#/s/' + s.id; }).catch(err => toast(err.message, 'err')); } },
  takeover({ a }) { closeMenu(a.closest('.menu')); openTakeover(); },
  takeoverIdle({ a }) { closeMenu(a.closest('.menu')); const t = takeoverTarget(); if (t) doTakeover(t, 'idle'); },
  takeoverCancel({ a }) { closeMenu(a.closest('.menu')); const t = takeoverTarget(); if (t) cancelTakeover(t); },
  handBack({ a, c }) { closeMenu(a.closest('.menu')); const s = S.store?.sessions.find(x => x.id === c.id); if (s) handBack(s); },
};

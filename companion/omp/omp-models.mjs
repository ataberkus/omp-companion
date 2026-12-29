// Models, thinking levels and preferences of an OMP session.
import { versionAt } from './omp-sdk.mjs';
import { plain } from '../core/util.mjs';


const PREF_COMMANDS = { fast: 'set_fast_mode', autoCompaction: 'set_auto_compaction', autoRetry: 'set_auto_retry', steeringMode: 'set_steering_mode', followUpMode: 'set_follow_up_mode', interruptMode: 'set_interrupt_mode', slowMode: 'set_slow_mode', cacheWarming: 'set_cache_warming' };

export class OmpModels {
 #session;
 #ownRoles = {};
 settings;
 helperRoles = {};
 constructor(session) { this.#session = session; }


 // Keeps the helper roles this session owns on its live model: the user configured neither role, so they follow the model
 // the panel switched to. A role the user configured (before the session opened or since) is never overwritten.
 applyHelperRoles() {
  const model = this.#session.session?.model; if (!model || !this.settings) return;
  const fallback = {};
  for (const role of ['tiny', 'smol']) {
   if (!this.helperRoles[role]) continue;
   const current = this.settings.getModelRole(role);
   if (current && current !== this.#ownRoles[role]) { delete this.helperRoles[role]; delete this.#ownRoles[role]; continue; }
   const value = `${model.provider}/${model.id}`;
   this.#ownRoles[role] = value; fallback[role] = value;
  }
  if (Object.keys(fallback).length) this.settings.overrideModelRoles(fallback);
 }
 async #findModel(provider, modelId) {
  const s = this.#session.session, find = () => s.getAvailableModels().find(m => m.provider === provider && m.id === modelId);
  const model = find(); if (model) return model;
  await s.modelRegistry.awaitBackgroundRefresh();
  return find();
 }
 setModel(provider, modelId) {
  return this.#session.serial('set_model', 30000, async () => {
   this.#session.guard('model'); this.#session.planMode.idle();
   const model = await this.#findModel(provider, modelId);
   // The model picker lists the CLI's models; this session runs the SDK the companion loaded, which can be older.
   if (!model) { const v = versionAt(this.#session.rt.src); throw new Error(`Model not found: ${provider}/${modelId}${v ? `. Sessions here run OMP SDK ${v}, which does not know it: update OMP in Settings (the matching SDK installs with it) and let the companion restart` : ''}`); }
   await this.#session.session.setModel(model);
   this.applyHelperRoles();
   return plain(model);
  });
 }
 cycleModel() { return this.#session.serial('cycle_model', 30000, async () => { this.#session.guard('model'); this.#session.planMode.idle(); const model = await this.#session.session.cycleModel(); this.applyHelperRoles(); return plain(model); }); }
 availableModels() { return this.#session.serial('get_available_models', 60000, async () => { await this.#session.session.modelRegistry.awaitBackgroundRefresh(); return plain({ models: this.#session.session.getAvailableModels() }); }); }
 setThinking(level) { return this.#session.serial('set_thinking_level', 30000, async () => { this.#session.guard('thinking'); this.#session.planMode.idle(); this.#session.session.setThinkingLevel(level); }); }
 cycleThinking() { return this.#session.serial('cycle_thinking_level', 30000, async () => { this.#session.guard('thinking'); this.#session.planMode.idle(); const level = this.#session.session.cycleThinkingLevel(); return level ? { level } : null; }); }
 setPref(key, value) {
  return this.#session.serial(PREF_COMMANDS[key] ?? 'set_pref', 30000, async () => {
   const s = this.#session.session;
   if (key === 'fast') { if (!s.setFastMode(value) && value) throw new Error('Fast mode is unavailable for the current model.'); }
   else if (key === 'autoCompaction') s.setAutoCompactionEnabled(value);
   else if (key === 'autoRetry') s.setAutoRetryEnabled(value);
   else if (key === 'steeringMode' || key === 'followUpMode' || key === 'interruptMode') this.#session.rt.rpc.applyRpcQueueModeCommand(s, { type: PREF_COMMANDS[key], mode: value });
   // As OMP's RPC set_slow_mode / set_cache_warming: slow mode follows the live model; cache warming is a session override.
   else if (key === 'slowMode') { if (!s.setSlowMode(value) && value) throw new Error('Slow mode is unavailable for the current model.'); }
   else if (key === 'cacheWarming') s.setCacheWarmingMode(value);
   else throw new Error(`Unknown session setting: ${key}`);
  });
 }
}

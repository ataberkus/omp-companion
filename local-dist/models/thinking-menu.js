// Thinking level, fast mode and permission chips and their menu.
import { composerIcons } from '../composer/queue.js';
import { esc } from '../core/format.js';
import { S } from '../core/state.js';
import {
  AGY_MODES, CLAUDE_MODES, CODEX_MODES, agyMode, claudeMode, codexMode, isAgy, isCodex,
} from '../engines/labels.js';
import { splitSel } from './catalog.js';
import { modelInfo, modelLabel, sessionModel } from './labels.js';
import { pickerCtx } from './picker.js';

// Reasoning levels of a selector, or of the default role's model when no model is picked. A running session reports its
// live model's own levels (OMP's get_available_thinking_levels, `off` first); `off` alone means no reasoning levels.
export const thinkLevels = (sel, s) => {
  if (s?._thinkingLevels && (!sel || sel === sessionModel(s))) return s._thinkingLevels.length > 1 ? s._thinkingLevels : [];
  const eff = sel || splitSel(S.models?.roles?.default || '').sel; if (!S.models) return []; const m = modelInfo(eff); return m ? (m.reasoning ? m.thinking || [] : []) : ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
};
// Fast (priority service) toggle; only for models with a service-tier family, or the default role's model.
export const fastOk = sel => !!modelInfo(sel || splitSel(S.models?.roles?.default || '').sel)?.fast;
export const fastChip = (sel, on) => fastOk(sel) ? `<button class="model-chip fast-chip ${on ? 'on' : ''}" data-act="fastToggle" aria-pressed="${!!on}" title="Fast mode: priority service tier">${composerIcons.fast} <span>Fast ${on ? 'on' : 'off'}</span></button>` : '';
// Auto-approve answers OMP's tool-approval and computer-control prompts for this session while it is on (server: approvalPrompt).
// A Claude Code session's permission mode, picked directly in the composer (Shift+Tab in the message box cycles it).
export const permChip = s => { const ag = isAgy(s), cx = isCodex(s), m = ag ? agyMode(s) : cx ? codexMode(s) : claudeMode(s), modes = ag ? AGY_MODES : cx ? CODEX_MODES : CLAUDE_MODES; return `<label class="model-chip perm-chip${m === 'bypassPermissions' ? ' bypass' : ''}" title="${cx ? esc('Mode: ' + ((CODEX_MODES.find(x => x[0] === m) || [])[2] || 'what Codex CLI may do without asking') + '. Shift+Tab in the message box cycles it.') : `Permission mode: what ${ag ? 'Antigravity CLI' : 'Claude Code'} may do without asking. Shift+Tab in the message box cycles it.`}">${composerIcons.shield}<select data-permselect data-mode="${esc(m)}" aria-label="Permission mode">${modes.map(([v, l]) => `<option value="${v}" ${v === m ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`; };
export const autoChip = (s, who = 'OMP') => `<button class="model-chip auto-chip ${s.autoApprove ? 'on' : ''}" data-act="autoApprove" aria-label="${s.autoApprove ? 'Auto-approve is on' : 'Ask first: approvals wait for you'}" title="${s.autoApprove ? `Auto-approve: ${who}'s tool-approval and computer-control prompts are answered with Approve. Questions and provider safety checks still ask you.` : `Ask first: ${who}'s approval prompts wait for you. Press to approve them automatically.`}">${s.autoApprove ? composerIcons.check : composerIcons.shield} <span>${s.autoApprove ? 'Auto-approve' : 'Ask first'}</span></button>`;
export function openThinkMenu(btn) {
  closeThinkMenu();
  const ctx = pickerCtx();
  if (!ctx) return;
  const levels = thinkLevels(ctx.model, ctx.session);
  const def = splitSel(S.models?.roles?.default || '').thinking || S.models?.defaultThinking || '';
  const el = document.createElement('div');
  el.id = 'thinkMenu'; el.className = 'think-menu';
  el.innerHTML = `<div class="tm-head">Reasoning</div><button data-thinkset="" class="${!ctx.thinking ? 'sel' : ''}">Default${def ? ` <small>${esc(def)}</small>` : ''}</button>`
    + levels.map(l => `<button data-thinkset="${esc(l)}" class="${ctx.thinking === l ? 'sel' : ''}">${esc(l)}</button>`).join('');
  document.body.appendChild(el);
  placeMenu(el, btn);
  el._ctx = ctx; el._btn = btn;
  (el.querySelector('.sel') || el.querySelector('button'))?.focus();
}
// ✦ and ⚑ menus: beside the chip, above it when there is room, and always inside the visible area, so a landscape phone
// (or an open touch keyboard, which shrinks the visual viewport) never pushes the menu off-screen; taller menus scroll.
export function placeMenu(el, btn) {
  const vv = window.visualViewport, vw = vv?.width ?? innerWidth, vh = vv?.height ?? innerHeight, ox = vv?.offsetLeft ?? 0, oy = vv?.offsetTop ?? 0;
  el.style.maxHeight = Math.max(120, vh - 16) + 'px';
  const r = btn.getBoundingClientRect();
  el.style.left = Math.max(ox + 8, Math.min(r.left, ox + vw - el.offsetWidth - 8)) + 'px';
  const below = r.top - oy < el.offsetHeight + 12;
  el.style.top = Math.max(oy + 8, Math.min(below ? r.bottom + 6 : r.top - el.offsetHeight - 6, oy + vh - el.offsetHeight - 8)) + 'px';
}
// ✦ and ⚑ menus; closing hands focus back to the chip when it was inside the menu.
export const closeThinkMenu = () => document.querySelectorAll('#thinkMenu, #advMenu').forEach(m => { const back = m.contains(document.activeElement) && m._btn; m.remove(); if (back?.isConnected) back.focus(); });
export const defaultLabel = () => { const d = splitSel(S.models?.roles?.default || ''); return d.sel ? `Default · ${modelLabel(d.sel, d.thinking || S.models.defaultThinking)}` : 'OMP default'; };

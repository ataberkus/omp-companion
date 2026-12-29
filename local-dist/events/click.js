// Clicks: one listener for the whole page.
import {
  askConfirmation, closeCtx, closeMenu, closeMenus, closeModal, crossEngineUI, diskAct, messageSearch, pushSettings,
  refreshJobs, renderDisk, renderTools, wtTools,
} from '../app/services.js';
import { refreshNative } from '../app/sync.js';
import { CHANGES_MODES, notesAll, saveLS } from '../changes/review.js';
import { openPdf } from '../composer/pdf.js';
import { openQueueView, queueViewClick } from '../composer/queue-viewer.js';
import { queuedAction, renderQueue, saveQueueOpen, saveSteer, steerCommand } from '../composer/queue.js';
import { send } from '../composer/send.js';
import { pickSlash } from '../composer/slash.js';
import { api } from '../core/api.js';
import { $, reduceMotion } from '../core/format.js';
import { HOTKEYS } from '../core/hotkeys.js';
import { S } from '../core/state.js';
import { doTakeover } from '../engines/live.js';
import { pickEngine } from '../engines/status.js';
import { runAction } from './actions.js';
import { openPlugins } from '../extensions/extras.js';
import { goFolder } from '../home/folders.js';
import { newSession } from '../home/new-session.js';
import { splitSel, thinkSet, toggleFav } from '../models/catalog.js';
import {
  closePicker, hasLevels, openPicker, pickModel, pickerHi, renderPicker, renderThink,
} from '../models/picker.js';
import { closeThinkMenu } from '../models/thinking-menu.js';
import { pickSwitcher } from '../palette/palette.js';
import { bgJobs, bgSession, loadBg } from '../panel/activity.js';
import { advisorAction, bgFile } from '../panel/advisor.js';
import { btwState } from '../panel/btw.js';
import { openPlanReview, togglePlan } from '../panel/plan-review.js';
import { NEXT_STATUS, editTodos } from '../panel/plan.js';
import { openSub, openSubSteer, stopSubagent } from '../panel/subagent.js';
import { closeUsage } from '../panel/usage.js';
import { PANEL_KEYS, panelInput } from '../questions/custom-panel.js';
import { answerQuestion, askAnswer } from '../questions/questions.js';
import { chooseAccount, editLast, regenerate, sessionAction } from '../sessions/actions.js';
import { doBranch, treeGo, treeMenu } from '../sessions/branching.js';
import { saveLaunch } from '../sessions/launch-options.js';
import { setArchived, setPinned } from '../sessions/marks.js';
import { current, openItem, openItemTab } from '../sessions/model.js';
import { openFile } from '../sessions/open-file.js';
import { setDensity, setSpellcheck, setTheme } from '../settings/appearance.js';
import { pickMapModel, saveSetting } from '../settings/controls.js';
import { saveHotkey } from '../settings/hotkeys-section.js';
import { redrawRow } from '../settings/page.js';
import { savePlugin } from '../settings/plugins.js';
import { renderList } from '../sidebar/list.js';
import { openRowMenu, openWsMenu, wsAction } from '../sidebar/menus.js';
import { setNav } from '../sidebar/navigation.js';
import { setEngineFilter, setFilter, setFocus, toggleCollapsed } from '../sidebar/organize.js';
import { swipeEnd } from '../sidebar/swipe.js';
import { jumpToPrompt } from '../thread/prompt-rail.js';
import { update } from '../thread/view.js';
import { copy, copyBlock } from '../ui/clipboard.js';
import { toast } from '../ui/toast.js';
import { cancelCopy, deleteConversation, deleteRowWorktree, worktreeAct } from '../worktrees/finish.js';

/** Wires this module's listeners and applies its saved state. app.js calls it once at startup. */
export function initClick() {
  document.addEventListener('click', async e => {
    const t = e.target;
    if (crossEngineUI.actions(e)) return;
    if (pushSettings.onClick(e)) return;
    wtTools.onClick(e);
    const searchPage = t.closest('[data-search-page]');
    if (searchPage) return messageSearch.navigate(searchPage.dataset.searchPage);
    const planToggle = t.closest('[data-plan-toggle]'), planReview = t.closest('[data-plan-review]');
    if (planToggle) { closeMenu(planToggle.closest('.menu')); togglePlan(planToggle.dataset.planToggle); return; }
    const pluginOpen = t.closest('[data-plugin-open]');
    if (pluginOpen) { openPlugins(pluginOpen.dataset.pluginOpen, pluginOpen); return; }
    if (planReview) { closeMenu(planReview.closest('.menu')); openPlanReview(planReview.dataset.planReview); return; }
    // A sent or queued message's PDF chip opens the stored file in a new tab, synchronously in the click (see openPdf).
    const pdfOpen = t.closest('[data-pdf-open]');
    if (pdfOpen) { e.preventDefault(); openPdf(pdfOpen.dataset.pdfOpen, pdfOpen.dataset.name); return; }
    const of = t.closest('[data-open-file]');
    if (of) { e.preventDefault(); e.stopPropagation(); openFile(of.dataset.openFile, +of.dataset.line || 0); return; }
    const sst = t.closest('[data-substop]'), sse = t.closest('[data-substeer]');
    if (sst) { e.preventDefault(); stopSubagent(sst.dataset.substop, !!sst.dataset.subclaude); return; }
    if (sse) { e.preventDefault(); openSubSteer(sse.dataset.substeer); return; }
    const wa = t.closest('[data-wtact]');
    if (wa) { worktreeAct(wa); return; }
    const bt = t.closest('[data-btwtopic]');
    if (bt) { const st = btwState(current().id); st.topic = bt.dataset.btwtopic; st.history = false; update(); return; }
    // Changes view: Edits / Working tree / Commits, and comments on diff lines.
    const chm = t.closest('[data-chmode]');
    if (chm) { S.changesMode = CHANGES_MODES.includes(chm.dataset.chmode) ? chm.dataset.chmode : 'edits'; saveLS('omp-changes', { mode: S.changesMode }); S.noteEdit = null; S.lastSig = ''; update(); return; }
    const cm = t.closest('[data-commit]'), cmc = current();
    if (cm && cmc.kind === 'changes') {
      e.preventDefault();
      const g = S.gl.get(cmc.parent.slice(2));
      if (g) { g.sel = g.sel === cm.dataset.commit ? '' : cm.dataset.commit; S.lastSig = ''; update(); if (g.sel) document.getElementById('commit-detail')?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }); }
      return;
    }
    const ne = t.closest('[data-note-edit]'), nd = t.closest('[data-note-del]');
    if (ne || nd) {
      const parent = current().parent, list = notesAll[parent] || [], n = list.find(x => x.id === (ne || nd).dataset[ne ? 'noteEdit' : 'noteDel']);
      if (!n) return;
      if (ne) S.noteEdit = { ...n, parent };
      else { list.splice(list.indexOf(n), 1); if (!list.length) delete notesAll[parent]; saveLS('omp-review-notes', notesAll); }
      S.reviewVer++; S.lastSig = ''; update(); return;
    }
    if (t.closest('[data-note-cancel]')) { S.noteEdit = null; S.lastSig = ''; update(); return; }
    const ln = t.closest('.commentable td[data-ln]'), cf = ln?.closest('[data-cpath]'), fd = ln?.closest('[data-cedit]'), cc = current();
    if (ln && cf && fd && cc.kind === 'changes' && cc.parent.startsWith('s:') && !String(window.getSelection?.() || '')) {
      const [side, line] = ln.dataset.ln.split(':');
      S.noteEdit = { parent: cc.parent, path: cf.dataset.cpath, edit: fd.dataset.cedit, side, line: +line, text: '' };
      S.lastSig = ''; update(); return;
    }
    if (t.closest('#picker')) {
      const P = S.picker;
      if (t.closest('[data-pclose]')) { closePicker(); return; }
      const qk = t.closest('[data-pquick]');
      if (qk) { const it = P.quick[+qk.dataset.pquick]; if (it) { const ctx = P.ctx; closePicker(); ctx.apply(it.sel, it.thinking); } return; }
      if (t.closest('[data-puse]')) { pickModel(P.hi); return; }
      const fav = t.closest('[data-fav]');
      if (fav) {
        // Touch: favoriting adds or drops a Favorites section, so keep the selected row by identity, not position.
        const keep = P.touch && P.flat[P.hi], tap = P.touch && P.flat[P.tapped];
        toggleFav(fav.dataset.fav); const top = $('#pickerList').scrollTop; renderPicker(); $('#pickerList').scrollTop = top;
        const at = r => r ? P.flat.findIndex(x => x.sel === r.sel && x.thinking === r.thinking && !!x.isDefault === !!r.isDefault) : -1;
        if (keep && S.picker === P) { const i = at(keep); if (i >= 0) pickerHi(i); P.tapped = at(tap); }
        return;
      }
      const row = t.closest('[data-pi]'), prov = t.closest('[data-prov]'), th = t.closest('[data-think]');
      // Touch: the first tap on a row with reasoning levels selects it (levels and "Use model" follow); a second tap applies.
      if (row) { const i = +row.dataset.pi; if (P.touch && e.detail && P.tapped !== i && hasLevels(P.flat[i])) { P.tapped = i; pickerHi(i); } else pickModel(i); }
      // Keyboard activation (detail 0) keeps focus on the chip via keepFocus; a pointer click returns to the search box,
      // except on touch, where focusing it would raise the on-screen keyboard.
      else if (prov) { P.provider = prov.dataset.prov; P.hi = 0; P.tapped = -1; renderPicker(); if (e.detail && !P.touch) $('#pickerQ').focus(); }
      else if (th) { P.thinking = th.dataset.think; const k = P.flat[P.hi]?.sel; if (k) P.mem[k] = P.thinking; renderThink(); if (e.detail && !P.touch) $('#pickerQ').focus(); }
      else if (!t.closest('.picker')) closePicker();
      return;
    }
    if (t.closest('#modal')) {
      const qd = t.closest('[data-qvnav],[data-qvraw],[data-qvedit],[data-qvsend],[data-qvremove],[data-qvcopy],[data-qvsave],[data-qvcancel],[data-qvrequeue],[data-qvreload]');
      if (qd) { queueViewClick(qd); return; }
      const mc = t.closest('[data-copy]');
      if (mc) { copyBlock(mc); return; }
      // The backdrop only dismisses a dialog with nothing typed into it.
      const dirty = [...t.closest('#modal').querySelectorAll('textarea,input:not([type=checkbox]):not([type=radio])')].some(f => f.value.trim());
      if ((t.id === 'modal' && !dirty) || t.closest('[data-modal-close]')) closeModal();
      const br = t.closest('[data-branch]'), lg = t.closest('[data-login]'), ac = t.closest('[data-account]');
      if (br) doBranch(br.dataset.branch);
      const tm = t.closest('[data-treemenu]'), go = t.closest('[data-treego]');
      if (tm) treeMenu(tm);
      if (go) treeGo(go.dataset.treego, go.hasAttribute('data-summarize'));
      if (t.closest('[data-copytext]')) { const field = $('#modal textarea'); field.select(); copy(field.value); }
      if (lg) { closeModal(); sessionAction({ type: 'login', provider: lg.dataset.login }); }
      if (ac) chooseAccount(ac.dataset.provider, ac.dataset.account);
      const sw = t.closest('[data-switch]');
      if (sw && !sw.disabled) { $('#modal').querySelectorAll('[data-switch]').forEach(b => { b.disabled = true; }); sessionAction({ type: 'switch_session', file: sw.dataset.switch }, { timeout: 70000 }).then(ok => { if (ok) { closeModal(); S.lastSig = ''; refreshNative(); toast('Switched session'); } else $('#modal')?.querySelectorAll('[data-switch]').forEach(b => { b.disabled = false; }); }); }
      if (t.closest('[data-launch-clear]')) saveLaunch(t.closest('form'), true);
      // The takeover dialog's buttons (and Enter / Shift+Enter, which click them): handled here, since a click in a dialog
      // never reaches the data-act dispatch below.
      const tg = t.closest('[data-act="takeoverGo"]');
      if (tg) { const tk = tg.closest('#modal')._takeover; closeModal(); if (tk) doTakeover(tk, tg.dataset.when === 'idle' ? 'idle' : 'now'); else toast('This session is no longer open in a terminal.', 'err'); }
      return;
    }
    const sl = t.closest('[data-slash]');
    if (sl) { pickSlash(sl.dataset.slash); return; }
    const pf = t.closest('[data-pref]');
    if (pf) { closeMenu(pf.closest('.menu')); sessionAction({ type: 'pref', key: pf.dataset.pref, value: JSON.parse(pf.dataset.value) }); return; }
    const choice = t.closest('[data-uichoice]');
    if (choice) {
      const { uichoice: id, uivalue: value } = choice.dataset, c = current(), sid = choice.closest('[data-session]')?.dataset.session || c.id;
      const q = S.store?.sessions.find(x => x.id === sid)?.uiRequests?.find(r => r.id === id);
      answerQuestion(id, q?.method === 'ask' ? askAnswer(q, [value]) : { value }, choice);
      return;
    }
    const yesNo = t.closest('[data-uiconfirm]');
    if (yesNo) { answerQuestion(yesNo.dataset.uiconfirm, { confirmed: yesNo.dataset.confirmed === 'true' }, yesNo); return; }
    const cancelQuestion = t.closest('[data-uicancel]');
    if (cancelQuestion) { answerQuestion(cancelQuestion.dataset.uicancel, { cancelled: true }, cancelQuestion); return; }
    const panelKey = t.closest('[data-uikeys]');
    if (panelKey) { panelInput(panelKey.dataset.uikeys, PANEL_KEYS[panelKey.dataset.key]); return; }
    const steerAct = t.closest('[data-steeract]');
    if (steerAct) {
      const id = steerAct.dataset.id;
      if (steerAct.dataset.steeract === 'edit_steer') {
        const old = S.store.sessions.find(s => s.id === current().id)?.messages?.find(m => m.id === id)?.text || '';
        S.editSteer = { id, text: old, focus: true }; S.lastSig = ''; update();
      } else if (steerAct.dataset.steeract === 'resend') {
        // A message the turn ended before reading (Not delivered): sent as written, a steer while the session runs.
        const c = current(), m = c.kind === 'session' ? S.store.sessions.find(s => s.id === c.id)?.messages?.find(x => x.id === id) : null;
        if (m) send(undefined, m.pdfs?.length && m.text === 'PDF attached' ? '' : m.text, m.pdfs?.length ? m.pdfs : undefined);
      } else { steerAct.disabled = true; steerCommand('cancel_steer', id); }
      return;
    }
    const msgAct = t.closest('[data-msgact]');
    if (msgAct) {
      if (msgAct.disabled) return;
      msgAct.disabled = true;
      const act = msgAct.dataset.msgact;
      Promise.resolve(act === 'edit' ? editLast() : act === 'regenerate' ? regenerate() : doBranch(msgAct.dataset.entry)).finally(() => { msgAct.disabled = false; });
      return;
    }
    const steerSave = t.closest('[data-steersave]');
    if (steerSave) { saveSteer(steerSave); return; }
    if (t.closest('[data-steerclose]')) { S.editSteer = null; S.lastSig = ''; update(); return; }
    // A queued message's preview opens it in full; its pencil opens it straight in the editor.
    const qview = t.closest('[data-qview]'), qedit = t.closest('[data-qedit]');
    if (qview || qedit) { openQueueView(qview ? qview.dataset.qview : qedit.dataset.qedit, !!qedit); return; }
    if (t.closest('[data-qtoggle]')) { S.queueOpen.has(S.view) ? S.queueOpen.delete(S.view) : S.queueOpen.add(S.view); saveQueueOpen(); renderQueue(S.store.sessions.find(s => s.id === current().id)); return; }
    const qsend = t.closest('[data-qsend]');
    if (qsend) { qsend.disabled = true; queuedAction('send_follow_up', qsend.dataset.qsend); return; }
    const qremove = t.closest('[data-qremove]');
    if (qremove) { if (await askConfirmation('Remove this queued message? It has not been sent to OMP.')) queuedAction('cancel_follow_up', qremove.dataset.qremove); return; }
    const ld = t.closest('[data-desc], .set-desc.long');
    if (ld) { const key = ld.closest('[data-row]')?.dataset.row; if (key == null) return; S.set.descOpen.has(key) ? S.set.descOpen.delete(key) : S.set.descOpen.add(key); redrawRow(key); return; }
    const aa = t.closest('[data-advact]');
    if (aa) {
      if (aa.dataset.advact === 'status') advisorAction('status');
      else { closeThinkMenu(); const role = splitSel(S.advCfg?.model || ''); openPicker({ model: role.sel, thinking: role.thinking, allowDefault: false, apply: (sel, th) => { thinkSet(sel, th); advisorAction('model', sel + (th ? ':' + th : '')); } }); }
      return;
    }
    const ts = t.closest('[data-thinkset]');
    if (ts) { const ctx = $('#thinkMenu')._ctx; closeThinkMenu(); ctx.apply(ctx.model, ts.dataset.thinkset); return; }
    if (!t.closest('#thinkMenu, #advMenu, [data-act="thinkMenu"], [data-act="advMenu"]')) closeThinkMenu();
    if (!t.closest('#usagePanel, [data-act="usage"]')) closeUsage();
    const sg = t.closest('[data-setgroup]');
    if (sg) { e.preventDefault(); document.getElementById('sg-' + sg.dataset.setgroup)?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }); return; }
    const sr = t.closest('[data-setreset]');
    if (sr) { saveSetting(sr.dataset.setreset, null, true); return; }
    const hr = t.closest('[data-hotkeyreset]');
    if (hr) { saveHotkey(hr.dataset.hotkeyreset, HOTKEYS.find(h => h[0] === hr.dataset.hotkeyreset)[3]); return; }
    const pa = t.closest('[data-pluginaction]');
    if (pa) { if (pa.dataset.pluginaction === 'uninstall' && !await askConfirmation(`Uninstall ${pa.dataset.plugin}?`)) return; savePlugin(pa.dataset.pluginaction, pa.dataset.plugin); return; }
    const mm = t.closest('[data-mmkey]');
    if (mm) { pickMapModel(mm.dataset.mmkey, mm.dataset.mmname); return; }
    const md = t.closest('[data-mmdel]');
    if (md) { const x = S.set.data?.settings.find(s => s.key === md.dataset.mmdel); if (!x) return; const v = { ...(x.value || {}) }; delete v[md.dataset.mmname]; saveSetting(md.dataset.mmdel, v); return; }
    const dm = t.closest('[data-diffmode]');
    if (dm) { S.diffMode = dm.dataset.diffmode; try { localStorage.setItem('omp-diff-mode', S.diffMode); } catch {} S.lastSig = ''; $('#topbar')._html = ''; update(); return; }
    const prompt = t.closest('[data-prompt]');
    if (prompt) { jumpToPrompt(prompt.dataset.prompt); return; }
    const jump = t.closest('[data-jump]');
    if (jump) { e.preventDefault(); document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }); return; }
    const sub = t.closest('[data-sub]');
    if (sub) { openSub(sub.dataset.sub); return; }
    const subName = t.closest('[data-subname]');
    if (subName) {
      const e2 = S.bg.get(bgFile());
      const { subname, subcall } = subName.dataset;
      const j = bgJobs(e2?.data, bgSession()).find(x => x.transcript && ((subname && x.id === subname) || (subcall && (x.id === subcall || x.live?.parentToolCallId === subcall))));
      if (j) openSub(j.transcript); else { toast('That subagent transcript is not available yet.'); loadBg(bgFile(), true); }
      return;
    }
    // Clicking the job card body (not a button/details) opens the subagent transcript.
    const jobCard = !t.closest('button, summary, .job-acts') && t.closest('.job[data-key]');
    if (jobCard) {
      const id = jobCard.dataset.key.replace(/^job:/, '');
      const e2 = S.bg.get(bgFile());
      const j = bgJobs(e2?.data, bgSession()).find(x => x.id === id);
      if (j?.type === 'bash') { /* bash jobs have no transcript to open */ }
      else if (j?.transcript) openSub(j.transcript);
      else { toast('Subagent transcript is not available yet.'); loadBg(bgFile(), true); }
      return;
    }
    if (!t.closest('.menu,#themeBtn')) closeMenus();
    const copyBtn = t.closest('[data-copy]');
    if (copyBtn) { copyBlock(copyBtn); return; }
    const ct = t.closest('[data-copy-text]');
    if (ct) { copy(ct.dataset.copyText); closeMenu(ct.closest('.menu')); return; }
    const ns = t.closest('[data-new-session]');
    if (ns) { closeCtx(); newSession(ns.dataset.newSession); return; }
    const fo = t.closest('[data-focus]');
    if (fo) { setFocus(fo.dataset.focus); return; }
    const wm = t.closest('[data-wsmenu]');
    if (wm) { const open = $('#ctxMenu')?._ws === wm.dataset.wsmenu; closeCtx(); if (!open) openWsMenu(wm); return; }
    const wsa = t.closest('[data-wsact]');
    if (wsa) { closeCtx(); wsAction(wsa.dataset.wsact, wsa.dataset.path, wsa.dataset.color); return; }
    const swi = t.closest('[data-swi]');
    if (swi) { pickSwitcher(Number(swi.dataset.swi)); return; }
    const gl = t.closest('[data-group]');
    if (gl) {
      if (Date.now() - S.groupDragEnd < 400) return; // the click that may trail a header drag is not a collapse
      toggleCollapsed(gl.dataset.group); return;
    }
    const rm = t.closest('[data-rowmenu]');
    if (rm) { e.preventDefault(); const open = $('#ctxMenu')?._row === rm.dataset.rowmenu; closeCtx(); if (!open) openRowMenu(rm); return; }
    const ar = t.closest('[data-archive]');
    if (ar) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); setArchived(ar.dataset.archive, !ar.dataset.restore); return; }
    const pn = t.closest('[data-pin]');
    if (pn) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); setPinned(pn.dataset.pin, !pn.dataset.unpin); return; }
    const cx = t.closest('[data-copycancel]');
    if (cx) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); cancelCopy(cx.dataset.copycancel); return; }
    const wd = t.closest('[data-wtdelete]');
    if (wd) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); deleteRowWorktree(wd.dataset.wtdelete); return; }
    const cd = t.closest('[data-convdelete]');
    if (cd) { e.preventDefault(); if (t.closest('#ctxMenu')) closeCtx(); deleteConversation(cd.dataset.convdelete); return; }
    const nt = t.closest('[data-newtab]');
    if (nt) { closeCtx(); openItemTab(nt.dataset.newtab); return; }
    closeCtx();
    // Messages and jobs also carry data-key (render keying); only session rows navigate.
    const op = t.closest('[data-open]');
    if (op) { S.replyTo = 'reply' in op.dataset ? op.dataset.open : ''; openItem(op.dataset.open); return; }
    const rmo = t.closest('[data-railmore]');
    if (rmo) { const k = rmo.dataset.railmore; if (!S.railOpen.delete(k)) S.railOpen.add(k); renderList(); return; }
    const item = t.closest('.item[data-key],.inbox-row[data-key]');
    if (item) { if (Date.now() - swipeEnd < 450) return; openItem(item.dataset.key); return; }
    const go = t.closest('[data-go]');
    if (go) { goFolder(go.dataset.go); return; }
    if (t.closest('[data-page]')) { closeMenus(); if ($('#app').classList.contains('nav-open')) setNav(false, true); }
    const f = t.closest('[data-filter]');
    if (f) { setFilter(f.dataset.filter); return; }
    const ef = t.closest('[data-engine-filter]');
    if (ef) { setEngineFilter(ef.dataset.engineFilter); return; }
    const th = t.closest('[data-theme-pick]');
    if (th) { setTheme(th.dataset.themePick); return; }
    const dn = t.closest('button[data-density]');
    if (dn) { setDensity(dn.dataset.density); return; }
    const sp = t.closest('button[data-spellcheck]');
    if (sp) { setSpellcheck(sp.dataset.spellcheck === 'true'); return; }
    const ep = t.closest('[data-engine-pick]');
    if (ep) { if (!ep.disabled) pickEngine(ep.dataset.enginePick); return; }
    const tl = t.closest('[data-tool]');
    if (tl) { e.preventDefault(); Object.assign(S.tools, { tool: tl.dataset.tool, action: '', values: {} }); renderTools(); return; }
    const ta = t.closest('[data-toolaction]');
    if (ta) { S.tools.action = ta.dataset.toolaction; S.tools.values = {}; renderTools(); return; }
    const dk = t.closest('[data-disk]');
    if (dk) { diskAct(dk); return; }
    const ds = t.closest('[data-disksel]');
    if (ds) { S.disk.sel[ds.checked ? 'add' : 'delete'](ds.dataset.disksel); renderDisk(); return; }
    const js = t.closest('[data-jobstop]');
    if (js) { js.disabled = true; api('/cli/stop', { id: js.dataset.jobstop }).then(refreshJobs, err => toast(err.message, 'err')); return; }
    const td = t.closest('[data-todo]');
    if (td) { const [p, i] = td.dataset.todo.split(':').map(Number); editTodos(phases => { const task = phases[p]?.tasks?.[i]; if (!task) return; task.status = NEXT_STATUS[task.status] || 'pending'; delete task.blocker; }); return; }
    const a = t.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act, c = current();
    // The composer's + closes once something in it is chosen. The advisor's own menu opens beside it.
    if (act !== 'menu' && act !== 'advMenu') closeMenu(a.closest('.plus-menu,.host-menu,.tab-menu'));
    return runAction(act, { e, t, a, act, c });





















































































































































































































































  });
}

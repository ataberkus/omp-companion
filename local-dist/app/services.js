// Creates the features that take their dependencies as arguments. app.js loads this module first.
import { bodyCache, partSets } from '../activity/rows.js';
import { main, route } from './router.js';
import { refresh } from './sync.js';
import { renderAttachments } from '../composer/attachment-preview.js';
import { updateComposer } from '../composer/composer.js';
import { createDrafts } from '../composer/drafts.js';
import { autosize } from '../composer/layout.js';
import { createPredict } from '../composer/predict.js';
import { plain } from '../composer/voice.js';
import { api } from '../core/api.js';
import { lean, lowData } from '../core/device.js';
import { $, esc } from '../core/format.js';
import { createRevisions } from '../core/revisions.js';
import { S } from '../core/state.js';
import { createCrossEngineUI } from '../engines/cross-engine.js';
import { usd4 } from '../engines/labels.js';
import { engineView } from '../engines/views.js';
import { closePicker } from '../models/picker.js';
import { closeThinkMenu } from '../models/thinking-menu.js';
import { closeUsage } from '../panel/usage.js';
import { current, openItem } from '../sessions/model.js';
import { showMathPreview } from '../settings/appearance.js';
import { webPushSettings } from '../settings/web-push.js';
import { setNav } from '../sidebar/navigation.js';
import { createMarkdown } from '../thread/markdown.js';
import { createMessageSearch } from '../thread/message-search.js';
import { createThreadView } from '../thread/thread-view.js';
import { jumpLatest, update } from '../thread/view.js';
import { createAutomationsUI } from '../tools/automations.js';
import { createScreen } from '../tools/screen.js';
import { createSpend } from '../tools/spend.js';
import { createTools } from '../tools/tools.js';
import { keepFocus, setIfChanged } from '../ui/dom-patch.js';
import { createLayers } from '../ui/layers.js';
import { SKEL_SET } from '../ui/skeleton.js';
import { toast } from '../ui/toast.js';
import { worktreeTools } from '../worktrees/worktree-setup.js';

export const { highlight, mathInline, md } = createMarkdown({ onMathReady() {
  bodyCache.clear(); partSets.clear(); S.lastSig = ''; update(); showMathPreview();
} });
export const { modal, closeModal, toggleMenu, closeMenu, closeMenus, contextMenu, showContextMenu, closeCtx,
  ask, askText, askConfirmation, cancelChoice, overlayOpen, layerKey } = createLayers({
    $, S, esc, toast, closePicker, closeThinkMenu: () => closeThinkMenu(), closeUsage,
  });
export const messageSearch = createMessageSearch({
  S, api, modal, closeModal, toast, engineName: id => engineView(id).name, openItem, setNav, update, jumpLatest,
  markReading() { thread.markReading(); },
});
export const { drafts, saveDraft, pullDraft, draftKnown, retryDrafts, backupDrafts, flushDrafts, forgetDraft, waitForDrafts } = createDrafts({
  S, api,
  changedDraft(text) {
    const input = $('#input');
    if (input && input.value !== text) { input.value = text; autosize(input); }
    update(); renderAttachments();
  },
});

export const thread = createThreadView({ S, api, toast, update, current, lean, lowData, messageSearch });

export const { keepSpaceAccept, renderGhost, ghostObserver, predictWord, acceptGhost, dismissGhost } = createPredict({ S, api, current, drafts, autosize, updateComposer });

export const { buildTools, refreshJobs, openTool, renderTools, renderToolNav, runTool, fmtSize, renderDisk, diskAct } = createTools({ S, api, toast, askConfirmation, current, SKEL_SET, main, route, setIfChanged, plain });

export const { spendModelRows, buildSpend, loadSpend } = createSpend({ S, api, current, SKEL_SET, main, usd4, keepFocus });

export const { buildScreen, loadScreenInfo, screenConnect, screenDisconnect, leaveScreen, renderScreen } = createScreen({ S, api, toast, current, main });
// The session list arrives as changes too (store=<epoch>.<rev>): the summaries changed after that rev, the session order
// when it changed and the store's other fields (top) when they changed; the rest are the summaries already held. A reply
// without sx (an older companion) is the whole store. Null when the changes don't fit what is held: the caller polls
// the whole list instead.
export const { mergeStore, mergeTx, quiet } = createRevisions({ S, isStuck: thread.isStuck, pageLoads: thread.pageLoads });
export const pushSettings = webPushSettings({ $, S, api, esc, modal, toast });
export const tasksUI = createAutomationsUI({ S, api, modal, askConfirmation, toast, current, refresh });
export const crossEngineUI = createCrossEngineUI({ $, esc, S, api, modal, closeModal, askConfirmation, ask, toast, current, refresh, openItem });
export const wtTools = worktreeTools({ $, S, esc, toast, modal, closeModal, askConfirmation, api, refresh });

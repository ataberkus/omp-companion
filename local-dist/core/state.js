// The dashboard's shared state S, filled from what this browser saved, and the access token it starts with.

export const KEY = 'omp-web-token';
export const newInbox = () => ({ limits: {}, scroll: 0 });
export const S = {
  token: '', store: null, native: [], online: null, filter: 'all', search: '', groupBy: 'project', groupDrag: null, groupDragEnd: 0,
  railOpen: new Set(), // workspaces whose older sessions the sidebar shows too
  startFocus: false, replyTo: '', // the message box to focus once the inbox, or the session with this key, is on screen
  tx: null, // the viewed transcript as last merged: { session, epoch, rev, messages } (see mergeTx)
  txPrev: new Map(), // session → its transcript as last merged, for the sessions viewed just before (see mergeTx)
  sx: null, // the session summaries and other store fields as last merged: { epoch, rev, top, order, sessions } (see mergeStore)
  previews: new Map(), home: { roots: null, recent: null, listing: null, filter: '', isolate: false, prompt: '' },
  inbox: newInbox(),
  // queueOpen: the session views whose queue box lists every queued message (kept for this browser tab's session).
  attachments: [], queueOpen: (() => { try { return new Set(JSON.parse(sessionStorage.getItem('omp-queue-open') || '[]')); } catch { return new Set(); } })(), view: '', lastSig: '', nativeAt: 0,
  models: null, picker: null, nativeChoice: new Map(), nativeAdv: new Map(), expandAll: false,
  bg: new Map(), subs: new Map(), subParent: new Map(), sideOpen: true, sideTab: 'plan', finishedOpen: false, sideCounts: null, ompUpdate: { status: 'idle' },
  noticeSeen: new Map(), cmds: new Map(), cmdsLoading: new Set(), slash: null,
  planBusy: new Set(), planSubmitted: new Set(),
  enhance: new Map(), // view → { id, original, model, step } while an enhance runs
  enhanceFail: new Map(), // view → why its last enhance failed, on its draft until the draft is sent or enhanced again
  // view → { original, enhanced, mode: 'undo' | 'redo' | 'offer' } once an enhance lands: the composer's Undo/Redo
  // control, which outlives toasts and survives view switches until the draft is sent, discarded or the control dismissed.
  enhanceUndo: new Map(),
  // view → its in-flight send: { text, imagePreview, queued, at } for a composer message, {} for other prompts. Keyed by
  // view, so a send still going out to one session never blocks another session's composer.
  sending: new Map(),
  ownDrafts: new Map(), // draft-session view → { home, seq } for those New-session Enhance moved a draft into
};
S.sideOpen = innerWidth > 1100;
try { const v = localStorage.getItem('omp-side'); if (v && innerWidth > 1100) S.sideOpen = v === '1'; } catch {}
S.home.model = ''; S.home.thinking = '';
// Claude Code sessions open in a terminal (pollLive): the last answer, its ETag, the takeovers this page asked to wait for
// the turn, and the viewed history rows' transcript validators.
S.live = { rev: 0, sessions: {}, taken: {} }; S.liveTag = { tag: '' }; S.liveAt = 0; S.liveReady = false; S.agyLive = { rev: 0, sessions: {}, taken: {} }; S.agyLiveTag = { tag: '' }; S.agyLiveAt = 0; S.agyLiveReady = false; S.codexLive = { rev: 0, sessions: {}, taken: {} }; S.codexLiveTag = { tag: '' }; S.codexLiveReady = false; S.ompLive = { rev: 0, sessions: {}, taken: {} }; S.ompLiveTag = { tag: '' }; S.ompLiveReady = false; S.takeoverAsked = new Set(); S.previewTags = new Map(); S.previewLive = new Set(); S.previewAt = 0; S.takingOver = false;
try { S.expandAll = localStorage.getItem('omp-expand-activity') === '1'; S.diffMode = localStorage.getItem('omp-diff-mode') || ''; S.groupBy = localStorage.getItem('omp-group-by') || 'project'; S.finishedKind = localStorage.getItem('omp-finished-kind') || 'all'; } catch {}
// Per-device UI memory: the status filter and the side panel's tab (sidebar width, folding, grouping, engine and
// focus are kept beside their own setters).
try { const f = localStorage.getItem('omp-filter'); if (['all', 'active', 'panel', 'archived'].includes(f)) S.filter = f; const t = localStorage.getItem('omp-side-tab'); if (t === 'plan' || t === 'activity') S.sideTab = t; } catch {}
S.advReviews = true; S.advImportant = false; S.advHidden = false;
try { S.advReviews = localStorage.getItem('omp-adv-reviews') !== '0'; S.advImportant = localStorage.getItem('omp-adv-important') === '1'; S.advHidden = localStorage.getItem('omp-adv-hidden') === '1'; } catch {}
// Phones: the composer shrinks to one row while OMP works (omp-compact-composer, on unless '0'); plugins hidden from the
// status strip above it (omp-hidden-plugins, a JSON array of extension keys). Per device, like the other omp- keys.
S.compactComposer = true; S.hiddenPlugins = new Set();
try { S.compactComposer = localStorage.getItem('omp-compact-composer') !== '0'; const h = JSON.parse(localStorage.getItem('omp-hidden-plugins') || '[]'); if (Array.isArray(h)) S.hiddenPlugins = new Set(h.map(String)); } catch {}
// Prompt boxes (composer, New session prompt, steer/queued edits, handoff, …) skip the browser's spell check: prompts
// are full of paths and identifiers it underlines as errors. omp-spellcheck '1' turns it back on, per device.
S.spellcheck = false;
try { S.spellcheck = localStorage.getItem('omp-spellcheck') === '1'; } catch {}
export const spell = () => ` data-prompt spellcheck="${S.spellcheck}"`;
// Over Tailscale, or with OMP_WEB_NO_TOKEN, the companion puts a token in the page, so nothing asks for it.
export const metaToken = document.querySelector('meta[name="omp-token"]')?.content || '';
S.token = metaToken;
if (!S.token) try { S.token = sessionStorage.getItem(KEY) || ''; } catch {}
// Consume an existing 1.x link once. New links carry no credential.
const hashToken = new URLSearchParams(location.hash.slice(1)).get('token');
if (hashToken) { S.token = hashToken; try { sessionStorage.setItem(KEY, hashToken); } catch {} history.replaceState(null, '', location.pathname); }
// The second engine (companion/claude/claude-runner.mjs): a session with engine 'claude' runs the Claude Code CLI. S.claude is
// GET /api/claude: { found, path, version, login, reason, prefs: { defaultEngine, model, permissionMode }, mcp }.
S.claude = null; S.claudeMcp = null;
S.agy = null; S.agyMcp = null;
// The fourth engine (companion/codex/codex-runner.mjs): GET /api/codex is { found, path, version, outdated, login, reason, home,
// prefs: { defaultEngine, model, effort, permissionMode }, models, mcp, config }.
S.codex = null; S.codexMcp = null; S.codexCfg = null;
// Sidebar engine filter (All / OMP / Claude Code / Antigravity CLI / Codex CLI), kept in this browser.
S.engineFilter = (() => { try { return localStorage.getItem('omp-engine-filter') || 'all'; } catch { return 'all'; } })();

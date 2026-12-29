import { $, esc } from '../core/format.js';

export function createScreen({ S, api, toast, current, main }) {
  // ---------- screen ----------
  // The screen of the PC running the companion, live, with mouse, keyboard and touch sent back to it. Windows only, and off until
  // allowed on the PC itself (tray item or OMP_WEB_SCREEN=1). Frames arrive over a WebSocket as JPEG patches of the area that
  // changed; each drawn frame is acked and the PC sends the next only then, so a slow link gets fewer frames instead of a backlog.
  // The socket opens with a single-use ticket bought with the token: browsers can't send the Authorization header on a WebSocket.
  // Input never fails silently: the PC reports the window keys go to (focus), and every press Windows dropped (dropped): a
  // window running as administrator or a protected app (an antivirus prompt) refuses input from normal apps, and the lock,
  // sign-in and administrator-prompt screens (desktop) refuse it from everyone. The banner over the picture says so and offers
  // what Windows still allows (switching to or minimizing another window); control comes back by itself when it goes.
  const SCREEN_QUALITY = { auto: 'Auto quality', sharp: 'Sharp', fast: 'Fast' };
  const SCREEN_MODS = { ctrl: ['ControlLeft', 'Ctrl'], alt: ['AltLeft', 'Alt'], shift: ['ShiftLeft', 'Shift'], win: ['MetaLeft', 'Win'] };
  // Keys a soft keyboard sends as keydown instead of text; everything else arrives through the hidden field's input events.
  const SCREEN_NAMED = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ...Array.from({ length: 12 }, (_, i) => 'F' + (i + 1))]);
  const SCREEN_TYPE = '\u00a0'; // the hidden field always holds this, so Backspace on an "empty" soft keyboard still has something to delete
  // Every shortcut the Keys row can carry: id → [label, key code, modifiers, group]. The browser on a phone has none of these keys.
  const SCREEN_CATALOG = {
    copy: ['Copy', 'KeyC', ['ctrl'], 'Editing'], paste: ['Paste', 'KeyV', ['ctrl'], 'Editing'], cut: ['Cut', 'KeyX', ['ctrl'], 'Editing'],
    undo: ['Undo', 'KeyZ', ['ctrl'], 'Editing'], redo: ['Redo', 'KeyY', ['ctrl'], 'Editing'], selectAll: ['Select all', 'KeyA', ['ctrl'], 'Editing'],
    save: ['Save', 'KeyS', ['ctrl'], 'Editing'], find: ['Find', 'KeyF', ['ctrl'], 'Editing'], refresh: ['Refresh', 'F5', [], 'Editing'],
    newTab: ['New tab', 'KeyT', ['ctrl'], 'Editing'], closeTab: ['Close tab', 'KeyW', ['ctrl'], 'Editing'], zoomIn: ['Zoom in', 'Equal', ['ctrl'], 'Editing'], zoomOut: ['Zoom out', 'Minus', ['ctrl'], 'Editing'],
    switchApp: ['Switch app', 'Tab', ['alt'], 'Windows'], desktop: ['Desktop', 'KeyD', ['win'], 'Windows'], close: ['Close', 'F4', ['alt'], 'Windows'],
    taskManager: ['Task Manager', 'Escape', ['ctrl', 'shift'], 'Windows'], start: ['Start', 'MetaLeft', [], 'Windows'], taskView: ['Task view', 'Tab', ['win'], 'Windows'],
    run: ['Run', 'KeyR', ['win'], 'Windows'], explorer: ['Files', 'KeyE', ['win'], 'Windows'], settings: ['Settings', 'KeyI', ['win'], 'Windows'],
    snapLeft: ['Snap left', 'ArrowLeft', ['win'], 'Windows'], snapRight: ['Snap right', 'ArrowRight', ['win'], 'Windows'], maximize: ['Maximize', 'ArrowUp', ['win'], 'Windows'],
    minimize: ['Minimize', 'ArrowDown', ['win'], 'Windows'], snip: ['Screenshot', 'KeyS', ['win', 'shift'], 'Windows'], emoji: ['Emoji', 'Period', ['win'], 'Windows'],
    clipHistory: ['Clipboard history', 'KeyV', ['win'], 'Windows'], notifications: ['Notifications', 'KeyN', ['win'], 'Windows'],
    printScreen: ['PrtSc', 'PrintScreen', [], 'Keys'], insert: ['Ins', 'Insert', [], 'Keys'], space: ['Space', 'Space', [], 'Keys'], contextMenu: ['Menu key', 'ContextMenu', [], 'Keys'],
    volDown: ['Volume −', 'AudioVolumeDown', [], 'Keys'], volUp: ['Volume +', 'AudioVolumeUp', [], 'Keys'], mute: ['Mute', 'AudioVolumeMute', [], 'Keys'], playPause: ['Play/Pause', 'MediaPlayPause', [], 'Keys'],
  };
  // The Keys row's shortcuts until the user picks their own (✎): the eleven it always had.
  const SCREEN_KEYSET = ['copy', 'paste', 'cut', 'undo', 'selectAll', 'save', 'find', 'switchApp', 'desktop', 'close', 'taskManager'];
  const SCREEN_PREFS = ['quality', 'monitor', 'viewOnly', 'trackpad', 'keys', 'keyset', 'follow', 'loupe', 'clipAuto', 'hintSeen'];
  // Plain words for why the PC dropped input (helper reasons) and what each touch gesture does in each mode.
  const SCREEN_WHY = {
    elevated: 'It runs as administrator, and Windows doesn\'t let normal apps (like this remote control) send it taps or keys.',
    protected: 'It\'s a protected app, such as security software, and Windows doesn\'t let other apps send it taps or keys.',
  };
  const SCREEN_WHAT = { key: 'key press', typing: 'typing', click: 'tap', 'right-click': 'right-click', 'middle-click': 'middle click', scroll: 'scroll' };
  const SCREEN_GESTURES = {
    direct: [['Tap', 'Click where you tap. Tap twice to double-click.'], ['Touch and hold', 'Right-click (the ring fills, then it clicks).'], ['Drag one finger', 'Drag and select (or scroll, with ↕ Scroll on).'],
      ['Two-finger tap', 'Right-click.'], ['Two-finger drag', 'Scroll. While zoomed in, it moves the picture.'], ['Pinch', 'Zoom in and out.'], ['Three-finger tap', 'Show or hide the keyboard.']],
    trackpad: [['Drag one finger', 'Move the pointer, faster the faster you move.'], ['Tap', 'Click where the pointer is. Tap twice to double-click.'], ['Tap, then touch and drag', 'Drag and select.'],
      ['Touch and hold', 'Right-click.'], ['Two-finger tap', 'Right-click.'], ['Two-finger drag', 'Scroll.'], ['Pinch', 'Zoom in and out.'], ['Three-finger tap', 'Show or hide the keyboard.']],
  };
  // cursor: Trackpad mode's pointer, 0..1 across the picture. max: in-page full screen where the browser has no element full screen.
  // minScale: how far pinching out may go; below 1 only on landscape phones, where scale 1 fills the width.
  // desk/focus/pc: what the PC reports about its desktop, the window keys go to and its cursor (and caret). rtt/lastPong: the
  // connection-quality indicator. panel: the sheet open over the picture (help, clip, windows, keys).
  S.screen = { info: null, error: '', state: 'idle', note: '', monitors: [], current: -1, mods: new Set(), held: new Set(), scale: 1, minScale: 1, left: 0, top: 0, w: 0, h: 0, drawn: false, retries: 0, reconnecting: 0, fps: 0, kbps: 0, frames: 0, bytes: 0, unacked: 0, scroll: false, sentWidth: 0,
    quality: 'auto', monitor: -1, viewOnly: false, trackpad: false, keys: false, keyset: [...SCREEN_KEYSET], follow: true, loupe: true, clipAuto: false, hintSeen: false, fn: false, more: false, max: false, cursor: { x: 0.5, y: 0.5 },
    desk: 'normal', focus: null, hideBlock: 0, pc: null, findPending: false, rtt: 0, lastPong: 0, stale: false, panel: '', windows: null, clipIn: null, clipOut: '', clipBusy: false, touching: false };
  try {
    const p = JSON.parse(localStorage.getItem('omp-screen') || '{}');
    if (Object.hasOwn(SCREEN_QUALITY, p.quality)) S.screen.quality = p.quality;
    if (Number.isInteger(p.monitor)) S.screen.monitor = p.monitor;
    for (const k of ['viewOnly', 'trackpad', 'keys', 'clipAuto', 'hintSeen']) S.screen[k] = p[k] === true;
    for (const k of ['follow', 'loupe']) if (typeof p[k] === 'boolean') S.screen[k] = p[k];
    if (Array.isArray(p.keyset)) S.screen.keyset = [...new Set(p.keyset.filter(id => typeof id === 'string' && Object.hasOwn(SCREEN_CATALOG, id)))];
  } catch {}
  const saveScreenPrefs = () => { try { localStorage.setItem('omp-screen', JSON.stringify(Object.fromEntries(SCREEN_PREFS.map(k => [k, S.screen[k]])))); } catch {} };
  let screenWs = null, screenRetry, screenInfoPoll, screenStats, screenPing, screenPingId = 0, screenPings = new Map(), screenResize, screenWake = null, screenDraw = Promise.resolve(), screenMove = null, screenWheel = { dx: 0, dy: 0, queued: false }, screenTypePrev = SCREEN_TYPE, screenKbOpen = false, screenDropAt = 0;
  const screenInput = () => S.screen.state === 'live' && !S.screen.viewOnly;
  const screenTouchUi = () => matchMedia('(pointer: coarse)').matches;
  const screenBuzz = p => { try { navigator.vibrate?.(p); } catch {} };
  // Input is dropped in view-only mode; acks, config, refresh, pings and the reports the picture needs keep coming.
  function screenSend(m) {
    if (screenWs?.readyState !== 1 || (S.screen.viewOnly && !['ack', 'config', 'refresh', 'ping', 'caret', 'release'].includes(m.t))) return;
    screenWs.send(JSON.stringify(m));
  }
  function buildScreen() {
    main().innerHTML = `<div class="topbar"><button class="btn sm ghost menu-btn" data-act="nav" aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18v14H3ZM9 5v14"/></svg></button>
      <div class="title-block"><h1>Screen</h1><div class="meta" id="screenMeta"></div></div><div class="actions" id="screenActs"></div></div>
      <div class="screen-view" id="screenView">
        <div class="screen-bar" id="screenBar" hidden></div>
        <div class="screen-stage" id="screenStage"><canvas id="screenCanvas" tabindex="0" hidden aria-label="The PC's screen. Click it to control the mouse; keys pressed here go to the PC."></canvas>
          <div class="screen-cursor" id="screenCursor" hidden></div><div class="screen-ring" id="screenRing"></div>
          <canvas class="screen-loupe" id="screenLoupe" hidden aria-hidden="true"></canvas>
          <div class="screen-block" id="screenBlock" role="alert" hidden></div>
          <div class="screen-note" id="screenNote" role="status" hidden></div><div class="screen-msg" id="screenMsg"></div></div>
        <div class="screen-panel" id="screenPanel" role="dialog" aria-modal="false" hidden></div>
        <textarea id="screenType" class="screen-type" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Type on the PC"></textarea>
      </div>`;
    wireScreen();
    renderScreen();
    loadScreenInfo();
  }
  // `connect`: connect as soon as it's allowed (opening the page is the intent); false only reports why it isn't.
  async function loadScreenInfo(connect = true) {
    clearTimeout(screenInfoPoll);
    try { S.screen.info = await api('/screen'); S.screen.error = ''; }
    catch (e) { S.screen.error = e.message === 'The companion is not reachable.' ? 'Can\'t reach the PC. It may be asleep, shut down or off the network. Check it\'s on and connected, then try again.' : e.message; }
    if (current().kind !== 'screen') return;
    const info = S.screen.info;
    if (info?.enabled && connect && S.screen.state === 'idle') return screenConnect();
    // Off: check again every few seconds, so turning it on at the PC connects the phone without a tap.
    if (info?.supported && !info.enabled) screenInfoPoll = setTimeout(() => { if (current().kind === 'screen' && !document.hidden) loadScreenInfo(); }, 4000);
    renderScreen();
  }
  async function screenConnect() {
    const sc = S.screen;
    screenDisconnect();
    Object.assign(sc, { state: 'connecting', error: '', note: '', code: 0, w: 0, h: 0, drawn: false, scale: 1, unacked: 0, frames: 0, bytes: 0, fps: 0, kbps: 0, desk: 'normal', focus: null, pc: null, rtt: 0, stale: false, windows: null });
    renderScreen();
    let ticket;
    try { ({ ticket } = await api('/screen/ticket', {})); }
    catch (e) {
      if (current().kind !== 'screen' || sc.state !== 'connecting') return;
      Object.assign(sc, { state: 'error', reconnecting: 0, error: e.message === 'The companion is not reachable.' ? 'Can\'t reach the PC. It may be asleep, shut down or off the network.' : e.message });
      return loadScreenInfo(false);
    }
    if (current().kind !== 'screen' || sc.state !== 'connecting') return;
    const ws = screenWs = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/screen/ws`, 'omp-screen.' + ticket);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      if (screenWs !== ws) return;
      sc.state = 'live'; sc.retries = 0; sc.reconnecting = 0; sc.lastPong = Date.now();
      screenConfig();
      screenSend({ t: 'caret', on: sc.follow });
      if (sc.clipAuto && !sc.viewOnly) screenSend({ t: 'clipboard', op: 'watch', on: true });
      screenStats = setInterval(screenTick, 1000);
      screenPing = setInterval(screenPingTick, 2000);
      screenPingTick();
      screenKeepAwake();
      renderScreen();
      $('#screenCanvas')?.focus({ preventScroll: true });
    };
    ws.onmessage = e => { if (screenWs === ws) screenMessage(e); };
    ws.onclose = e => {
      if (screenWs !== ws) return;
      screenWs = null; clearInterval(screenStats); clearInterval(screenPing); screenPings.clear(); sc.held.clear(); sc.mods.clear(); screenSleep();
      const off = e.code === 4002, taken = e.code === 4001;
      sc.code = e.code;
      Object.assign(sc, { state: off ? 'idle' : 'error', reconnecting: 0, panel: '', error: off ? '' : e.reason || (sc.drawn ? 'The connection to the PC was lost.' : 'Could not connect to the PC\'s screen.') });
      // Dropped links (Wi-Fi hop, the companion changing its network access) retry a few times; another device taking over,
      // a capture failure (1011) or sharing being turned off don't.
      if (!off && !taken && e.code !== 1011 && sc.retries < 5 && current().kind === 'screen' && !document.hidden) {
        sc.retries++; sc.reconnecting = sc.retries;
        screenRetry = setTimeout(() => { if (current().kind === 'screen' && sc.state === 'error') screenConnect(); }, 1500 * sc.retries);
      } else if (!off && !taken && e.code !== 1011 && sc.retries >= 5) sc.error = 'Can\'t reach the PC anymore. It may have gone to sleep, been shut down or lost its network.';
      if (off) return loadScreenInfo(false);
      renderScreen();
    };
  }
  function screenDisconnect() {
    clearTimeout(screenRetry); clearInterval(screenStats); clearInterval(screenPing); screenPings.clear();
    const ws = screenWs; screenWs = null;
    // The companion releases held keys and buttons when the viewer goes; this says so first, in case the close is lost.
    if (ws?.readyState === 1) ws.send('{"t":"release"}');
    ws?.close(1000);
    S.screen.held.clear(); S.screen.mods.clear(); S.screen.state = 'idle'; S.screen.reconnecting = 0; S.screen.panel = '';
    screenSleep();
  }
  function leaveScreen() {
    if (!S.screen) return;
    screenDisconnect(); clearTimeout(screenInfoPoll); clearTimeout(screenResize);
    if (document.fullscreenElement?.id === 'screenView') document.exitFullscreen?.().catch(() => {});
    S.screen.max = false;
  }
  // The phone's screen stays on while the picture is live (Screen Wake Lock); the browser drops the lock when the tab hides.
  async function screenKeepAwake() {
    if (screenWake || document.hidden || S.screen.state !== 'live' || !navigator.wakeLock?.request) return;
    try { screenWake = await navigator.wakeLock.request('screen'); screenWake.addEventListener?.('release', () => { screenWake = null; }); } catch { screenWake = null; }
    if (S.screen.state !== 'live') screenSleep();
  }
  function screenSleep() { const w = screenWake; screenWake = null; w?.release?.().catch(() => {}); }
  // Auto sizes the picture to this display's pixels (the PC never sends more than its own resolution).
  function screenConfig() {
    const sc = S.screen, stage = $('#screenStage');
    const width = sc.quality === 'sharp' ? 7680 : sc.quality === 'fast' ? 960 : Math.max(640, Math.min(1920, Math.round((stage?.clientWidth || 1280) * (devicePixelRatio || 1))));
    sc.sentWidth = width;
    screenSend({ t: 'config', monitor: sc.monitor, width, quality: sc.quality === 'sharp' ? 80 : sc.quality === 'fast' ? 40 : 60 });
  }
  // Every 2 s: a ping the companion answers (round-trip time for the quality indicator) and the helper takes as a sign of
  // life; without pings for 5 s it lets go of every held key and button by itself (phone locked, network gone).
  function screenPingTick() {
    const sc = S.screen, id = ++screenPingId, now = Date.now();
    screenPings.set(id, now);
    for (const [k, t] of screenPings) if (now - t > 20000) screenPings.delete(k);
    screenSend({ t: 'ping', id });
    const stale = sc.state === 'live' && now - sc.lastPong > 5000;
    if (stale !== sc.stale) { sc.stale = stale; renderScreenBlock(); renderScreenMeta(); }
  }
  // Connection quality as people say it: bars and a word, from the round trip (and no answer at all for 5 s).
  function screenQuality() {
    const sc = S.screen;
    if (sc.stale) return [0, 'Not responding'];
    if (!sc.rtt) return [3, 'Checking'];
    return sc.rtt < 90 ? [4, 'Excellent'] : sc.rtt < 200 ? [3, 'Good'] : sc.rtt < 450 ? [2, 'Fair'] : [1, 'Poor'];
  }
  function screenQualityHtml() {
    const [n, word] = screenQuality(), rtt = S.screen.rtt && !S.screen.stale ? ` · ${S.screen.rtt} ms` : '';
    return `<span class="screen-q q${n}" role="img" aria-label="Connection: ${word}${rtt}" title="Connection: ${word}${rtt}"><i></i><i></i><i></i><i></i><b>${word}</b></span>`;
  }
  const screenImage = blob => typeof createImageBitmap === 'function' ? createImageBitmap(blob) : new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad frame')); };
    img.src = url;
  });
  // Binary frame: [1][u16 LE x, y, w, h, frameWidth, frameHeight][JPEG of that patch]. Text: the helper's reports (see
  // screen-helper.mjs) and the companion's pong. Patches decode in order on one chain; a hidden tab stops acking, so the PC
  // stops sending until it's visible again.
  function screenMessage(e) {
    const sc = S.screen;
    if (typeof e.data === 'string') {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'monitors' && Array.isArray(m.list)) {
        const moved = sc.current !== m.current;
        sc.monitors = m.list; sc.current = m.current;
        if (moved) sc.cursor = { x: 0.5, y: 0.5 };
        renderScreenBar();
      }
      else if (m.t === 'status') { sc.note = String(m.text || ''); renderScreen(); }
      else if (m.t === 'pong') {
        const at = screenPings.get(m.id);
        screenPings.delete(m.id);
        sc.lastPong = Date.now();
        if (at) sc.rtt = Math.round(sc.rtt ? sc.rtt * 0.6 + (Date.now() - at) * 0.4 : Date.now() - at);
        if (sc.stale) { sc.stale = false; renderScreenBlock(); }
        renderScreenMeta();
      }
      else if (m.t === 'desktop') {
        const was = sc.desk; sc.desk = ['normal', 'locked', 'secure', 'saver'].includes(m.state) ? m.state : 'normal';
        if (was !== 'normal' && sc.desk === 'normal') { toast('The PC is back. You can control it again.'); screenBuzz(20); screenSend({ t: 'refresh' }); }
        renderScreenBlock();
      }
      else if (m.t === 'focus') {
        const was = sc.focus?.blocked;
        sc.focus = m.id ? m : null;
        if (was && !sc.focus?.blocked && sc.desk === 'normal') { toast('Control is back: the window in front accepts taps and keys again.'); screenBuzz(20); }
        if (sc.focus?.id !== sc.hideBlock) sc.hideBlock = 0;
        renderScreenBlock();
      }
      else if (m.t === 'dropped') screenDropped(m);
      else if (m.t === 'cursor') screenPcCursor(m);
      else if (m.t === 'clipboard') screenClipboard(m);
      else if (m.t === 'windows' && Array.isArray(m.list)) { sc.windows = m.list; if (sc.panel === 'windows') renderScreenPanel(); }
      else if (m.t === 'window') { toast(String(m.text || ''), m.ok ? '' : 'err'); if (sc.panel === 'windows') screenSend({ t: 'windows' }); }
      return;
    }
    if (!(e.data instanceof ArrayBuffer) || e.data.byteLength < 14) return;
    const d = new DataView(e.data);
    if (d.getUint8(0) !== 1) return;
    const [x, y, , , fw, fh] = [0, 1, 2, 3, 4, 5].map(i => d.getUint16(1 + i * 2, true));
    const blob = new Blob([new Uint8Array(e.data, 13)], { type: 'image/jpeg' });
    sc.frames++; sc.bytes += e.data.byteLength;
    screenDraw = screenDraw.then(() => screenImage(blob)).then(img => {
      const c = $('#screenCanvas');
      if (!c) return;
      if (c.width !== fw || c.height !== fh || sc.w !== fw) { c.width = fw; c.height = fh; sc.w = fw; sc.h = fh; layoutScreen(); }
      c.getContext('2d').drawImage(img, x, y);
      img.close?.();
      if (!sc.drawn) {
        sc.drawn = true;
        // The gestures, once, the first time a touch screen gets a picture.
        if (screenTouchUi() && !sc.hintSeen && !sc.viewOnly) sc.panel = 'help';
        renderScreen();
      }
    }).catch(() => {}).then(() => { if (document.hidden) sc.unacked++; else screenSend({ t: 'ack' }); });
  }
  // A press the PC dropped: said at once, in words, with a buzz; one notice per couple of seconds while taps keep coming.
  function screenDropped(m) {
    const sc = S.screen, now = Date.now(), what = SCREEN_WHAT[m.what] || 'input', who = m.app || m.title || 'The window in front';
    renderScreenBlock();
    if (now - screenDropAt < 2500) return;
    screenDropAt = now;
    screenBuzz([30, 40, 30]);
    const text = m.reason === 'locked' ? `Your ${what} didn't reach the PC: it's locked. Unlock it at the PC.`
      : m.reason === 'secure' ? `Your ${what} didn't reach the PC: Windows is showing a protected screen (an administrator prompt or sign-in). Answer it at the PC.`
      : m.reason === 'refused' ? `Windows refused your ${what}${m.detail ? ` (${m.detail.replace(/\.$/, '')})` : ''}. Try again in a moment.`
      : `Your ${what} didn't reach ${who}: it doesn't accept remote control.`;
    toast(text, 'err', m.reason === 'elevated' || m.reason === 'protected' ? { label: 'Switch window', run: () => openScreenPanel('windows') } : undefined);
    if (!sc.focus?.blocked && (m.reason === 'elevated' || m.reason === 'protected') && m.id) { sc.focus = { id: m.id, app: m.app, title: m.title, blocked: true, reason: m.reason }; sc.hideBlock = 0; renderScreenBlock(); }
  }
  // The PC's cursor and caret, 0..1 across the shared monitor: the zoomed view follows them (the caret while typing), and
  // Find cursor pans to it, switching to the monitor it's on.
  function screenPcCursor(m) {
    const sc = S.screen, prev = sc.pc;
    sc.pc = m;
    if (sc.findPending && m.on) { sc.findPending = false; findScreenCursor(); return; }
    if (!sc.follow || sc.touching || sc.scale <= 1.01 || !screenOverflows()) return;
    const caretMoved = m.cx !== undefined && (prev?.cx !== m.cx || prev?.cy !== m.cy), cursorMoved = m.on && (prev?.x !== m.x || prev?.y !== m.y);
    if (caretMoved) panScreenTo(m.cx, m.cy, false);
    else if (cursorMoved && !sc.trackpad) panScreenTo(m.x, m.y, false);
  }
  // Keeps a picture point (0..1) in view: centred when `center`, otherwise only once it nears the edge.
  function panScreenTo(x, y, center) {
    const sc = S.screen, stage = $('#screenStage'), c = $('#screenCanvas');
    if (!stage || !c || !sc.w) return;
    const W = stage.clientWidth, H = stage.clientHeight, px = sc.left + x * c.offsetWidth, py = sc.top + y * c.offsetHeight, mx = W * 0.18, my = H * 0.18;
    if (center || px < mx || px > W - mx) sc.left += W / 2 - px;
    if (center || py < my || py > H - my) sc.top += H / 2 - py;
    layoutScreen();
  }
  function findScreenCursor() {
    const sc = S.screen, pc = sc.pc;
    if (!pc) { toast('Waiting for the PC to report its cursor…'); return; }
    if (!pc.on && pc.m >= 0 && pc.m !== sc.current) {
      sc.monitor = pc.m; sc.findPending = true; saveScreenPrefs(); screenConfig();
      toast(`The cursor is on display ${pc.m + 1}; switching to it.`);
      return;
    }
    if (!pc.on) { toast('The cursor isn\'t on any display right now.'); return; }
    const stage = $('#screenStage'), c = $('#screenCanvas');
    if (!stage || !c) return;
    if (sc.scale < 1.99) zoomScreen(2 / sc.scale, sc.left + pc.x * c.offsetWidth, sc.top + pc.y * c.offsetHeight);
    panScreenTo(pc.x, pc.y, true);
    if (sc.trackpad) { sc.cursor = { x: pc.x, y: pc.y }; placeScreenCursor(); }
    const r = c.getBoundingClientRect();
    screenRing(r.left + pc.x * r.width, r.top + pc.y * r.height, 'find');
    screenBuzz(12);
  }
  function screenTick() {
    const sc = S.screen;
    sc.fps = sc.frames; sc.kbps = Math.round(sc.bytes / 1024); sc.frames = sc.bytes = 0;
    renderScreenMeta();
  }
  // Fit the picture in the stage, then apply pinch zoom (scale) and pan (left/top); panning stops at the picture's edges.
  // Landscape phones fill the stage's width instead of leaving black bars beside the picture, as long as that cuts off at most
  // about a quarter of it (a 16:9 or 16:10 PC screen fills it; 4:3 or a portrait display stops short): the cut strip is a pan
  // away, and pinching out (down to minScale) shows the whole picture.
  function layoutScreen() {
    const sc = S.screen, stage = $('#screenStage'), c = $('#screenCanvas');
    if (!stage || !c || !sc.w) return;
    const W = stage.clientWidth, H = stage.clientHeight, whole = Math.min(W / sc.w, H / sc.h), fit = screenLandscape() ? Math.min(W / sc.w, whole * 1.3) : whole;
    sc.minScale = Math.min(1, whole / fit);
    if (sc.scale < sc.minScale) { sc.scale = sc.minScale; renderScreenBar(); }
    const w = sc.w * fit * sc.scale, h = sc.h * fit * sc.scale, fresh = sc.scale === 1;
    // At the fill size, a picture that has just outgrown the stage starts centred, so neither the taskbar nor the title bars are cut off whole.
    const place = (v, size, view, was) => size <= view ? (view - size) / 2 : Math.min(0, Math.max(view - size, fresh && was <= view + 1 ? (view - size) / 2 : v));
    sc.left = place(sc.left, w, W, c.offsetWidth); sc.top = place(sc.top, h, H, c.offsetHeight);
    c.style.cssText = `width:${w}px;height:${h}px;left:${sc.left}px;top:${sc.top}px`;
    placeScreenCursor();
  }
  const screenLandscape = () => matchMedia('(pointer: coarse) and (max-height: 500px)').matches;
  // The picture is bigger than the stage: zoomed in, or filling a landscape phone's width.
  function screenOverflows() {
    const stage = $('#screenStage'), c = $('#screenCanvas');
    return Boolean(stage && c && (c.offsetWidth > stage.clientWidth + 1 || c.offsetHeight > stage.clientHeight + 1));
  }
  // Trackpad mode draws its pointer on the picture right away; the PC's own cursor in the stream follows a frame later.
  function placeScreenCursor() {
    const sc = S.screen, el = $('#screenCursor'), c = $('#screenCanvas');
    if (!el || !c) return;
    el.hidden = !(sc.trackpad && screenInput() && sc.w && screenTouchUi());
    if (!el.hidden) el.style.cssText = `left:${sc.left + sc.cursor.x * c.offsetWidth}px;top:${sc.top + sc.cursor.y * c.offsetHeight}px`;
  }
  // While the picture is bigger than the stage, the view scrolls along when the Trackpad pointer nears its edge, so the pointer never leaves sight.
  function followScreenCursor() {
    const sc = S.screen, stage = $('#screenStage'), c = $('#screenCanvas');
    if (!screenOverflows()) return placeScreenCursor();
    const m = 40, x = sc.left + sc.cursor.x * c.offsetWidth, y = sc.top + sc.cursor.y * c.offsetHeight;
    sc.left += Math.max(0, m - x) - Math.max(0, x - (stage.clientWidth - m));
    sc.top += Math.max(0, m - y) - Math.max(0, y - (stage.clientHeight - m));
    layoutScreen();
  }
  // Feedback at a stage point given in client coordinates: "hold" fills while a long press counts down, "tap" flashes a click,
  // "find" pulses where the PC's cursor is.
  function screenRing(x, y, kind) {
    const el = $('#screenRing'), r = $('#screenStage')?.getBoundingClientRect();
    if (!el || !r) return;
    el.className = 'screen-ring';
    if (!kind) return;
    void el.offsetWidth; // restart the animation
    el.style.cssText = `left:${x - r.left}px;top:${y - r.top}px`;
    el.className = 'screen-ring ' + kind;
  }
  // The magnifier: what's under the finger (or the Trackpad pointer), three times larger, above it, with a crosshair on the
  // exact pixel that will be clicked. Drawn from the picture already on the phone, so it costs no extra frames.
  function screenLoupe(x, y) {
    const el = $('#screenLoupe'), c = $('#screenCanvas'), stage = $('#screenStage');
    if (!el || !c || !stage) return;
    if (x === undefined || !S.screen.loupe || !S.screen.w) { el.hidden = true; return; }
    const r = c.getBoundingClientRect(), sr = stage.getBoundingClientRect(), size = 128, zoom = 3, dpr = devicePixelRatio || 1;
    if (el.width !== size * dpr) { el.width = el.height = size * dpr; }
    const k = c.width / r.width, src = size / zoom * k, sx = (x - r.left) * k - src / 2, sy = (y - r.top) * k - src / 2;
    const g = el.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, el.width, el.height);
    g.imageSmoothingEnabled = false;
    // Only the part inside the picture: Safari draws nothing for a source rectangle that reaches past the edge.
    const x0 = Math.max(0, sx), y0 = Math.max(0, sy), x1 = Math.min(c.width, sx + src), y1 = Math.min(c.height, sy + src), s = el.width / src;
    if (x1 > x0 && y1 > y0) g.drawImage(c, x0, y0, x1 - x0, y1 - y0, (x0 - sx) * s, (y0 - sy) * s, (x1 - x0) * s, (y1 - y0) * s);
    // The crosshair: the exact pixel a click goes to.
    const mid = el.width / 2, arm = 10 * dpr;
    g.strokeStyle = '#000c'; g.lineWidth = 3 * dpr;
    g.beginPath(); g.moveTo(mid - arm, mid); g.lineTo(mid + arm, mid); g.moveTo(mid, mid - arm); g.lineTo(mid, mid + arm); g.stroke();
    g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, dpr); g.stroke();
    let lx = x - sr.left - size / 2, ly = y - sr.top - size - 48;
    if (ly < 4) ly = y - sr.top + 48;
    lx = Math.max(4, Math.min(sr.width - size - 4, lx));
    el.style.cssText = `left:${lx}px;top:${Math.min(sr.height - size - 4, ly)}px`;
    el.hidden = false;
  }
  // The Trackpad pointer in client coordinates, for feedback drawn where it clicks.
  function screenCursorClient() {
    const r = $('#screenCanvas').getBoundingClientRect(), p = S.screen.cursor;
    return [r.left + p.x * r.width, r.top + p.y * r.height];
  }
  function zoomScreen(factor, px, py) {
    // The toolbar shows Fit while zoomed in and Fill while zoomed out below the fill size; redraw it when that changes.
    const sc = S.screen, side = z => z > 1.01 ? 1 : z < 0.99 ? -1 : 0, s = Math.min(8, Math.max(sc.minScale, sc.scale * factor)), k = s / sc.scale, was = side(sc.scale);
    sc.left = px - (px - sc.left) * k; sc.top = py - (py - sc.top) * k; sc.scale = s;
    layoutScreen();
    if (was !== side(s)) renderScreenBar();
  }
  // Pointer position as 0..1 across the picture; the companion maps it onto the shared display.
  function screenPos(e) {
    const r = $('#screenCanvas').getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  }
  // Sticky Ctrl/Alt/Shift/Win from the toolbar wrap the next key, click or typed character, then clear.
  function screenWithMods(fn, extra = []) {
    const codes = [...new Set([...extra, ...S.screen.mods])].map(m => SCREEN_MODS[m][0]);
    for (const code of codes) screenSend({ t: 'key', code, down: true });
    fn();
    for (const code of codes.reverse()) screenSend({ t: 'key', code, down: false });
    if (S.screen.mods.size) { S.screen.mods.clear(); renderScreenBar(); }
  }
  const screenTap = (code, extra) => screenWithMods(() => { screenSend({ t: 'key', code, down: true }); screenSend({ t: 'key', code, down: false }); }, extra);
  const screenClick = (b, p) => screenWithMods(() => { screenSend({ t: 'button', b, down: true, ...p }); screenSend({ t: 'button', b, down: false, ...p }); });
  const charCode = ch => /^[a-z]$/i.test(ch) ? 'Key' + ch.toUpperCase() : /^\d$/.test(ch) ? 'Digit' + ch : ch === ' ' ? 'Space' : '';
  function flushScreenMove() { if (screenMove) { screenSend({ t: 'move', ...screenMove }); screenMove = null; } }
  function queueScreenMove(p) { const queued = screenMove; screenMove = p; if (!queued) requestAnimationFrame(flushScreenMove); }
  // Wheel units: 120 is one notch. Positive dy scrolls up, positive dx scrolls right (Windows' convention).
  function queueScreenWheel(dx, dy) {
    screenWheel.dx += dx; screenWheel.dy += dy;
    if (screenWheel.queued) return;
    screenWheel.queued = true;
    requestAnimationFrame(() => {
      const dx = Math.trunc(screenWheel.dx), dy = Math.trunc(screenWheel.dy);
      screenWheel = { dx: screenWheel.dx - dx, dy: screenWheel.dy - dy, queued: false };
      if (dx || dy) screenSend({ t: 'wheel', dx, dy });
    });
  }
  function releaseScreenKeys() { if (S.screen.held.size) { S.screen.held.clear(); screenSend({ t: 'release' }); } }
  // Leaving the page in any way (another tab or app, the phone locking) lets go of everything on the PC at once: held keys,
  // a drag's button, latched modifiers. The helper also does this by itself once pings stop.
  function screenLetGo() {
    const sc = S.screen;
    if (sc.state !== 'live') return;
    sc.held.clear(); screenSend({ t: 'release' });
    if (sc.mods.size) { sc.mods.clear(); renderScreenBar(); }
  }
  // Soft keyboards: diff the hidden field against what it held before, sending the deleted count as Backspace and the rest as
  // text. Composing keyboards (Android) rewrite the current word in place, so the field resets only once composition ends.
  function resetScreenType(t) { t.value = SCREEN_TYPE; screenTypePrev = SCREEN_TYPE; try { t.setSelectionRange(1, 1); } catch {} }
  function screenTyped(t, composing) {
    const v = t.value, prev = screenTypePrev;
    let i = 0;
    while (i < v.length && i < prev.length && v[i] === prev[i]) i++;
    const back = prev.length - i, add = v.slice(i);
    if (screenInput()) {
      for (let k = 0; k < back; k++) screenTap('Backspace');
      // With a sticky modifier, a single letter is a shortcut (Ctrl+C), not text.
      const code = add && S.screen.mods.size && [...add].length === 1 ? charCode(add.toLowerCase()) : '';
      if (code) screenTap(code);
      else if (add) screenSend({ t: 'text', text: add });
    }
    if (composing) screenTypePrev = v; else resetScreenType(t);
  }
  function toggleScreenKeyboard() {
    const type = $('#screenType');
    if (!type || !screenInput()) return;
    if (document.activeElement === type) type.blur(); else { type.focus({ preventScroll: true }); resetScreenType(type); }
  }
  function wireScreen() {
    const stage = $('#screenStage'), c = $('#screenCanvas'), bar = $('#screenBar'), type = $('#screenType'), panel = $('#screenPanel'), block = $('#screenBlock');
    const overlay = t => t.closest('#screenMsg, #screenBlock');
    // Mouse and pen: exact pointer, buttons, wheel. Only on the picture itself; the letterbox around it does nothing.
    stage.addEventListener('contextmenu', e => e.preventDefault());
    stage.addEventListener('pointerdown', e => {
      // Connect/Reconnect and the blocked banner over the picture are buttons, not the PC: WebKit drops the click of a cancelled touch pointerdown.
      if (overlay(e.target)) return;
      if (e.pointerType === 'touch') return touchDown(e);
      if (e.target !== c) return;
      c.focus({ preventScroll: true });
      if (!screenInput() || e.button > 2) return;
      e.preventDefault(); c.setPointerCapture(e.pointerId);
      screenMove = null;
      screenSend({ t: 'button', b: e.button, down: true, ...screenPos(e) });
    });
    stage.addEventListener('pointermove', e => {
      if (e.pointerType === 'touch') return touchMove(e);
      if (screenInput() && (e.target === c || c.hasPointerCapture(e.pointerId))) queueScreenMove(screenPos(e));
    });
    stage.addEventListener('pointerup', e => {
      if (e.pointerType === 'touch') return touchUp(e, false);
      if (!screenInput() || e.button > 2 || !c.hasPointerCapture(e.pointerId)) return;
      screenMove = null;
      screenSend({ t: 'button', b: e.button, down: false, ...screenPos(e) });
    });
    stage.addEventListener('pointercancel', e => { if (e.pointerType === 'touch') touchUp(e, true); else if (screenInput()) screenSend({ t: 'release' }); });
    stage.addEventListener('wheel', e => {
      if (overlay(e.target)) return;
      e.preventDefault();
      if (!screenInput()) return;
      const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 360 : 1.2;
      queueScreenWheel(e.deltaX * k, -e.deltaY * k);
    }, { passive: false });
    // Safari pinch-zooms and rubber-bands the whole page despite touch-action:none; cancelling touchmove and Safari's gesture
    // events keeps those on the picture. touchstart stays uncancelled: WebKit would drop the click of buttons over the picture.
    stage.addEventListener('touchmove', e => { if (!overlay(e.target)) e.preventDefault(); }, { passive: false });
    for (const ev of ['gesturestart', 'gesturechange']) stage.addEventListener(ev, e => e.preventDefault());
    // Physical keyboard: every key by its position (KeyboardEvent.code), so the PC's own layout decides the character.
    // Stopping propagation keeps the dashboard's shortcuts out while the picture has focus.
    c.addEventListener('keydown', e => {
      if (!screenInput() || !e.code || e.isComposing) return;
      e.preventDefault(); e.stopPropagation();
      S.screen.held.add(e.code);
      screenSend({ t: 'key', code: e.code, down: true });
    });
    c.addEventListener('keyup', e => {
      if (!screenInput() || !e.code) return;
      e.preventDefault(); e.stopPropagation();
      S.screen.held.delete(e.code);
      screenSend({ t: 'key', code: e.code, down: false });
    });
    c.addEventListener('blur', releaseScreenKeys);

    // Touch, in two modes with the same gestures. Direct: the pointer goes where the finger lands; tap = click (a second tap
    // close by lands on the same spot, so double taps double-click), long press = right click, drag = drag and select (or
    // scroll with "↕ Scroll" on). Trackpad: one finger moves the pointer like a laptop's touchpad, faster the faster it
    // moves, for targets smaller than a finger; tap = click where the pointer is, tap then touch-and-drag = drag, long press =
    // right click, and a view bigger than the stage follows the pointer. Both: two-finger tap = right click, two-finger drag =
    // scroll (pans instead while zoomed in Direct mode; at a landscape phone's fill size it pans to the picture's edge first,
    // then scrolls), pinch = zoom, three-finger tap = keyboard; the magnifier shows what's under the finger while it points.
    // View only: one finger pans. A gesture's kind is fixed once it starts moving.
    const touches = new Map();
    let g = null, lastTap = null, pendingClick = null, loupeTimer = 0;
    const pair = () => {
      const [a, b] = [...touches.values()], r = stage.getBoundingClientRect();
      return { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    };
    const pad = () => S.screen.trackpad;
    const cursorPos = () => ({ ...S.screen.cursor });
    const press = (b, down, p) => screenSend({ t: 'button', b, down, ...p });
    const loupeAt = (x, y) => { if (screenInput()) screenLoupe(x, y); };
    const loupeOff = () => { clearTimeout(loupeTimer); screenLoupe(); };
    function rightClick(p, at) { screenBuzz(15); screenRing(...at, 'tap'); screenClick(2, p); }
    function moveCursor(dx, dy, dt) {
      const sc = S.screen, r = c.getBoundingClientRect(), gain = Math.min(2.5, 0.5 + Math.hypot(dx, dy) / Math.max(8, dt) * 1.5);
      sc.cursor = { x: Math.min(1, Math.max(0, sc.cursor.x + dx * gain / r.width)), y: Math.min(1, Math.max(0, sc.cursor.y + dy * gain / r.height)) };
      queueScreenMove(cursorPos());
      followScreenCursor();
      loupeAt(...screenCursorClient());
    }
    function touchDown(e) {
      e.preventDefault();
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
      S.screen.touching = true;
      if (touches.size === 1) {
        const input = screenInput(), second = Boolean(pad() && pendingClick);
        if (second) { clearTimeout(pendingClick); pendingClick = null; }
        g = { kind: 'tap', x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, lt: e.timeStamp, at: Date.now(), second, p: pad() ? null : screenPos(e) };
        if (input && !second) {
          const at = pad() ? screenCursorClient() : [e.clientX, e.clientY];
          screenRing(...at, 'hold');
          g.timer = setTimeout(() => { if (g?.kind !== 'tap') return; g.kind = 'done'; loupeOff(); rightClick(g.p || cursorPos(), at); }, 550);
          // A finger resting on a target for a moment shows the magnifier, so the user sees what's under it before lifting.
          if (!pad()) loupeTimer = setTimeout(() => { if (g?.kind === 'tap') loupeAt(g.lx, g.ly); }, 180);
        }
      } else if (touches.size === 2 && g) {
        clearTimeout(g.timer); screenRing(); loupeOff();
        if (g.kind === 'drag') { screenMove = null; press(0, false, pad() ? cursorPos() : {}); }
        const p = pair();
        g = { kind: 'two', start: p, last: p, mode: '', at: Date.now(), p: g.p };
      } else if (touches.size === 3 && g) {
        if (g.kind === 'two' && g.mode) return;
        g = { kind: 'three', at: g.at, moved: false };
      }
    }
    function touchMove(e) {
      const t = touches.get(e.pointerId);
      if (!t || !g) return;
      t.x = e.clientX; t.y = e.clientY;
      if (g.kind === 'three') { if (Math.hypot(t.x - t.sx, t.y - t.sy) > 12) g.moved = true; return; }
      if (g.kind === 'two') {
        if (touches.size < 2) return;
        const p = pair(), l = g.last, sc = S.screen;
        if (!g.mode) {
          if (Math.abs(p.d - g.start.d) > 24) g.mode = 'zoom';
          else if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > 10) g.mode = pad() && screenInput() ? 'scroll' : sc.scale > 1.01 ? 'pan' : screenOverflows() ? 'chain' : 'scroll';
          else return;
        }
        const dx = p.x - l.x, dy = p.y - l.y;
        if (g.mode === 'zoom') { sc.left += dx; sc.top += dy; zoomScreen(p.d / l.d, p.x, p.y); }
        else if (g.mode === 'pan') { sc.left += dx; sc.top += dy; layoutScreen(); }
        else if (g.mode === 'chain') {
          const x0 = sc.left, y0 = sc.top;
          sc.left += dx; sc.top += dy; layoutScreen();
          const rx = dx - (sc.left - x0), ry = dy - (sc.top - y0);
          if (screenInput() && (rx || ry)) queueScreenWheel(-rx * 4, ry * 4);
        }
        else if (screenInput()) queueScreenWheel(-dx * 4, dy * 4); // content follows the fingers; ~30px is a notch
        g.last = p;
        return;
      }
      if (touches.size !== 1) return;
      if (g.kind === 'tap') {
        g.lx = e.clientX; g.ly = e.clientY;
        if (!pad() && Date.now() - g.at > 180) loupeAt(g.lx, g.ly);
        // Trackpad pointing starts sooner, so small nudges move the pointer.
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < (pad() && screenInput() && !g.second ? 6 : 10)) return;
        clearTimeout(g.timer); screenRing();
        // View only: one finger pans the zoomed picture instead.
        g.kind = !screenInput() ? 'pan' : pad() ? (g.second ? 'drag' : 'point') : S.screen.scroll ? 'scroll' : 'drag';
        if (g.kind === 'drag') { press(0, true, g.p || cursorPos()); screenBuzz(8); }
        if (g.kind === 'pan' || g.kind === 'scroll') loupeOff();
        g.lx = g.x; g.ly = g.y;
      }
      const dx = e.clientX - g.lx, dy = e.clientY - g.ly;
      if (g.kind === 'point' || (g.kind === 'drag' && pad())) moveCursor(dx, dy, e.timeStamp - g.lt);
      else if (g.kind === 'drag') { queueScreenMove(screenPos(e)); loupeAt(e.clientX, e.clientY); }
      else if (g.kind === 'scroll') queueScreenWheel(-dx * 4, dy * 4);
      else if (g.kind === 'pan') { S.screen.left += dx; S.screen.top += dy; layoutScreen(); }
      g.lx = e.clientX; g.ly = e.clientY; g.lt = e.timeStamp;
    }
    function touchUp(e, cancelled) {
      touches.delete(e.pointerId);
      if (!touches.size) S.screen.touching = false;
      if (!g) return;
      clearTimeout(g.timer); loupeOff();
      if (g.kind !== 'done') screenRing();
      const input = screenInput() && !cancelled, now = Date.now();
      if (g.kind === 'three') {
        if (touches.size) return;
        if (input && !g.moved && now - g.at < 600) { screenBuzz(10); toggleScreenKeyboard(); }
      } else if (g.kind === 'tap' && input && pad()) {
        const at = screenCursorClient();
        // A tap waits a moment: a second touch that drags turns it into a drag instead, a second tap into a double click.
        if (g.second) { screenRing(...at, 'tap'); screenWithMods(() => { for (let i = 0; i < 2; i++) { press(0, true, cursorPos()); press(0, false, cursorPos()); } }); }
        else pendingClick = setTimeout(() => { pendingClick = null; screenRing(...at, 'tap'); screenClick(0, cursorPos()); }, 250);
      } else if (g.kind === 'tap' && input) {
        // Fingers land a few pixels apart; the PC wants a double click's two clicks within a few of its pixels.
        const p = lastTap && now - lastTap.at < 400 && Math.hypot(g.x - lastTap.x, g.y - lastTap.y) < 24 ? lastTap.p : g.p;
        screenRing(g.x, g.y, 'tap');
        screenClick(0, p);
        lastTap = { at: now, x: g.x, y: g.y, p };
      } else if (g.kind === 'drag') { screenMove = null; press(0, false, pad() ? cursorPos() : screenPos(e)); }
      else if (cancelled && screenInput()) screenSend({ t: 'release' });
      else if (g.kind === 'two' && !g.mode && input && now - g.at < 400) rightClick(pad() ? cursorPos() : g.p || screenPos(e), pad() ? screenCursorClient() : [e.clientX, e.clientY]);
      // The fingers left after a two- or three-finger gesture do nothing until all are lifted.
      g = touches.size ? (g.kind === 'three' ? g : { kind: 'done' }) : null;
    }

    // Toolbar buttons keep focus where it is, so the soft keyboard stays open while tapping Ctrl, arrows, Esc… Only mousedown
    // (taps send one too): WebKit drops the click of a tap whose pointerdown was cancelled.
    bar.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
    bar.addEventListener('click', e => {
      const b = e.target.closest('[data-skey]');
      if (b) screenBarAction(b.dataset.skey);
    });
    bar.addEventListener('change', e => {
      const s = e.target.closest('[data-sset]');
      if (!s) return;
      if (s.dataset.sset === 'monitor') { S.screen.monitor = Number(s.value); S.screen.cursor = { x: 0.5, y: 0.5 }; }
      else if (Object.hasOwn(SCREEN_QUALITY, s.value)) S.screen.quality = s.value;
      saveScreenPrefs(); screenConfig();
    });
    block.addEventListener('click', e => { const b = e.target.closest('[data-skey]'); if (b) screenBarAction(b.dataset.skey); });
    panel.addEventListener('mousedown', e => { if (e.target.closest('button') && document.activeElement === type) e.preventDefault(); });
    panel.addEventListener('click', e => { const b = e.target.closest('[data-skey]'); if (b) screenBarAction(b.dataset.skey); });
    panel.addEventListener('input', e => { if (e.target.id === 'screenClipOut') { S.screen.clipOut = e.target.value; $('#screenClipSend')?.toggleAttribute('aria-disabled', !e.target.value); } });
    panel.addEventListener('change', e => {
      if (e.target.dataset.sset !== 'clipAuto') return;
      const sc = S.screen;
      sc.clipAuto = e.target.checked; saveScreenPrefs();
      screenSend({ t: 'clipboard', op: 'watch', on: sc.clipAuto });
      toast(sc.clipAuto ? 'Text the PC copies now comes here by itself.' : 'The PC\'s clipboard now comes here only when you ask.');
    });
    panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeScreenPanel(); } });

    type.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229 || !screenInput()) return;
      const combo = (e.ctrlKey || e.altKey || e.metaKey) && e.key.length === 1;
      if (!SCREEN_NAMED.has(e.key) && !combo) return;
      const code = e.code || (SCREEN_NAMED.has(e.key) ? e.key : charCode(e.key.toLowerCase()));
      if (!code) return;
      e.preventDefault(); e.stopPropagation();
      screenTap(code, [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'win'].filter(Boolean));
    });
    type.addEventListener('input', e => screenTyped(type, e.isComposing));
    type.addEventListener('compositionend', () => screenTyped(type, false));
    for (const ev of ['focus', 'blur']) type.addEventListener(ev, () => renderScreenBar());

    // Re-fit on rotation or window resize; Auto quality asks for a new size when the stage changed a lot.
    new ResizeObserver(() => {
      layoutScreen();
      clearTimeout(screenResize);
      screenResize = setTimeout(() => {
        const sc = S.screen, stage = $('#screenStage');
        if (sc.state !== 'live' || sc.quality !== 'auto' || !stage) return;
        const want = Math.max(640, Math.min(1920, Math.round(stage.clientWidth * (devicePixelRatio || 1))));
        if (Math.abs(want - sc.sentWidth) / sc.sentWidth > 0.25) screenConfig();
      }, 500);
    }).observe(stage);
  }
  // Toolbar, banner and panel buttons share one set of actions (data-skey).
  function screenBarAction(k) {
    const sc = S.screen, type = $('#screenType');
    if (k === 'viewOnly') { screenLetGo(); sc.viewOnly = !sc.viewOnly; sc.mods.clear(); if (sc.viewOnly && ['clip', 'windows', 'keys'].includes(sc.panel)) sc.panel = ''; saveScreenPrefs(); renderScreenBar(); renderScreenMeta(); renderScreenPanel(); placeScreenCursor(); }
    else if (k === 'fit') { sc.scale = 1; layoutScreen(); renderScreenBar(); }
    // ⌨ again closes the keyboard: a phone keyboard has no reliable close key of its own.
    else if (k === 'keyboard') toggleScreenKeyboard();
    else if (k === 'scroll') { sc.scroll = !sc.scroll; renderScreenBar(); }
    else if (k === 'trackpad') { sc.trackpad = !sc.trackpad; if (sc.trackpad && sc.pc?.on) sc.cursor = { x: sc.pc.x, y: sc.pc.y }; saveScreenPrefs(); renderScreenBar(); placeScreenCursor(); if (sc.panel === 'help') renderScreenPanel(); }
    else if (k === 'keys') { sc.keys = !sc.keys; saveScreenPrefs(); renderScreenBar(); }
    else if (k === 'fn') { sc.fn = !sc.fn; renderScreenBar(); }
    else if (k === 'more') { sc.more = !sc.more; renderScreenBar(); }
    else if (k === 'full') toggleScreenFull();
    else if (k === 'find') findScreenCursor();
    else if (k === 'follow') { sc.follow = !sc.follow; saveScreenPrefs(); screenSend({ t: 'caret', on: sc.follow }); renderScreenBar(); toast(sc.follow ? 'While zoomed in, the view follows the PC\'s cursor and text caret.' : 'The zoomed view stays where you put it.'); }
    else if (k === 'loupe') { sc.loupe = !sc.loupe; saveScreenPrefs(); renderScreenBar(); }
    else if (k.startsWith('panel:')) openScreenPanel(k.slice(6));
    else if (k === 'close-panel') closeScreenPanel();
    else if (k === 'help-done') { sc.hintSeen = true; saveScreenPrefs(); closeScreenPanel(); }
    else if (k === 'hide-block') { sc.hideBlock = sc.focus?.id || 0; renderScreenBlock(); }
    else if (k === 'reconnect') { sc.retries = 0; screenConnect(); }
    else if (k === 'windows-refresh') { sc.windows = null; renderScreenPanel(); screenSend({ t: 'windows' }); }
    else if (k.startsWith('win:')) { const [, op, id] = k.split(':'); screenSend({ t: 'window', op, id: Number(id) }); screenBuzz(10); }
    else if (k === 'block-min' && sc.focus?.id) screenSend({ t: 'window', op: 'minimize', id: sc.focus.id });
    else if (k === 'clip-get') { sc.clipBusy = true; renderScreenPanel(); screenSend({ t: 'clipboard', op: 'get' }); }
    else if (k === 'clip-send' || k === 'clip-paste') screenClipSend(k === 'clip-paste');
    else if (k === 'clip-phone') screenClipFromPhone();
    else if (k === 'clip-copy') screenClipToPhone(sc.clipIn);
    // Tapping a held modifier again presses it on its own (Win opens Start).
    else if (k.startsWith('mod:')) { const m = k.slice(4); if (sc.mods.delete(m)) screenTap(SCREEN_MODS[m][0]); else { sc.mods.add(m); screenBuzz(10); } renderScreenBar(); }
    else if (k.startsWith('key:')) screenTap(k.slice(4));
    else if (k.startsWith('combo:')) { const s = SCREEN_CATALOG[k.slice(6)]; if (s) screenTap(s[1], s[2]); }
    else if (k.startsWith('kset:')) screenKeysetEdit(k.slice(5));
    if (type && document.activeElement !== type && k.startsWith('panel:')) $('#screenPanel')?.querySelector('button, textarea, input')?.focus({ preventScroll: true });
  }
  // The Keys row editor: kset:add:id, kset:del:id, kset:up:id, kset:down:id, kset:reset.
  function screenKeysetEdit(cmd) {
    const sc = S.screen, [op, id] = cmd.split(':'), list = sc.keyset, i = list.indexOf(id);
    if (op === 'reset') sc.keyset = [...SCREEN_KEYSET];
    else if (op === 'add' && Object.hasOwn(SCREEN_CATALOG, id) && i < 0) list.push(id);
    else if (op === 'del' && i >= 0) list.splice(i, 1);
    else if ((op === 'up' && i > 0) || (op === 'down' && i >= 0 && i < list.length - 1)) { const j = op === 'up' ? i - 1 : i + 1; [list[i], list[j]] = [list[j], list[i]]; }
    saveScreenPrefs(); renderScreenPanel(); renderScreenBar();
    // Keep focus on the moved item's control, so a screen reader or keyboard user can keep reordering.
    if (op === 'up' || op === 'down') $(`#screenPanel [data-skey="kset:${op}:${id}"]`)?.focus({ preventScroll: true });
  }
  function openScreenPanel(name) {
    const sc = S.screen;
    if (sc.viewOnly && ['clip', 'windows', 'keys'].includes(name)) return;
    sc.panel = sc.panel === name ? '' : name; sc.more = false;
    if (sc.panel === 'windows') { sc.windows = null; screenSend({ t: 'windows' }); }
    renderScreenBar(); renderScreenPanel();
  }
  function closeScreenPanel() { S.screen.panel = ''; renderScreenPanel(); renderScreenBar(); $('#screenCanvas')?.focus({ preventScroll: true }); }
  // Clipboard both ways. To the PC: the text goes onto its clipboard (optionally pasted with Ctrl+V). From the PC: on request,
  // or (Auto, off by default for privacy) whenever it changes; phones need a tap to put text on their own clipboard.
  function screenClipboard(m) {
    const sc = S.screen;
    sc.clipBusy = false;
    if (m.op === 'set') {
      if (!m.ok) toast(m.error || 'Couldn\'t put the text on the PC\'s clipboard.', 'err');
      else if (sc.clipPaste) { screenTap('KeyV', ['ctrl']); toast('Pasted on the PC.'); }
      else toast('On the PC\'s clipboard. Paste it there with Ctrl+V.');
      sc.clipPaste = false;
    } else if (m.error) { if (m.op !== 'auto') toast(m.error, 'err'); }
    else if (typeof m.text === 'string') {
      sc.clipIn = m.text;
      if (m.truncated) toast('The PC\'s clipboard holds more than 100,000 characters; only the start came over.', 'err');
      if (m.op === 'auto' && sc.panel !== 'clip') toast('The PC copied text.', '', { label: 'Copy here', run: () => screenClipToPhone(sc.clipIn) });
      else if (m.op === 'get') screenBuzz(10);
    }
    if (sc.panel === 'clip') renderScreenPanel();
  }
  function screenClipSend(paste) {
    const sc = S.screen, text = $('#screenClipOut')?.value ?? sc.clipOut;
    if (!text) { toast('Type or paste the text to send first.', 'err'); $('#screenClipOut')?.focus(); return; }
    if (text.length > 16000) { toast('That\'s more than 16,000 characters. Send a shorter piece.', 'err'); return; }
    sc.clipPaste = paste;
    screenSend({ t: 'clipboard', op: 'set', text });
  }
  async function screenClipFromPhone() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) { toast('This phone\'s clipboard has no text.', 'err'); return; }
      S.screen.clipOut = text; renderScreenPanel();
    } catch { toast('This browser didn\'t allow reading the clipboard. Paste into the box instead (touch and hold it, then Paste).', 'err'); $('#screenClipOut')?.focus(); }
  }
  async function screenClipToPhone(text) {
    if (typeof text !== 'string') return;
    let ok = false;
    try { if (navigator.clipboard?.writeText && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; } } catch {}
    if (!ok) {
      // Plain http (a LAN address) has no async clipboard; a selected text field and the copy command still work in a tap.
      const t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
      try { ok = document.execCommand('copy'); } catch {}
      t.remove();
    }
    toast(ok ? 'Copied to this phone.' : 'This browser didn\'t allow copying. Select the text in the box and copy it.', ok ? '' : 'err');
    if (ok) screenBuzz(10);
  }
  document.addEventListener('visibilitychange', () => {
    if (current().kind !== 'screen' || !S.token) return;
    const sc = S.screen;
    if (document.hidden) { screenLetGo(); return; }
    for (; sc.unacked > 0; sc.unacked--) screenSend({ t: 'ack' });
    screenKeepAwake();
    // Not after another device took over (4001) or capture failed (1011): coming back to this tab must not grab it back.
    if (sc.state === 'error' && sc.code !== 4001 && sc.code !== 1011) { sc.retries = 0; screenConnect(); }
    else if (sc.info && !sc.info.enabled) loadScreenInfo();
  });
  window.addEventListener('pagehide', () => { if (current().kind === 'screen') screenLetGo(); });
  window.addEventListener('blur', () => { if (current().kind === 'screen' && S.screen.held.size) releaseScreenKeys(); });
  // On-screen keyboards cover the bottom of the page without resizing it (iOS, and Android Chrome by default). The view gives
  // up the covered strip, so the toolbar and the whole picture stay above the keyboard; the hidden field sits at the top of
  // the view, so focusing it gives the browser no reason to scroll the page.
  function fitScreenView() {
    const view = $('#screenView'), vv = window.visualViewport;
    if (!view || !vv) return;
    const cover = vv.scale > 1.01 ? 0 : Math.round(document.documentElement.clientHeight - vv.height - vv.offsetTop);
    view.style.paddingBottom = cover > 1 ? cover + 'px' : '';
    if (cover > 1 && (scrollX || scrollY)) scrollTo(0, 0);
    // Closed with the keyboard's own key (Android back, iOS ⌄), the field keeps focus: drop it so ⌨ shows the keyboard as closed.
    const open = cover > 80;
    if (screenKbOpen && !open && document.activeElement?.id === 'screenType') document.activeElement.blur();
    screenKbOpen = open;
  }
  window.visualViewport?.addEventListener('resize', fitScreenView);
  window.visualViewport?.addEventListener('scroll', fitScreenView);
  // Full screen: the browser's own where it has one for page elements; elsewhere (iPhone) the view covers the page instead.
  function toggleScreenFull() {
    const sc = S.screen, view = $('#screenView');
    if (!view) return;
    if (document.fullscreenEnabled) {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else view.requestFullscreen?.().catch(() => {});
      return;
    }
    sc.max = !sc.max;
    view.classList.toggle('max', sc.max);
    renderScreenBar();
  }
  document.addEventListener('fullscreenchange', () => renderScreenBar());
  function renderScreenMeta() {
    const sc = S.screen, el = $('#screenMeta');
    if (!el) return;
    const rate = sc.kbps >= 1024 ? (sc.kbps / 1024).toFixed(1) + ' MB/s' : sc.kbps + ' KB/s';
    el.innerHTML = sc.state === 'live'
      ? `<span class="pill running">${sc.viewOnly ? 'Viewing' : 'Live'}</span>${screenQualityHtml()}${sc.w ? `<span class="screen-res">${sc.w}×${sc.h}</span>` : ''}<span>${sc.fps} fps · ${rate}</span>`
      : sc.state === 'error' && sc.reconnecting ? '<span class="pill">Reconnecting</span>'
      : '<span>See and control the PC running the companion.</span>';
    const land = $('#screenBar .screen-q');
    if (land) land.outerHTML = screenQualityHtml();
  }
  // The banner over the picture, most important first: a Windows screen nothing can reach (locked, administrator prompt),
  // the PC not answering, then a window in front that refuses remote input, with what can still be done about it.
  function renderScreenBlock() {
    const sc = S.screen, el = $('#screenBlock');
    if (!el) return;
    const live = sc.state === 'live', f = sc.focus;
    let html = '';
    const action = (k, label) => `<button class="btn sm" data-skey="${k}">${label}</button>`;
    if (live && sc.desk === 'locked') html = '<b>This PC is locked</b><span>Windows keeps the lock screen away from remote apps, so the picture and your input pause here. Unlock it at the PC; control comes back by itself.</span>';
    else if (live && sc.desk === 'secure') html = '<b>Windows is showing a protected screen</b><span>An administrator prompt (User Account Control), Ctrl+Alt+Del or the sign-in screen is open. Windows doesn\'t let remote apps see or answer it. Answer it at the PC; control comes back by itself.</span>';
    else if (live && sc.desk === 'saver') html = '<b>The screen saver is on</b><span>It asks for sign-in when it ends, and Windows keeps it away from remote apps. Move the mouse or press a key at the PC.</span>';
    else if (live && sc.stale) html = `<b>The PC isn't answering</b><span>It may have gone to sleep or lost its network. Waiting for it… Nothing you tap now reaches it.</span><div>${action('reconnect', 'Reconnect')}</div>`;
    else if (live && !sc.viewOnly && f?.blocked && sc.hideBlock !== f.id) {
      const who = f.app || f.title || 'The window in front';
      html = `<b>${esc(who)} doesn't accept remote control</b>${f.title && f.app && f.title !== f.app ? `<span>“${esc(f.title)}”</span>` : ''}<span>${esc(SCREEN_WHY[f.reason] || SCREEN_WHY.elevated)} Keys and taps on it are dropped; you'll be told each time. Answer it at the PC, or move it out of the way: clicks on other windows still work.</span>
        <div>${action('panel:windows', 'Switch window')}${action('block-min', 'Minimize it')}<button class="btn sm ghost" data-skey="hide-block" aria-label="Hide this notice">Hide</button></div>`;
    }
    el.hidden = !html;
    el.innerHTML = html;
    el.classList.toggle('warn', Boolean(html) && !(f?.blocked && sc.desk === 'normal' && !sc.stale));
  }
  function screenPanelHtml() {
    const sc = S.screen, head = (title, extra = '') => `<div class="screen-panel-head"><h2 id="screenPanelTitle">${title}</h2>${extra}<button class="btn sm ghost" data-skey="close-panel" aria-label="Close">✕</button></div>`;
    if (sc.panel === 'help') {
      const mode = sc.trackpad ? 'trackpad' : 'direct';
      return `${head(sc.trackpad ? 'Trackpad gestures' : 'Touch gestures')}
        <dl class="screen-gestures">${SCREEN_GESTURES[mode].map(([g, d]) => `<dt>${g}</dt><dd>${d}</dd>`).join('')}</dl>
        <p class="muted">${sc.trackpad ? 'Trackpad moves a pointer for small targets. Turn it off for Direct: tap right where you want to click.' : 'For small targets, use the magnifier that appears under your finger, zoom in, or turn on Trackpad.'} ◎ finds the PC's cursor. Holding a key or button never outlasts this page: leave it, lock the phone or lose the network, and the PC lets go.</p>
        <div class="screen-panel-acts"><button class="btn sm" data-skey="trackpad">${sc.trackpad ? 'Use Direct touch' : 'Use Trackpad'}</button><button class="btn sm primary" data-skey="help-done">Got it</button></div>`;
    }
    if (sc.panel === 'clip') {
      const canRead = Boolean(navigator.clipboard?.readText && window.isSecureContext);
      return `${head('Clipboard')}
        <label class="screen-field"><span>Text for the PC</span><textarea id="screenClipOut" rows="3" maxlength="16000" placeholder="Type or paste text here">${esc(sc.clipOut)}</textarea></label>
        <div class="screen-panel-acts">${canRead ? '<button class="btn sm ghost" data-skey="clip-phone">Paste from phone</button>' : ''}<button class="btn sm" id="screenClipSend" data-skey="clip-send">Send to PC clipboard</button><button class="btn sm primary" data-skey="clip-paste">Send and paste</button></div>
        <div class="screen-field"><span>The PC's clipboard</span>${sc.clipBusy ? '<div class="working"><span class="spinner"></span> Getting it…</div>' : sc.clipIn === null ? '<p class="muted">Nothing fetched yet.</p>' : `<textarea readonly rows="3" aria-label="The PC's clipboard text">${esc(sc.clipIn)}</textarea>`}</div>
        <div class="screen-panel-acts"><button class="btn sm" data-skey="clip-get">Get PC clipboard</button>${typeof sc.clipIn === 'string' ? '<button class="btn sm primary" data-skey="clip-copy">Copy to this phone</button>' : ''}</div>
        <label class="screen-check"><input type="checkbox" data-sset="clipAuto"${sc.clipAuto ? ' checked' : ''}> Bring text the PC copies here automatically</label>
        <p class="muted">Off, text only moves when you tap. The PC shows a notice when its clipboard is read.</p>`;
    }
    if (sc.panel === 'windows') {
      const list = sc.windows;
      const rows = !list ? '<div class="working"><span class="spinner"></span> Listing the PC\'s windows…</div>' : !list.length ? '<p class="muted">No windows are open on the PC.</p>'
        : `<ul class="screen-wins">${list.map(w => `<li><div><b>${esc(w.app || w.title)}</b><span class="muted">${esc(w.app ? w.title : '')}</span>
            <span class="screen-tags">${w.active ? '<span class="pill running">In front</span>' : ''}${w.min ? '<span class="pill">Minimized</span>' : ''}${w.blocked ? '<span class="pill error">No remote control</span>' : ''}${w.monitor >= 0 && sc.monitors.length > 1 ? `<span class="pill">Display ${w.monitor + 1}</span>` : ''}</span></div>
            <div class="screen-win-acts">${w.active ? '' : `<button class="btn sm" data-skey="win:focus:${w.id}" aria-label="Switch to ${esc(w.app || w.title)}">Switch</button>`}${w.min ? '' : `<button class="btn sm ghost" data-skey="win:minimize:${w.id}" aria-label="Minimize ${esc(w.app || w.title)}">Minimize</button>`}<button class="btn sm ghost" data-skey="win:close:${w.id}" aria-label="Close ${esc(w.app || w.title)}">Close</button></div></li>`).join('')}</ul>`;
      return `${head('Windows on the PC', '<button class="btn sm ghost" data-skey="windows-refresh" aria-label="Refresh the list">↻</button>')}${rows}
        <p class="muted">Windows marked “No remote control” run as administrator or are protected (like antivirus prompts): answer them at the PC, or switch to another window.</p>`;
    }
    if (sc.panel === 'keys') {
      const chosen = sc.keyset, groups = {};
      for (const [id, [label, , , group]] of Object.entries(SCREEN_CATALOG)) if (!chosen.includes(id)) (groups[group] ||= []).push([id, label]);
      const combo = id => { const [, code, m] = SCREEN_CATALOG[id]; return [...m.map(x => SCREEN_MODS[x][1]), code.replace(/^(Key|Digit)/, '').replace('MetaLeft', 'Win')].join('+'); };
      return `${head('Customize Keys')}
        <p class="muted">These shortcuts sit in the Keys row, in this order. Esc, Tab, the arrows and F1–F12 (Fn) are always there.</p>
        <ol class="screen-kset">${chosen.map((id, i) => `<li><span>${esc(SCREEN_CATALOG[id][0])} <small class="muted">${esc(combo(id))}</small></span>
          <button class="btn sm ghost" data-skey="kset:up:${id}" aria-label="Move ${esc(SCREEN_CATALOG[id][0])} earlier"${i ? '' : ' hidden'}>↑</button><button class="btn sm ghost" data-skey="kset:down:${id}" aria-label="Move ${esc(SCREEN_CATALOG[id][0])} later"${i < chosen.length - 1 ? '' : ' hidden'}>↓</button><button class="btn sm ghost" data-skey="kset:del:${id}" aria-label="Remove ${esc(SCREEN_CATALOG[id][0])}">✕</button></li>`).join('') || '<li class="muted">No shortcuts chosen. Add some below.</li>'}</ol>
        ${Object.entries(groups).map(([g, items]) => `<h3>${g}</h3><div class="screen-kadd">${items.map(([id, label]) => `<button class="btn sm ghost" data-skey="kset:add:${id}" title="${esc(combo(id))}">+ ${esc(label)}</button>`).join('')}</div>`).join('')}
        <div class="screen-panel-acts"><button class="btn sm ghost" data-skey="kset:reset">Reset to default</button><button class="btn sm primary" data-skey="close-panel">Done</button></div>`;
    }
    return '';
  }
  function renderScreenPanel() {
    const el = $('#screenPanel');
    if (!el) return;
    const html = S.screen.state === 'live' ? screenPanelHtml() : '';
    // Keep the scroll position, and focus and selection in the text box being typed in, across re-renders.
    const top = el.scrollTop, a = document.activeElement, id = el.contains(a) ? a.id : '', sel = id ? [a.selectionStart, a.selectionEnd] : null;
    el.hidden = !html;
    el.innerHTML = html;
    el.setAttribute('aria-labelledby', 'screenPanelTitle');
    el.scrollTop = top;
    const b = id && document.getElementById(id);
    if (b) { b.focus({ preventScroll: true }); try { b.setSelectionRange(...sel); } catch {} }
  }
  function renderScreenBar() {
    const sc = S.screen, bar = $('#screenBar');
    if (!bar || sc.state !== 'live') return;
    const touch = screenTouchUi(), ctl = !sc.viewOnly;
    const tog = (k, label, on, title) => `<button class="btn sm ${on ? 'on' : 'ghost'}" data-skey="${k}" aria-pressed="${on}" title="${esc(title)}" aria-label="${esc(title)}">${label}</button>`;
    const act = (k, label, title) => `<button class="btn sm ghost" data-skey="${k}" title="${esc(title)}" aria-label="${esc(title)}">${label}</button>`;
    const key = (code, label, title) => `<button class="btn sm ghost" data-skey="key:${code}" title="${esc(title || label)}" aria-label="${esc(title || label)}">${label}</button>`;
    const mons = sc.monitors.length > 1 ? `<select data-sset="monitor" aria-label="Display">${sc.monitors.map((m, i) => `<option value="${i}"${i === sc.current ? ' selected' : ''}>Display ${i + 1}${m.primary ? ' (main)' : ''} · ${m.w}×${m.h}</option>`).join('')}</select>` : '';
    const quality = `<select data-sset="quality" aria-label="Picture quality">${Object.entries(SCREEN_QUALITY).map(([k, v]) => `<option value="${k}"${k === sc.quality ? ' selected' : ''}>${v}</option>`).join('')}</select>`;
    const viewOnly = tog('viewOnly', 'View only', sc.viewOnly, 'Watch without sending mouse or keyboard input');
    // Fill: on a landscape phone, pinched out below the size that fills the width.
    const fit = sc.scale > 1.01 ? act('fit', 'Fit', 'Zoom back out to fit') : sc.scale < 0.99 ? act('fit', 'Fill', 'Fill the width again') : '';
    const mods = Object.entries(SCREEN_MODS).map(([k, [, label]]) => tog('mod:' + k, label, sc.mods.has(k), `${label} for the next key, click or tap; tap again to press ${label} alone`)).join('');
    const keys = key('Escape', 'Esc', 'Escape') + key('Tab', 'Tab') + key('ArrowLeft', '←', 'Left') + key('ArrowUp', '↑', 'Up') + key('ArrowDown', '↓', 'Down') + key('ArrowRight', '→', 'Right') + key('Enter', '⏎', 'Enter') + key('Backspace', '⌫', 'Backspace') + key('Delete', 'Del', 'Delete');
    const nav5 = key('Home', 'Home') + key('End', 'End') + key('PageUp', 'PgUp', 'Page Up') + key('PageDown', 'PgDn', 'Page Down');
    const fkeys = Array.from({ length: 12 }, (_, i) => key('F' + (i + 1), 'F' + (i + 1))).join('');
    const combos = sc.keyset.map(id => { const [label, code, m] = SCREEN_CATALOG[id]; return `<button class="btn sm ghost" data-skey="combo:${id}" title="${esc([...m.map(x => SCREEN_MODS[x][1]), code.replace(/^(Key|Digit)/, '').replace('MetaLeft', 'Win')].join('+'))}">${esc(label)}</button>`; }).join('');
    const edit = act('panel:keys', '✎', 'Customize the Keys row');
    const find = act('find', '◎', 'Find the PC\'s cursor');
    const tools = (ctl ? act('panel:clip', '📋', 'Clipboard: send text to the PC, get its clipboard') + act('panel:windows', '▣', 'Windows on the PC: switch, minimize or close') : '')
      + tog('follow', '⌖', sc.follow, 'While zoomed in, follow the PC\'s cursor and text caret') + act('panel:help', '?', 'Gestures and help');
    if (!touch) {
      bar.innerHTML = `${mons}${quality}${viewOnly}${fit}${find}${tools}<span class="screen-sep"></span>${ctl ? `${mods}${keys}${tog('fn', 'Fn', sc.fn, 'F1–F12')}${sc.fn ? fkeys : ''}${act('panel:keys', 'Shortcuts', 'Customize and use shortcuts')}` : ''}`;
      if (ctl && sc.keyset.length) bar.insertAdjacentHTML('beforeend', `<span class="screen-combos">${combos}</span>`);
      return;
    }
    // Phones: one row of what's used all the time; settings (⋯) and the extra keys (Keys) open as rows below it on demand,
    // so the picture keeps the height. The key rows scroll sideways; their fading edge shows there is more. Held sideways, the
    // header goes and the main row becomes a column beside the picture, so it carries the sidebar button, the connection bars and ⋯ carries
    // Disconnect (screen-land).
    const full = document.fullscreenElement?.id === 'screenView' || sc.max;
    const typing = document.activeElement?.id === 'screenType';
    const more = sc.more ? `<div class="screen-row">${mons}${quality}${viewOnly}${ctl && !sc.trackpad ? tog('scroll', '↕ Scroll', sc.scroll, 'One-finger drag scrolls instead of dragging') : ''}${ctl ? tog('loupe', '🔍 Magnifier', sc.loupe, 'Show a magnifier under your finger while pointing') : ''}${tools}<button class="btn sm screen-land" data-act="screenStop">Disconnect</button></div>` : '';
    const extra = ctl && sc.keys ? `<div class="screen-row screen-keys">${mods}${keys}${nav5}</div>
      <div class="screen-row screen-keys">${tog('fn', 'Fn', sc.fn, sc.fn ? 'Back to your shortcuts' : 'F1–F12')}${sc.fn ? fkeys : edit + combos}</div>` : '';
    const nav = `<button class="btn sm ghost screen-land" data-act="nav" aria-label="Open navigation" aria-expanded="${$('#app').classList.contains('nav-open')}" aria-controls="sidebar"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18v14H3ZM9 5v14"/></svg></button>`;
    bar.innerHTML = `<div class="screen-row">${nav}${ctl ? tog('trackpad', 'Trackpad', sc.trackpad, 'Move the pointer like a laptop touchpad instead of touching where to click') + tog('keyboard', '⌨', typing, typing ? 'Close the keyboard' : 'Open the keyboard') + tog('keys', 'Keys', sc.keys, 'Ctrl, Alt, Win, arrows, Esc, F-keys and shortcuts') : ''}
      ${sc.viewOnly && !sc.more ? viewOnly : ''}${find}${fit}<span class="screen-sep"></span><span class="screen-land">${screenQualityHtml()}</span>${tog('full', '⛶', full, full ? 'Leave full screen' : 'Full screen')}${tog('more', '⋯', sc.more, 'Display, quality, clipboard, windows and more')}</div>${more}${extra}`;
  }
  function screenMsgHtml() {
    const sc = S.screen, info = sc.info, spin = t => `<div class="working"><span class="spinner"></span> ${esc(t)}</div>`;
    if (sc.state === 'live') return sc.drawn ? '' : spin('Waiting for the first picture…');
    if (sc.state === 'connecting') return spin(sc.reconnecting || sc.retries ? 'Reconnecting to the PC\'s screen…' : 'Connecting to the PC\'s screen…');
    if (!info) return sc.error ? `<p>${esc(sc.error)}</p><button class="btn sm" data-act="screenCheck">Try again</button>` : spin('Loading…');
    if (!info.supported) return '<p>Screen sharing needs the companion to run on Windows.</p>';
    if (!info.enabled) return `<h2>Screen sharing is off</h2><p>${info.desktop
      ? 'On the PC, open the OMP Control Room tray menu and turn on <b>Allow screen sharing and control</b>.'
      : 'Start the companion on the PC with <code>OMP_WEB_SCREEN=1</code> set, for example <code>setx OMP_WEB_SCREEN 1</code>, then run <code>start.bat</code> again from a new console.'}</p>
      <p class="muted">It can only be turned on at the PC. Then anyone with this dashboard's password or connection token can see its screen and use its mouse and keyboard.</p>
      <button class="btn sm" data-act="screenCheck">Check again</button>`;
    if (sc.state === 'error' && sc.reconnecting) return `${spin(`Connection lost. Reconnecting (try ${sc.reconnecting} of 5)…`)}<p class="muted">Nothing is held down on the PC meanwhile.</p><button class="btn sm" data-act="screenStart">Reconnect now</button>`;
    if (sc.state === 'error') return `<p>${esc(sc.error)}</p><button class="btn sm primary" data-act="screenStart">Reconnect</button>`;
    // Another device viewing now (GET /api/screen): connecting takes over from it.
    const other = info.viewer ? `<p class="muted">${esc(info.viewer.address || 'Another device')} is viewing this PC now${info.viewer.input?.blocked ? `, and ${esc(info.viewer.input.blocked.app || 'a window')} in front doesn't accept remote control` : ''}. Connecting takes over from it.</p>` : '';
    return `${other}<button class="btn primary" data-act="screenStart">Connect</button>`;
  }
  function renderScreen() {
    if (!$('#screenMeta')) return;
    const sc = S.screen, live = sc.state === 'live';
    renderScreenMeta();
    if (!live) sc.max = false;
    $('#screenView').classList.toggle('max', sc.max);
    $('#screenView').classList.toggle('live', live);
    // Phones get ⛶ in the toolbar, which stays on screen in full screen; desktops keep it up here, next to Disconnect.
    $('#screenActs').innerHTML = (live && document.fullscreenEnabled && !screenTouchUi() ? '<button class="btn sm ghost" data-act="screenFull" title="Full screen" aria-label="Full screen">⛶</button>' : '')
      + (live || sc.state === 'connecting' || (sc.state === 'error' && sc.reconnecting) ? '<button class="btn sm" data-act="screenStop">Disconnect</button>' : '');
    const bar = $('#screenBar');
    bar.hidden = !live;
    bar.classList.toggle('rows', screenTouchUi());
    renderScreenBar();
    const msg = screenMsgHtml(), m = $('#screenMsg');
    m.hidden = !msg; m.innerHTML = msg;
    const note = $('#screenNote');
    note.hidden = !(live && sc.note); note.textContent = sc.note;
    $('#screenStage').classList.toggle('off', !live);
    $('#screenCanvas').hidden = !sc.w;
    renderScreenBlock();
    if ($('#screenPanel').hidden === Boolean(live && sc.panel)) renderScreenPanel();
  }

  return { buildScreen, loadScreenInfo, screenConnect, screenDisconnect, leaveScreen, renderScreen };
}

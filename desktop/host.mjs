// Companion host for the Tauri shell: runs the companion and talks line-delimited JSON over stdin/stdout.
// Events: {"event":"progress","stage","ms"} (startup: each stage as it begins, ms since the host started, repeated as a
//   heartbeat every few seconds until ready; stages: runtime, environment, modules, port, settings, then createCompanion's
//   files, sessions, setup, cleanup, save, then network | listen)
//   | {"event":"ready","port","token","lan"} (lan: network access restored from the last launch) | {"event":"fatal","message"} | {"event":"attention","title","body"} (a session finished, failed or asks something)
//   | {"event":"screen","address"} (a device started viewing and controlling this PC; address null when it stopped)
//   | {"event":"screen-note","text"} (the viewer read this PC's clipboard: shown as a notification on the PC)
//   | {"event":"restart"} (Restart companion, or the restart after an OMP SDK update: the host exits next, and the shell starts a new one)
//   | {"event":"quit-progress","done","total"} (an update quit stopping the sessions, before its reply).
// Requests: {"id","cmd":"busy"|"lan"|"screen"|"links"|"quit",...} → {"id","ok":true,...} | {"id","ok":false,"error"}.
//   {"cmd":"quit","resume":true} hands running turns to the new version. When this is unavailable, the
//   update-paused event reports the fallback and a resume note tells the next version which turns to resume.
// Asks: {"req":N,"what":"app-update"} → {"res":N,"ok":true,"state":"up-to-date"|"downloading"|"installing"|"error",…}
//   (the companion asking the shell for an app update; the shell installs and restarts without asking).
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { lookup } from 'node:dns/promises';
import { adoptLoginShellEnv } from './shell-env.mjs';

// stdout carries only protocol lines; the shell ignores anything that is not JSON.
const send = (msg, cb) => process.stdout.write(JSON.stringify(msg) + '\n', cb);

// Startup progress. The shell waits as long as the host keeps reporting (a stage, or this heartbeat), so a cold start
// right after Windows boots, slow but moving, never fails; it shows the stage in its startup window and keeps the
// timings in startup.log. Each stage's time also goes to stderr for the crash log's tail.
// The heartbeat is a timer: it fires only while the event loop is free. Nothing on the way to ready may hold the loop
// (importing OMP's SDK did, for over 30 s after a cold boot, and the shell took the silence for a hang): such work runs
// in companion.start() after ready. A heartbeat that comes late says so on stderr, naming the stage, so a report tells a
// step that held the loop (slow, synchronous) from one that waited (no late heartbeat, the stage just ran long).
const startedAt = Date.now();
let stage = '', stageAt = startedAt;
const progress = name => {
  const now = Date.now();
  if (stage) console.error(`Startup: ${stage} took ${now - stageAt} ms`);
  stage = name; stageAt = now;
  send({ event: 'progress', stage, ms: now - startedAt });
};
const BEAT = 5000;
let beatAt = Date.now();
const heartbeat = setInterval(() => {
  const now = Date.now(), held = now - beatAt - BEAT;
  beatAt = now;
  if (held > 2000) console.error(`Startup: the event loop was held for about ${Math.round(held / 1000)} s at the "${stage}" stage (${now - stageAt} ms into it).`);
  send({ event: 'progress', stage, ms: now - startedAt });
}, BEAT);
const startupDone = () => {
  clearInterval(heartbeat);
  if (stage) console.error(`Startup: ${stage} took ${Date.now() - stageAt} ms; ready ${Date.now() - startedAt} ms after the host started.`);
  stage = '';
};
progress('runtime');
// A login launch (Start with Windows / Open at Login): the network may not be up yet, so the OMP update check waits for it.
const autostart = process.env.OMP_WEB_AUTOSTART === '1';
delete process.env.OMP_WEB_AUTOSTART;

// A macOS app opened from Finder or the Dock gets launchd's bare environment: take the login shell's (PATH, API keys,
// OMP_* settings) first. The companion's modules are imported only afterwards because they read the environment as they load.
progress('environment');
const shellEnv = await adoptLoginShellEnv();
if (shellEnv.ms) console.error(`Startup: reading the login shell's environment took ${shellEnv.ms} ms.`);
// stdout carries the protocol, so this goes to stderr (the Tauri shell keeps its tail for crash reports).
if (shellEnv.error) console.error(`Could not read your login shell's environment (${shellEnv.error}); added to PATH: ${shellEnv.added.join(', ') || 'nothing'}.`);
progress('modules');
const { busySessions, createCompanion, portBusy, startupUpdate, tailscaleKeeper, tailscaleSelf } = await import('../companion/server.mjs');
const { restartHandoff } = await import('../companion/core/system.mjs');
const { defaultDataDir } = await import('../companion/omp/update.mjs');
const { launchHost } = await import('../companion/session-host/host-client.mjs');
const { sessionRuntime } = await import('../companion/session-host/session-runtime.mjs');
const { phoneLinks, pickTailnetHost } = await import('./links.mjs');

const port = Number(process.env.OMP_WEB_PORT || 4545);
const alreadyRunning = `The companion is already running on port ${port}, probably node companion/server.mjs or another OMP Control Room. Close it and try again.`;
let companion, closing, lan = false;
// A second listener on this PC's Tailscale address lets devices on the tailnet reach the app from launch while the LAN stays
// closed (the window needs 127.0.0.1 and only the tray toggle opens the LAN). With OMP_WEB_HOST unset the address comes from
// `tailscale status` and is rechecked every 30 s, following Tailscale as it connects, disconnects or changes address. A lookup
// that finds nothing (tailscaled reconnecting, a timeout) keeps the listener until the last good one is 5 minutes old
// (tailscaleKeeper, as the Host/Origin gate does): closing it at once dropped every phone over a blip.
// OMP_WEB_HOST naming a tailnet address (100.x.y.z or fd7a:115c:a1e0::…) pins it; any other OMP_WEB_HOST turns the listener off.
// While the toggle is on, 0.0.0.0 covers the tailnet and this listener steps aside.
const envHost = process.env.OMP_WEB_HOST || '';
const autoTailnet = !envHost;
const TAILNET_CHECK = 30000;
// listen() and close() answer through callbacks. One that never fires (a socket whose peer never closes, a runtime quirk) held
// the chain below forever: no later open or close ran and the listener never came back. Past this limit the step goes on.
const STEP_LIMIT = 10000;
const keepTailscale = tailscaleKeeper();
// tailnetBroken: the listener reported an error after it started; the next check replaces it.
let tailnet, tailnetHost = '', tailnetUp = false, tailnetBroken = false, tailnetRetry, tailnetTask = Promise.resolve();
// A failed step must not break the chain: every later open or close would be skipped.
const tailnetStep = step => (tailnetTask = tailnetTask.then(step).catch(e => console.error(`Tailnet listener: ${e.message}`)));

// p's value, or `late` when p has not settled within STEP_LIMIT.
function within(p, late) {
  let timer;
  return Promise.race([p, new Promise(resolve => { timer = setTimeout(resolve, STEP_LIMIT, late); })]).finally(() => clearTimeout(timer));
}

// Resolves with true once srv listens on host, with the listen error, or with null when neither came within STEP_LIMIT.
function listenOn(srv, host) {
  return new Promise(resolve => {
    const done = v => { clearTimeout(timer); srv.off('error', done).off('listening', onListening); resolve(v); };
    const onListening = () => done(true);
    const timer = setTimeout(done, STEP_LIMIT, null);
    srv.once('error', done).once('listening', onListening);
    try { srv.listen(port, host); } catch (e) { done(e); }
  });
}

// Exit in the write callback: on Windows a pipe write can still be pending when exit() runs.
const fatal = message => { clearInterval(heartbeat); send({ event: 'fatal', message }, () => process.exit(1)); };

// The companion asks the shell for what only it can do ({"req":N,"what":…} on stdout); the shell answers with
// {"res":N,…} on stdin. The app update is the first: the dashboard says what it found, then the app restarts.
let asked = 0;
const answers = new Map();
function askShell(what, timeout = 60000, more = {}) {
  const req = ++asked;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { answers.delete(req); reject(Object.assign(new Error('The app did not answer. Try again.'), { code: 'ETIMEDOUT' })); }, timeout);
    answers.set(req, {
      resolve: msg => { clearTimeout(timer); resolve(msg); },
      reject: error => { clearTimeout(timer); reject(error); },
    });
    send({ ...more, req, what });
  });
}
// The app's own version, from the shell at launch: after an update it differs, and the dashboard says the update worked.
const appVersion = process.env.OMP_WEB_APP_VERSION || '';
delete process.env.OMP_WEB_APP_VERSION;

// Windows starts each session outside the companion's job object. The shell
// derives the path itself and never accepts an executable from a request.
// On macOS a detached host inherits the user's login shell environment.
const runtime = sessionRuntime({
  dataDir: defaultDataDir(), version: process.env.OMP_WEB_DESKTOP_DEV ? '' : appVersion,
  launch: (options, isolated) => process.platform === 'win32'
    ? askShell('start-session-host', 15_000, { ...options, isolated: !!isolated })
    : launchHost({ ...options, ...isolated }),
});
delete process.env.OMP_WEB_DESKTOP_DEV;

// Rebind the same server instead of restarting the companion: close() would kill every running agent.
// The Host/Origin allowlist is recomputed from server.address() per request, so it follows the new bind.
// The screen viewer goes first: a device that lost access must not keep watching. closeServer() ends every connection,
// upgraded ones included, so nothing keeps the close waiting; should it still not call back, the bind goes ahead.
async function bind(host) {
  const server = companion.server;
  companion.closeScreen();
  if (!await within(companion.closeServer(server).then(() => true), false)) console.error(`Closing the listener on port ${port} took over 10 s; binding ${host} anyway.`);
  const result = await listenOn(server, host);
  if (result !== true) throw result || new Error(`Listening on ${host}:${port} did not finish within 10 s.`);
}

async function setLan(on) {
  try {
    if (on) await closeTailnet();
    await bind(on ? '0.0.0.0' : '127.0.0.1'); lan = on;
    if (!on) openTailnet();
    return { lan };
  } catch (e) {
    await bind('127.0.0.1').catch(() => {});
    lan = false;
    openTailnet();
    throw e;
  }
}

// Tailscale often connects after the app starts (both start at sign-in), so an address that is not up yet is retried every 30 s.
// The timer keeps running while listening: auto mode follows a dropped or changed address, and both modes replace a listener
// that stopped or failed.
function openTailnet() {
  clearTimeout(tailnetRetry);
  return tailnetStep(async () => {
    if (lan || closing) return;
    const retry = () => { clearTimeout(tailnetRetry); tailnetRetry = setTimeout(openTailnet, TAILNET_CHECK); tailnetRetry.unref?.(); };
    let want = pickTailnetHost(envHost, null);
    if (autoTailnet) {
      const found = await within(tailscaleSelf().catch(() => null), null);
      want = pickTailnetHost('', keepTailscale(found));
      if (!found && tailnetUp && want === tailnetHost) console.error(`Tailscale did not report this PC's address; keeping the listener on ${tailnetHost}:${port} until it has been gone for 5 minutes.`);
    }
    if (lan || closing) return;
    if (tailnetUp && want === tailnetHost && !tailnetBroken && tailnet.listening) return retry();
    if (tailnetUp) {
      console.error(want === tailnetHost ? `The listener on ${tailnetHost}:${port} stopped working; starting a new one.` : `Stopped listening on ${tailnetHost}:${port}: Tailscale disconnected or changed its address.`);
      await stopTailnet();
    }
    if (!want) return autoTailnet && retry();
    // A listener that failed to listen is reused; a closed or stuck one was dropped, so this makes a new one.
    const srv = tailnet ??= newTailnet();
    const result = await listenOn(srv, want);
    if (result === true) {
      tailnetUp = true; tailnetHost = want;
      console.error(`Listening on the tailnet: http://${want.includes(':') ? `[${want}]` : want}:${port}/`);
    } else if (result) {
      console.error(`Could not listen on ${want}:${port} (${result.code || result.message}); is Tailscale connected? Retrying in 30 s.`);
    } else {
      console.error(`Listening on ${want}:${port} did not finish within 10 s; trying again with a new listener in 30 s.`);
      // Should it start listening after all, it closes at once instead of holding the port.
      tailnet = undefined;
      srv.once('listening', () => void companion.unserve(srv));
      void companion.unserve(srv);
    }
    retry();
  });
}

// Its 'error' handler stays for good. An error after it started listening (accept failing, say) marks it broken, and the check
// it starts replaces it; without a handler that error would crash the host. Errors while listening starts go to listenOn(),
// and a listener already replaced has nothing left to fix.
function newTailnet() {
  const srv = companion.serve();
  srv.on('error', e => {
    if (srv !== tailnet || !tailnetUp || tailnetBroken) return;
    console.error(`The listener on ${tailnetHost}:${port} failed (${e.code || e.message}); starting a new one.`);
    tailnetBroken = true;
    openTailnet();
  });
  return srv;
}

// Runs inside a tailnetStep. The screen viewer goes first, as in bind(). The closed listener leaves the companion for good
// (unserve), so a stuck one can't hold quit either; the next open makes a new one.
async function stopTailnet() {
  if (!tailnetUp) return;
  const srv = tailnet, host = tailnetHost;
  tailnetUp = false; tailnetBroken = false; tailnetHost = ''; tailnet = undefined;
  companion.closeScreen();
  if (!await within(companion.unserve(srv).then(() => true), false)) console.error(`Closing the listener on ${host}:${port} took over 10 s; went on without it.`);
}

// The timer is cleared again inside the step: an open step queued before this one may have rearmed it.
function closeTailnet() {
  clearTimeout(tailnetRetry);
  return tailnetStep(() => { clearTimeout(tailnetRetry); return stopTailnet(); });
}

// companion.close() closes every listener, the tailnet one included, and resolves with the IDs of the sessions it paused.
const shutdown = (onProgress, options) => { clearTimeout(tailnetRetry); return (closing ??= companion ? companion.close(onProgress, options) : Promise.resolve()); };

// The resume note: an app update (the tray's Install update, or a newer installer asking the app to quit) or a restart
// (Restart companion) writes {at, resume} here, and the next host resumes those sessions. Tray Quit, sign-out and crash
// recovery send a plain quit and leave none, so their sessions come back paused. Its own file: restart.json belongs to
// start.bat's companion, which may share the data dir, and the two never read each other's note. No token: the companion
// keeps its own in the data dir (connection-token), and a restart also carries the window's through the shell (OMP_WEB_DESKTOP_TOKEN).
const updateNote = path.join(defaultDataDir(), 'update-resume.json');
// Long enough for an installer that replaces node_modules; a note left by an install that failed goes stale after it.
const UPDATE_NOTE_MAX_AGE = 10 * 60 * 1000;

async function writeUpdateNote(resume) {
  if (!resume?.length) return;
  await fs.mkdir(path.dirname(updateNote), { recursive: true, mode: 0o700 });
  await fs.writeFile(updateNote, JSON.stringify({ at: Date.now(), resume }), { mode: 0o600 });
}

// Read once and deleted at once, so a later launch or a crash recovery resumes nothing. Stale or malformed: nothing.
async function takeUpdateNote() {
  const text = await fs.readFile(updateNote, 'utf8').catch(() => '');
  if (!text) return [];
  await fs.rm(updateNote, { force: true }).catch(e => console.error(`Could not remove the update note: ${e.message}`));
  return restartHandoff(text, Date.now(), UPDATE_NOTE_MAX_AGE)?.resume ?? [];
}

// "Allow phones on my network" and "Allow screen sharing and control" are remembered across launches: a phone paired over
// the LAN (192.168.x.x) must reach the PC again after a reboot, an app update or a quit without anyone opening the tray
// first. Only the tray changes them (the lan and screen commands); crash recovery and Restart companion start the new host
// with them already applied.
const networkFile = path.join(defaultDataDir(), 'desktop-network.json');
const savedNetwork = async () => (await fs.readFile(networkFile, 'utf8').then(JSON.parse).catch(() => null)) || {};
// One save at a time, each merging into the file, so a lan and a screen toggle never overwrite each other's choice.
let saving = Promise.resolve();
function saveNetwork(patch) {
  const run = saving.then(async () => {
    const next = { ...(await savedNetwork()), ...patch };
    await fs.mkdir(path.dirname(networkFile), { recursive: true, mode: 0o700 });
    await fs.writeFile(networkFile, JSON.stringify(next), { mode: 0o600 });
  });
  saving = run.catch(() => {});
  return run;
}

const commands = {
  busy: () => ({ busy: busySessions(companion.store.sessions) }),
  // The choice is saved once it took effect; one that failed (setLan threw) leaves the saved choice as it was.
  lan: async msg => {
    const result = await setLan(Boolean(msg.on));
    await saveNetwork({ lan: result.lan }).catch(e => console.error(`Could not save the network access setting: ${e.message}`));
    return result;
  },
  screen: async msg => {
    const screen = companion.setScreen(Boolean(msg.on));
    await saveNetwork({ screen }).catch(e => console.error(`Could not save the screen sharing setting: ${e.message}`));
    return { screen };
  },
  links: async () => ({ links: phoneLinks(os.networkInterfaces(), port, await tailscaleSelf()) }),
};

async function handle(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || typeof msg !== 'object') return;
  const { id, cmd } = msg;
  if (cmd === 'quit') {
    try {
      const update = msg.resume === true;
      const progress = ({ done, total }) => send({ event: 'quit-progress', done, total });
      const paused = await shutdown(update ? progress : undefined, { update, canDetach: () => runtime.canDetach() });
      if (update && paused?.length) {
        // Written before the reply, so the new version cannot miss the fallback note.
        let saved = true;
        try { await writeUpdateNote(paused); }
        catch (e) { saved = false; console.error(`Could not save the sessions to resume after the update: ${e.message}`); }
        send({ event: 'update-paused', count: paused.length, saved });
      }
    } finally { send({ id, ok: true }, () => process.exit(0)); }
    return;
  }
  try {
    const run = commands[cmd];
    if (!run) throw new Error(`Unknown command: ${cmd}`);
    send({ id, ok: true, ...(await run(msg)) });
  } catch (e) {
    send({ id, ok: false, error: e.message });
  }
}

function listen() {
  readline.createInterface({ input: process.stdin }).on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    // The shell's answer to askShell: settle the request instead of reading it as a command.
    if (msg && msg.res !== undefined) {
      const pending = answers.get(msg.res);
      if (!pending) return;
      answers.delete(msg.res);
      if (msg.ok === false) pending.reject(new Error(msg.error || 'The app reported an error.')); else pending.resolve(msg);
      return;
    }
    void handle(line);
  });
  // The shell died or closed the pipe: save sessions as paused and stop every OMP process instead of leaving an orphan.
  process.stdin.once('close', async () => {
    try { await shutdown(); } finally { process.exit(0); }
  });
}

// A previous companion still shutting down (a quit or restart moments ago, the session before a sign-out) can hold the
// port for a few seconds: wait that long before calling it another running companion.
const PORT_WAIT = 5000;
async function portFree() {
  for (const until = Date.now() + PORT_WAIT; ;) {
    if (!await portBusy(port)) return true;
    if (Date.now() >= until) return false;
    await new Promise(r => setTimeout(r, 500));
  }
}

// Right after sign-in the network (Wi-Fi, DNS, a VPN) often comes up after the app: a login launch looks the update
// server up until it resolves, for at most NETWORK_WAIT, before the OMP update check runs.
const NETWORK_WAIT = 5 * 60 * 1000;
async function networkUp() {
  for (const until = Date.now() + NETWORK_WAIT; ;) {
    const found = await Promise.race([lookup('github.com').then(() => true, () => false), new Promise(r => setTimeout(r, 5000, false))]);
    if (found) return true;
    if (Date.now() >= until) return false;
    await new Promise(r => setTimeout(r, 15000));
  }
}

// The OMP update runs after ready, never in the way of the dashboard: the companion starts with the OMP that is installed.
// It used to run first, with up to 45 s for `omp update`, and right after Windows starts (no network or DNS yet) that
// wait plus a cold Bun went past the shell's limit ("did not start within 60 seconds"). A newer OMP SDK installed here
// loads in a new process, so the companion restarts once no session is working (restartWhenIdle). Without OMP it is
// installed here too, in the background. Each process pins the SDK it imports before pruning can remove it.
async function backgroundUpdate(skipCli) {
  if (process.env.OMP_WEB_NO_UPDATE === '1') return;
  // Leaves the first seconds to the dashboard's own requests; a login launch first waits for the network.
  await new Promise(r => setTimeout(r, autostart ? 15000 : 3000));
  if (closing) return;
  if (autostart && !skipCli && !await networkUp()) {
    console.error('The network did not come up within 5 minutes of signing in; the OMP update check is skipped until the next start (Settings › Update checks now).');
    skipCli = true;
  }
  if (closing) return;
  const settle = r => { if (r?.status === 'installed' && !closing) companion.restartWhenIdle(); };
  try {
    const update = await startupUpdate({ skipCli, log: m => console.error(m) });
    settle(update.sdk);
    update.sdkLate?.then(settle).catch(() => {});
  } catch (e) { console.error(`The OMP update check failed: ${e.message}`); }
}

async function main() {
  listen();
  // Before createCompanion: it pauses running sessions and saves workspace.json, which would clobber a live companion.
  progress('port');
  if (!await portFree()) return fatal(alreadyRunning);
  // The resume note and the network/screen choices of the last launch: small files, but a cold disk can be slow.
  progress('settings');
  const resume = await takeUpdateNote();
  const network = await savedNetwork(), screen = network.screen === true, wantLan = network.lan === true;
  // A restart skips the `omp update` check (the shell sets OMP_WEB_NO_CLI_UPDATE) while still syncing the OMP SDK. Read
  // now and removed before OMP processes can inherit it.
  const skipCli = process.env.OMP_WEB_NO_CLI_UPDATE === '1';
  delete process.env.OMP_WEB_NO_CLI_UPDATE;
  // OMP_WEB_NO_TOKEN=1 (read by createCompanion) embeds the token in the page: phones need no token, anyone on the LAN gets control.
  // Attention events become native notifications in the shell; it skips them while the main window has focus.
  const verbs = { review: 'is ready for review', error: 'failed', question: 'is asking a question' };
  const onAttention = a => send({ event: 'attention', title: `${a.title} ${verbs[a.kind] || 'needs you'}`.slice(0, 200), body: a.detail || 'Open OMP Control Room to continue.' });
  // Screen sharing comes back as the tray left it (desktop-network.json); OMP_WEB_SCREEN doesn't apply here.
  const onScreen = v => send({ event: 'screen', address: v?.address ?? null });
  // Something the viewer did that the PC's user should know about (reading the clipboard): a notification in the shell.
  const onScreenNote = text => send({ event: 'screen-note', text });
  // A host the shell restarts after a crash, or the first one after an app update, keeps the window's token (unless a
  // password is the token); createCompanion saves it as this PC's token. Removed from the environment at once, so OMP's
  // tools and CLI runs never inherit it.
  const token = process.env.OMP_WEB_DESKTOP_TOKEN;
  delete process.env.OMP_WEB_DESKTOP_TOKEN;
  // Restart companion: the sessions are paused and saved already; the working ones go to the resume note, the shell is told
  // this exit is meant, and once the companion closed the host exits. The shell starts a new host on the same port and token.
  const restart = async resume => {
    await writeUpdateNote(resume).catch(e => console.error(`Could not save the sessions to resume after the restart: ${e.message}`));
    return async () => {
      send({ event: 'restart' });
      try { await shutdown(); } finally { process.exit(0); }
    };
  };
  // The dashboard's ⋯ menu, also from a phone: the shell checks, downloads, installs and restarts into a newer version.
  const appUpdate = () => askShell('app-update');
  // Its steps report as their own stages (files, sessions, setup, cleanup, save). Loading OMP's SDK, resuming the sessions
  // of the resume note and discarding drafts wait for start() after ready (deferStart): none of them holds up the window.
  const sessionHost = { launch: runtime.launch };
  try { companion = await createCompanion({ desktop: true, sessionHost, deferStart: true, onStage: progress, onAttention, screen, onScreen, onScreenNote, restart, appUpdate, appVersion, ...(token && !process.env.OMP_WEB_PASSWORD ? { token } : {}), ...(resume.length ? { resume } : {}) }); }
  catch (e) { return fatal(`The companion could not start: ${e.message}`); }
  void runtime.prune().catch(() => console.error('Old session runtimes could not be cleaned up. Will try again next launch.'));
  const { server } = companion;
  // Network access comes back as it was left (desktop-network.json) in the first listen, 0.0.0.0 instead of 127.0.0.1, so it costs no
  // rebind and the tray shows the state the host is in at ready. Should 0.0.0.0 fail, the app starts on 127.0.0.1 alone.
  progress(wantLan ? 'network' : 'listen');
  let listened = await listenOn(server, wantLan ? '0.0.0.0' : '127.0.0.1');
  if (listened === true) lan = wantLan;
  else if (wantLan) {
    console.error(`Could not allow phones on the network again: ${listened?.message || 'listening did not finish within 10 s'}`);
    listened = await listenOn(server, '127.0.0.1');
  }
  if (listened !== true) return fatal(listened?.code === 'EADDRINUSE' ? alreadyRunning : `The companion could not start: ${listened?.message || `listening on port ${port} did not finish within 10 s`}`);
  // With the LAN open, 0.0.0.0 covers the tailnet; otherwise its listener opens in the background (Tailscale's lookup
  // never holds up ready) and follows Tailscale from there.
  if (!lan) openTailnet();
  startupDone();
  send({ event: 'ready', port, token: companion.token, lan, screen: companion.setScreen(screen) });
  const begun = Date.now();
  companion.start().then(
    () => console.error(`Startup: the work after ready (draft cleanup, resumed sessions; OMP loads on its own) was under way ${Date.now() - begun} ms after ready.`),
    e => console.error(`The companion's background work after ready failed: ${e.message}`));
  void backgroundUpdate(skipCli);
}

main();

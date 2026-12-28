// OMP Control Room desktop shell: runs the companion through the bundled Bun and shows the dashboard.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod autostart;
#[cfg(windows)]
mod fast;
mod host;
mod update;

use host::{Host, Ready};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, TrayIconEvent};
use tauri::tray::TrayIconBuilder;
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalSize, RunEvent, Url, Webview, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent, Wry};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::Update;
use tauri_plugin_window_state::StateFlags;

const TITLE: &str = "OMP Control Room";
// Engine crashes normally affect just their session. Restart a failed companion up to this many times within RESTART_WINDOW.
const RESTARTS: usize = 3;
const RESTART_WINDOW: Duration = Duration::from_secs(600);
const RESTART_DELAYS: [u64; RESTARTS] = [1, 5, 15];
// The watchdog asks the companion every PING_EVERY; this many unanswered asks in a row mean it is stuck.
const PING_EVERY: Duration = Duration::from_secs(30);
const PING_TIMEOUT: Duration = Duration::from_secs(15);
const PING_MISSES: u32 = 3;
const UPDATE_EVERY: Duration = Duration::from_secs(6 * 3600);
// Where the app stays while its window is closed: the notification area on Windows, the menu bar (and Dock) on macOS.
#[cfg(target_os = "macos")]
const TRAY: &str = "the menu bar";
#[cfg(not(target_os = "macos"))]
const TRAY: &str = "the tray";

struct Shell {
    // Replaced when the companion is restarted (Restart companion, or after a crash).
    host: Mutex<Arc<Host>>,
    port: u16,
    token: String,
    lan: Mutex<bool>,
    screen: Mutex<bool>,
    // Address of the device viewing and controlling this PC, shown in the tray while it is connected.
    viewer: Mutex<Option<String>>,
    links: Mutex<Vec<(String, String)>>,
    quitting: AtomicBool,
    host_closed: AtomicBool,
    // When the companion stopped unexpectedly, for the restart limit.
    crashes: Mutex<Vec<Instant>>,
    // Set by the watchdog before it kills a companion that stopped answering.
    hung: AtomicBool,
    // Set when the companion said it is restarting itself (Restart companion): its exit is meant, not a crash.
    restarting: AtomicBool,
    // A newer signed release found by the update check (src/update.rs prepares and installs it; the tray offers it).
    update: Mutex<Option<Update>>,
    updating: AtomicBool,
}

impl Shell {
    fn host(&self) -> Arc<Host> {
        self.host.lock().clone()
    }
}

static POPUPS: AtomicU64 = AtomicU64::new(0);

// ---------- startup ----------
// The tray icon and a startup window come up at once; the companion starts behind them, and the window moves to the
// dashboard when it is ready. A start that fails shows the error with Retry in that window instead of ending the app.

/// A login launch (Start with Windows / Open at Login, `--autostart`): only the tray icon appears.
static AUTOSTART: AtomicBool = AtomicBool::new(false);
/// Quit while the companion is still starting: boot stops it and ends the app.
static START_ABORT: AtomicBool = AtomicBool::new(false);
/// Whether the window comes to the front once the dashboard loads: not for a login launch, nor after the user hid the
/// startup window; a failed start that showed its error does.
static SHOW_DASHBOARD: AtomicBool = AtomicBool::new(true);
static DASHBOARD_LOADED: AtomicBool = AtomicBool::new(false);
static TOLD_ABOUT_TRAY: AtomicBool = AtomicBool::new(false);
/// What the startup window shows ({"state":"starting","stage",…} or {"state":"error",…}); None once the companion runs.
static STARTUP: Mutex<Option<Value>> = parking_lot::const_mutex(None);
/// Retry (true) or Quit (false) after a failed start, from the startup window or the tray.
static START_CHOICE: Mutex<Option<mpsc::Sender<bool>>> = parking_lot::const_mutex(None);
/// A login launch tries again by itself once, after this long, before it shows an error.
const AUTOSTART_RETRY: Duration = Duration::from_secs(10);
/// The bundled startup page (local-dist/starting.html).
const STARTING_PAGE: &str = "starting.html";

/// Shows the state in the startup window (if it is on its startup page) and the tray.
fn set_startup(app: &AppHandle, state: Value) {
    *STARTUP.lock() = Some(state);
    push_startup(app);
    refresh_menu(app);
}

/// A new stage reported by the starting companion.
fn startup_stage(app: &AppHandle, stage: &str) {
    let mut current = STARTUP.lock();
    let Some(state) = current.as_mut().filter(|s| s["state"] == "starting") else { return };
    state["stage"] = json!(stage);
    drop(current);
    push_startup(app);
}

fn push_startup(app: &AppHandle) {
    let Some(state) = STARTUP.lock().clone() else { return };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(main) = handle.get_webview("main") {
            let _ = main.eval(format!("window.ompStartup&&window.ompStartup({state})"));
        }
    });
}

/// The app's own pages (the startup page): tauri://localhost on macOS, http://tauri.localhost on Windows.
fn own_page(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

// The startup window's buttons navigate to /__startup/<action>; the navigation is cancelled and acted on here.
fn startup_action(app: &AppHandle, action: &str) {
    match action {
        "retry" => {
            if let Some(tx) = START_CHOICE.lock().take() {
                let _ = tx.send(true);
            }
        }
        "quit" => quit(app, QuitReason::User),
        "logs" => {
            if let Ok(dir) = app.path().app_log_dir() {
                let _ = fs::create_dir_all(&dir);
                let _ = app.opener().open_path(dir.to_string_lossy(), None::<&str>);
            }
        }
        "copy" => {
            let details = STARTUP.lock().as_ref().and_then(|s| s["details"].as_str().map(str::to_owned));
            if let Some(details) = details {
                let _ = app.clipboard().write_text(details);
            }
        }
        "hide" => {
            if let Some(window) = app.get_window("main") {
                SHOW_DASHBOARD.store(false, Ordering::SeqCst);
                let _ = window.hide();
                tell_about_tray(app);
            }
        }
        _ => {}
    }
}

// Quit (tray, app menu, startup window, an installer asking) before the companion runs: no session to save yet.
// boot() stops the starting companion and ends the app.
fn quit_starting(_app: &AppHandle) {
    START_ABORT.store(true, Ordering::SeqCst);
    if let Some(tx) = START_CHOICE.lock().take() {
        let _ = tx.send(false);
    }
}

/// Sleeps up to `total`; false when Quit came meanwhile.
fn wait_unless_quit(total: Duration) -> bool {
    let until = Instant::now() + total;
    while Instant::now() < until {
        if START_ABORT.load(Ordering::SeqCst) {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
    !START_ABORT.load(Ordering::SeqCst)
}

fn tell_about_tray(app: &AppHandle) {
    if !TOLD_ABOUT_TRAY.swap(true, Ordering::SeqCst) {
        let _ = app.notification().builder().title(TITLE).body(format!("Still running in {TRAY}.")).show();
    }
}

/// A failed start: the startup window shows what happened with Retry, Open log folder, Copy details and Quit, and the
/// tray offers Retry. Blocks until one is chosen: true to try again.
fn startup_failed(app: &AppHandle, error: &host::StartError, log: Option<PathBuf>) -> bool {
    let (tx, rx) = mpsc::channel();
    *START_CHOICE.lock() = Some(tx);
    if START_ABORT.load(Ordering::SeqCst) {
        return false;
    }
    let log = log.map(|p| p.display().to_string()).unwrap_or_default();
    let details = format!("OMP Control Room {} could not start its companion.

{error}{}", app.package_info().version, if log.is_empty() { String::new() } else { format!("

Log: {log}") });
    set_startup(
        app,
        json!({ "state": "error", "message": error.message.trim(), "stage": error.stage, "tail": error.tail.trim(), "timings": error.timings, "log": log, "details": details }),
    );
    SHOW_DASHBOARD.store(true, Ordering::SeqCst);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || show_main(&handle));
    rx.recv().unwrap_or(false)
}

fn error_dialog(app: &AppHandle, message: impl Into<String>) {
    app.dialog().message(message).title(TITLE).kind(MessageDialogKind::Error).blocking_show();
}

fn fetch_links(host: &Host) -> Vec<(String, String)> {
    let Ok(reply) = host.request(json!({ "cmd": "links" }), Duration::from_secs(15)) else { return Vec::new() };
    reply["links"]
        .as_array()
        .map(|links| {
            links
                .iter()
                .filter_map(|l| Some((l["label"].as_str()?.to_owned(), l["url"].as_str()?.to_owned())))
                .collect()
        })
        .unwrap_or_default()
}

fn paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let script = if cfg!(debug_assertions) {
        // Development runs the live repo files.
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../desktop/host.mjs")
    } else {
        app.path().resource_dir().map_err(|e| e.to_string())?.join("desktop/host.mjs")
    };
    // tauri-build copies externalBin next to the executable without the target-triple suffix (Contents/MacOS/bun in a macOS app).
    let bun = std::env::current_exe().map_err(|e| e.to_string())?.with_file_name(format!("bun{}", std::env::consts::EXE_SUFFIX));
    Ok((dunce::simplified(&bun).to_path_buf(), dunce::simplified(&script).to_path_buf()))
}

// Sessions that finished, failed or ask a question; the dashboard shows them itself when the window is in front.
// Screen viewers always notify: someone controlling this PC must never go unnoticed by the person sitting at it.
fn on_event(app: AppHandle) -> impl Fn(Value) + Send + 'static {
    move |msg: Value| match msg["event"].as_str() {
        Some("attention") => {
            let title = msg["title"].as_str().unwrap_or(TITLE).to_owned();
            let body = msg["body"].as_str().unwrap_or_default().to_owned();
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                // get_window: while the in-app browser is open, main holds two webviews and get_webview_window finds
                // none. The browser covers the dashboard, so it can't show the session itself then.
                let in_front = handle.get_webview(BROWSER).is_none() && handle.get_window("main").is_some_and(|w| {
                    w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false)
                });
                if !in_front {
                    let _ = handle.notification().builder().title(title).body(body).show();
                }
            });
        }
        Some("screen") => {
            let Some(shell) = app.try_state::<Shell>() else { return };
            let viewer = msg["address"].as_str().map(str::to_owned);
            // Turning sharing off in the tray also ends the view; the person who clicked it needs no toast for that.
            let body = match &viewer {
                Some(address) => Some(format!("{address} is now viewing and controlling this PC (mouse, keyboard and clipboard). Turn off screen sharing in the tray to stop it.")),
                None if *shell.screen.lock() => Some("Nobody is viewing this PC's screen anymore.".to_owned()),
                None => None,
            };
            *shell.viewer.lock() = viewer;
            if let Some(body) = body {
                let _ = app.notification().builder().title(TITLE).body(body).show();
            }
            refresh_menu(&app);
        }
        // The viewer read this PC's clipboard: remote control is never silent on the PC itself.
        Some("screen-note") => {
            if let Some(text) = msg["text"].as_str() {
                let _ = app.notification().builder().title(TITLE).body(text).show();
            }
        }
        Some("update-paused") => {
            let detail = if msg["saved"].as_bool() == Some(true) {
                "Working sessions had to pause for this update. They will resume when the app reopens."
            } else {
                "Working sessions paused for this update. The resume list could not be saved. Resume them in the dashboard."
            };
            let _ = app.notification().builder().title(TITLE).body(detail).show();
        }
        Some("restart") => {
            if let Some(shell) = app.try_state::<Shell>() {
                shell.restarting.store(true, Ordering::SeqCst);
            }
        }
        // An update quit saving the sessions: the update window's progress.
        Some("quit-progress") => update::saving(&app, msg["done"].as_u64().unwrap_or(0), msg["total"].as_u64().unwrap_or(1)),
        _ => {}
    }
}

// The companion ended: restart it. After a "restart" event the exit is meant (Restart companion); otherwise it is a crash,
// OMP taking the process down, or the watchdog.
fn on_exit(app: AppHandle) -> impl FnOnce(String) + Send + 'static {
    move |tail: String| {
        let Some(shell) = app.try_state::<Shell>() else {
            // Before the shell took over the host, as at startup: nothing to restart into yet.
            error_dialog(&app, format!("The companion stopped unexpectedly.\n\n{tail}"));
            app.exit(1);
            return;
        };
        if shell.quitting.load(Ordering::SeqCst) {
            return;
        }
        let app = app.clone();
        if shell.restarting.swap(false, Ordering::SeqCst) {
            thread::spawn(move || restart(&app));
        } else {
            thread::spawn(move || recover(&app, tail));
        }
    }
}

// A restart of the running companion (Restart companion, crash recovery, an update that did not install): same token,
// and Quit meanwhile stops it.
fn spawn_host(app: &AppHandle, restart_token: Option<&str>) -> Result<(Host, Ready), host::StartError> {
    static NEVER: AtomicBool = AtomicBool::new(false);
    let shell = app.try_state::<Shell>();
    let abort = shell.as_ref().map_or(&NEVER, |s| &s.quitting);
    start_host(app, restart_token, abort, |_| {})
}

fn start_host(app: &AppHandle, restart_token: Option<&str>, abort: &AtomicBool, on_progress: impl Fn(&str) + Send + 'static) -> Result<(Host, Ready), host::StartError> {
    let (bun, script) = paths(app)?;
    let version = app.package_info().version.to_string();
    let autostart = AUTOSTART.load(Ordering::SeqCst);
    host::spawn(&bun, &script, &version, restart_token, autostart, abort, on_progress, on_event(app.clone()), on_request(app.clone()), on_exit(app.clone()))
}

// A request from the companion that only the shell can answer: the dashboard's ⋯ menu asks for an app update (also from a
// phone), and the shell checks, downloads, installs and restarts without asking. Off this thread: the check can take a
// while, and the host's reader must stay free for quit replies.
fn on_request(app: AppHandle) -> impl Fn(Value, host::Reply) + Send + 'static {
    move |msg: Value, reply: host::Reply| {
        let app = app.clone();
        thread::spawn(move || {
            let id = msg["req"].clone();
            let mut res = match msg["what"].as_str() {
                Some("app-update") => update::auto(&app),
                Some("start-session-host") => match start_session_host(&app, &msg) {
                    Ok(()) => json!({ "ok": true }),
                    Err(e) => json!({ "ok": false, "error": e }),
                },
                other => json!({ "ok": false, "error": format!("Unknown request: {}", other.unwrap_or_default()) }),
            };
            res["res"] = id;
            reply(res);
        });
    }
}

// The program is always the app's own: the request only names its data folder, its log and its settings.
fn start_session_host(app: &AppHandle, msg: &Value) -> Result<(), String> {
    let (bun, script) = paths(app)?;
    // The JS host stages a complete copy before asking. A caller can only select
    // the current release in the desktop user's own data directory.
    if msg["isolated"].as_bool() == Some(true) {
        let data = match std::env::var_os("OMP_WEB_DATA_DIR").filter(|d| !d.is_empty()) {
            Some(dir) => PathBuf::from(dir),
            None => app.path().home_dir().map_err(|e| e.to_string())?.join(".omp-web"),
        };
        let root = data.join("session-runtimes").join(format!("v{}", app.package_info().version));
        let runtime = root.join(format!("bun{}", std::env::consts::EXE_SUFFIX));
        return host::spawn_session_host(&runtime, &root.join("companion/session-host-main.mjs"), msg);
    }
    let root = script.parent().and_then(|desktop| desktop.parent()).ok_or("The app's files were not found.")?;
    host::spawn_session_host(&bun, &root.join("companion").join("session-host-main.mjs"), msg)
}

fn main_url(shell: &Shell) -> Url {
    format!("http://127.0.0.1:{}/", shell.port).parse().unwrap()
}

fn boot(app: AppHandle) {
    // An interrupted or failed update is undone, and an update prepared by an earlier run installed, before Bun starts.
    if update::startup(&app) == update::Boot::Exit {
        return;
    }
    // A login entry left pointing at an older install (an update, a reinstall to another folder) points here again.
    match autostart::repair() {
        Ok(true) => eprintln!("login entry: pointed at {}", std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default()),
        Ok(false) => {}
        Err(e) => eprintln!("login entry: {e}"),
    }
    // The tray and the window first, so something answers the click at once. A login launch stays in the tray; after an
    // app update the "Updated to X" window is on screen, and the dashboard shows once it loads, as before.
    let autostart = AUTOSTART.load(Ordering::SeqCst);
    if autostart {
        SHOW_DASHBOARD.store(false, Ordering::SeqCst);
    }
    let quiet = autostart || app.get_webview_window(update::WINDOW).is_some();
    *STARTUP.lock() = Some(json!({ "state": "starting", "stage": "launch", "attempt": 1 }));
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Err(e) = create_tray(&handle) {
            eprintln!("tray: {e}");
        }
        create_main(&handle, quiet);
    });
    #[cfg(windows)]
    {
        for reason in [QuitReason::Update, QuitReason::Uninstall] {
            let handle = app.clone();
            thread::spawn(move || quit_on_installer_request(handle, reason));
        }
    }
    // An app update started by the previous version hands over its token (update::install_ready), so the window and
    // copied phone links reconnect to the new version instead of asking for a token that changed. Normal launches have
    // none. Like a companion restart, the launch skips the `omp update` check: the app update just ran.
    let carried = std::env::var("OMP_WEB_DESKTOP_TOKEN").ok().filter(|token| !token.is_empty());
    let mut attempt = 0;
    let (host, ready) = loop {
        attempt += 1;
        if attempt > 1 {
            set_startup(&app, json!({ "state": "starting", "stage": "launch", "attempt": attempt }));
        }
        let progress = app.clone();
        match start_host(&app, carried.as_deref(), &START_ABORT, move |stage| startup_stage(&progress, stage)) {
            Ok(started) => break started,
            Err(e) if e.aborted || START_ABORT.load(Ordering::SeqCst) => return app.exit(0),
            Err(e) => {
                // A version swapped in moments ago whose companion does not start: the previous one comes back instead.
                if update::companion_failed(&app, &e.to_string()) {
                    return;
                }
                log_startup(&app, &format!("attempt {attempt} failed: {}", e.to_string().replace('\n', " | ")));
                let log = log_crash(&app, &format!("The companion did not start (attempt {attempt}).\n\n{e}"));
                // A login launch tries once more by itself: a hiccup right after sign-in must not greet the user with an error.
                if autostart && attempt == 1 {
                    if !wait_unless_quit(AUTOSTART_RETRY) {
                        return app.exit(0);
                    }
                    continue;
                }
                if !startup_failed(&app, &e, log) {
                    return app.exit(0);
                }
            }
        }
    };
    log_startup(&app, &format!("ready on attempt {attempt}{}: {}", if autostart { " (login launch)" } else { "" }, ready.timings));
    app.manage(Shell {
        host: Mutex::new(Arc::new(host)),
        port: ready.port,
        token: ready.token,
        lan: Mutex::new(ready.lan),
        screen: Mutex::new(ready.screen),
        viewer: Mutex::new(None),
        links: Mutex::new(Vec::new()),
        quitting: AtomicBool::new(false),
        host_closed: AtomicBool::new(false),
        crashes: Mutex::new(Vec::new()),
        hung: AtomicBool::new(false),
        restarting: AtomicBool::new(false),
        update: Mutex::new(None),
        updating: AtomicBool::new(false),
    });
    *STARTUP.lock() = None;
    // Quit chosen just as the companion became ready: it found no shell to stop, so stop it here.
    if START_ABORT.load(Ordering::SeqCst) {
        stop_companion(&app, false);
        return app.exit(0);
    }
    // The tray gets its full menu, and the window moves from the startup page to the dashboard.
    refresh_menu(&app);
    let url = main_url(&app.state::<Shell>());
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || match handle.get_webview("main") {
        Some(webview) => drop(webview.navigate(url)),
        None => create_main(&handle, !SHOW_DASHBOARD.load(Ordering::SeqCst)),
    });
    // Phone links ask Tailscale, which can be slow right after sign-in: they reach the tray when found.
    let handle = app.clone();
    thread::spawn(move || {
        let shell = handle.state::<Shell>();
        *shell.links.lock() = fetch_links(&shell.host());
        refresh_menu(&handle);
    });
    let handle = app.clone();
    thread::spawn(move || watchdog(handle));
    // Development builds run the repo's files; only installed releases update themselves.
    if !cfg!(debug_assertions) {
        thread::spawn(move || update_loop(app));
    }
}

// Restart companion (the dashboard's ⋯ menu, or the restart after an OMP SDK update): the host paused and saved the
// sessions, wrote the working ones to its resume note and exited. The new host runs on the same port and token, resumes
// them and skips the `omp update` check while still syncing a newer OMP SDK; the window reloads. Not a crash: no log,
// no limit. One that fails to come back is handled as a crash by recover().
fn restart(app: &AppHandle) {
    let shell = app.state::<Shell>();
    // Whatever the old Bun left running would hold the port.
    shell.host().wait_exit(Duration::ZERO);
    if shell.quitting.load(Ordering::SeqCst) {
        return;
    }
    match spawn_host(app, Some(&shell.token)) {
        Ok((host, ready)) if ready.port == shell.port => adopt(app, host, ready.lan, ready.screen, None),
        Ok((host, ready)) => {
            host.send_quit();
            host.wait_exit(Duration::from_secs(10));
            recover(app, format!("The restarted companion listened on port {} instead of {}.", ready.port, shell.port));
        }
        // Quit while it was starting.
        Err(e) if e.aborted => {}
        Err(e) => recover(app, e.to_string()),
    }
}

// Restarts a companion that stopped unexpectedly on the same port and token, so the open window and copied phone
// links keep working. Its sessions come back paused, as after a quit.
fn recover(app: &AppHandle, mut reason: String) {
    let shell = app.state::<Shell>();
    let hung = shell.hung.swap(false, Ordering::SeqCst);
    let headline = if hung { "The companion stopped responding and was stopped." } else { "The companion exited without an error message." };
    if reason.trim().is_empty() {
        reason = headline.to_owned();
    } else if hung {
        reason = format!("{headline}\n\n{reason}");
    }
    // What the crashed Bun started is still running and, on Windows, holds its port: the restart would find it taken.
    shell.host().wait_exit(Duration::ZERO);
    loop {
        let log = log_crash(app, &reason);
        let crashes = {
            let mut crashes = shell.crashes.lock();
            crashes.retain(|at| at.elapsed() < RESTART_WINDOW);
            crashes.push(Instant::now());
            crashes.len()
        };
        if crashes > RESTARTS {
            shell.quitting.store(true, Ordering::SeqCst);
            let log = log.map(|p| format!("\n\nDetails: {}", p.display())).unwrap_or_default();
            error_dialog(
                app,
                format!("The companion stopped unexpectedly {crashes} times within 10 minutes, so OMP Control Room is closing. Sessions that were running are paused.{log}\n\n{}", reason.trim()),
            );
            app.exit(1);
            return;
        }
        thread::sleep(Duration::from_secs(RESTART_DELAYS[crashes - 1]));
        if shell.quitting.load(Ordering::SeqCst) {
            return;
        }
        match spawn_host(app, Some(&shell.token)) {
            Ok((host, ready)) if ready.port == shell.port => {
                let log = log.map(|p| format!(" Details: {}", p.display())).unwrap_or_default();
                let notice = format!("The companion stopped unexpectedly and was restarted. Sessions that were running are paused; send them a message to continue.{log}");
                return adopt(app, host, ready.lan, ready.screen, Some(notice));
            }
            Ok((host, ready)) => {
                host.send_quit();
                host.wait_exit(Duration::from_secs(10));
                reason = format!("The restarted companion listened on port {} instead of {}.", ready.port, shell.port);
            }
            Err(e) if e.aborted => return,
            Err(e) => reason = e.to_string(),
        }
    }
}

// `crash_notice`: after a crash, the window is reloaded and a notification says what happened. A requested restart does
// neither: the dashboard that asked reloads itself once the new companion answers and says it worked, other panels keep
// their page (the token is the same) as under start.bat.
fn adopt(app: &AppHandle, host: Host, lan: bool, screen: bool, crash_notice: Option<String>) {
    let shell = app.state::<Shell>();
    let host = Arc::new(host);
    let old = std::mem::replace(&mut *shell.host.lock(), host.clone());
    old.wait_exit(Duration::ZERO);
    // Quit started against the old host while this one was starting: stop this one too.
    if shell.quitting.load(Ordering::SeqCst) {
        host.send_quit();
        host.wait_exit(Duration::from_secs(10));
        return;
    }
    // Network access and screen sharing survive the restart: the host saves the tray's choices and the new one restored
    // them before it was ready (`lan`, `screen`).
    *shell.lan.lock() = lan;
    *shell.screen.lock() = screen;
    *shell.viewer.lock() = None;
    *shell.links.lock() = fetch_links(&host);
    refresh_menu(app);
    let Some(body) = crash_notice else { return };
    let url = main_url(&shell);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(webview) = handle.get_webview("main") {
            let _ = webview.navigate(url);
        }
    });
    let _ = app.notification().builder().title(TITLE).body(body).show();
}

// A companion whose event loop is stuck answers nothing but never exits; killing it hands it to recover().
fn watchdog(app: AppHandle) {
    let mut misses = 0;
    loop {
        thread::sleep(PING_EVERY);
        let shell = app.state::<Shell>();
        if shell.quitting.load(Ordering::SeqCst) {
            return;
        }
        let host = shell.host();
        // A host that exited is recover()'s; only a running one that doesn't answer counts.
        if host.request(json!({ "cmd": "busy" }), PING_TIMEOUT).is_ok() || !host.running() {
            misses = 0;
            continue;
        }
        misses += 1;
        if misses >= PING_MISSES {
            misses = 0;
            shell.hung.store(true, Ordering::SeqCst);
            host.wait_exit(Duration::ZERO);
        }
    }
}

// Appends to companion-crashes.log in the app's log folder; the previous log is kept as .old once it passes 1 MB.
fn log_crash(app: &AppHandle, reason: &str) -> Option<PathBuf> {
    append_log(app, "companion-crashes", &format!("--- {} UTC, app {}\n{}\n", utc_now(), app.package_info().version, reason.trim()))
}

// startup.log beside it: one line per launch with when each startup stage began, and each failed attempt. A slow
// start after a reboot leaves a trace to read: "first output" is Bun's own cold start (antivirus scanning it right after
// Windows starts shows here), "modules" loading the companion, "sessions" reading the saved sessions, and so on through
// createCompanion's steps (desktop/host.mjs). The crash log's stderr tail adds each stage's length and any heartbeat the
// host's event loop held back ("the event loop was held for about N s"): a step that held it, not one that waited.
fn log_startup(app: &AppHandle, line: &str) -> Option<PathBuf> {
    append_log(app, "startup", &format!("{} UTC, app {}: {}", utc_now(), app.package_info().version, line.trim()))
}

fn append_log(app: &AppHandle, name: &str, text: &str) -> Option<PathBuf> {
    let dir = app.path().app_log_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    let file = dir.join(format!("{name}.log"));
    if fs::metadata(&file).is_ok_and(|m| m.len() > 1_000_000) {
        let _ = fs::rename(&file, dir.join(format!("{name}.old.log")));
    }
    let mut out = fs::OpenOptions::new().create(true).append(true).open(&file).ok()?;
    writeln!(out, "{text}").ok()?;
    Some(file)
}

// YYYY-MM-DD HH:MM:SS from the system clock (days-to-civil conversion, proleptic Gregorian).
fn utc_now() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) as i64;
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn check_for_update(app: &AppHandle) -> Result<Option<update::Checked>, update::Failure> {
    update::check(app)
}

// Checks the latest GitHub release shortly after start and then every few hours. Offline or no release: try again later.
// A newer release downloads in the background (resuming what an earlier run left), and the tray offers it once it is ready.
fn update_loop(app: AppHandle) {
    thread::sleep(Duration::from_secs(20));
    loop {
        if app.state::<Shell>().quitting.load(Ordering::SeqCst) {
            return;
        }
        match check_for_update(&app) {
            Ok(Some(update)) => offer_update(&app, update),
            Ok(None) => update::log(&app, "check: up to date"),
            // Offline for a while needs no message; the log keeps it.
            Err(e) => update::log(&app, format!("check failed: {e:?}")),
        }
        thread::sleep(UPDATE_EVERY);
    }
}

// Remembers the release, starts its background download and puts it in the tray; src/update.rs announces it once ready.
fn offer_update(app: &AppHandle, update: update::Checked) {
    update::offer(app, update);
}

// Check for updates in the tray: the update window shows checking, up to date, available (Install now / Later) or the error.
fn check_now(app: &AppHandle) {
    update::check_now(app);
}

fn busy_sessions(shell: &Shell) -> u64 {
    shell.host().request(json!({ "cmd": "busy" }), Duration::from_secs(10)).ok().and_then(|r| r["busy"].as_u64()).unwrap_or(0)
}

// The tray's Install update / Restart to update: the update window asks (version, notes, working sessions, Install
// now / Later) instead of a native dialog. Install now saves the sessions with the update note (the new version resumes
// the ones that were working), swaps the new version in and starts it; see src/update.rs.
fn install_update(app: &AppHandle) {
    update::show_prompt(app);
}

fn same_origin(url: &Url, port: u16) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(port)
}

fn open_external(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

// Own-origin pages stay in the app (they inherit the token through sessionStorage), web links open in the in-app
// browser, anything else is refused. The dashboard's browser bar asks for its actions by navigating to
// /__desktop/browser/<action>; the navigation is cancelled here, so the dashboard stays where it is. A sign-in link
// (/__desktop/open?url=…, the dashboard's Open link on an OMP login) opens in the system browser instead, where the
// user's accounts, passwords and passkeys are.
fn nav_guard(app: AppHandle, port: u16) -> impl Fn(&Url) -> bool + Send + 'static {
    move |url| {
        if same_origin(url, port) {
            if url.path() == "/__desktop/open" {
                let (app, url) = (app.clone(), url.clone());
                thread::spawn(move || open_requested(&app, &url));
                return false;
            }
            let Some(action) = url.path().strip_prefix("/__desktop/browser/") else { return true };
            let (app, action) = (app.clone(), action.to_owned());
            thread::spawn(move || browser_action(&app, &action));
            return false;
        }
        if url.as_str() == "about:blank" {
            return true;
        }
        open_in_app_browser(&app, url);
        false
    }
}

// /__desktop/open?url=<link>: the dashboard asks for a sign-in link in the system browser (open_external keeps it to web
// links); a web link the dashboard merely navigates to still opens in the in-app browser.
fn open_requested(app: &AppHandle, request: &Url) {
    if let Some(target) = request.query_pairs().find(|(key, _)| key == "url").and_then(|(_, value)| Url::parse(&value).ok()) {
        open_external(app, &target);
    }
}

// The in-app browser: one webview laid over the dashboard in the main window, below the dashboard's browser bar
// (BROWSER_BAR logical px; ompBrowser() in local-dist/app.js draws it). It is no popup of the dashboard: no opener, no
// token (that lives in the dashboard's sessionStorage) and, like every webview here, no IPC (the app declares no
// capabilities). A second link replaces its page. Other schemes are refused, as before.
const BROWSER: &str = "browser";
const BROWSER_BAR: f64 = 40.0;
// The page the browser shows (url, title), for the dashboard's bar.
static BROWSER_PAGE: Mutex<(String, String)> = parking_lot::const_mutex((String::new(), String::new()));

// Built on its own thread: on Windows, building a webview inside a webview event handler deadlocks (WebView2 issue).
fn open_in_app_browser(app: &AppHandle, url: &Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    let (app, url) = (app.clone(), url.clone());
    thread::spawn(move || {
        let shown = match app.get_webview(BROWSER) {
            Some(browser) => browser.navigate(url.clone()).map(|()| browser),
            None => add_browser(&app, &url),
        };
        match shown {
            Ok(browser) => {
                show_main(&app);
                let _ = browser.set_focus();
                browser_state(&app);
            }
            // A link click must still go somewhere, and without a modal in the way.
            Err(_) => open_external(&app, &url),
        }
    });
}

fn add_browser(app: &AppHandle, url: &Url) -> tauri::Result<Webview<Wry>> {
    let window = app.get_window("main").ok_or(tauri::Error::WindowNotFound)?;
    let (position, size) = browser_bounds(&window, window.inner_size()?)?;
    *BROWSER_PAGE.lock() = (url.to_string(), String::new());
    let builder = WebviewBuilder::new(BROWSER, WebviewUrl::External(url.clone()))
        .disable_drag_drop_handler()
        .on_navigation(browser_nav_guard())
        .on_new_window(browser_new_window_handler(app.clone()))
        .on_page_load(|browser, payload| {
            let mut page = BROWSER_PAGE.lock();
            if payload.event() == PageLoadEvent::Started {
                page.1.clear();
            }
            page.0 = payload.url().to_string();
            drop(page);
            browser_state(browser.app_handle());
        })
        .on_document_title_changed(|browser, title| {
            BROWSER_PAGE.lock().1 = title;
            browser_state(browser.app_handle());
        });
    window.add_child(builder, position, size)
}

// Everything below the dashboard's browser bar.
fn browser_bounds(window: &Window, inner: PhysicalSize<u32>) -> tauri::Result<(LogicalPosition<f64>, LogicalSize<f64>)> {
    let inner = inner.to_logical::<f64>(window.scale_factor()?);
    Ok((LogicalPosition::new(0.0, BROWSER_BAR), LogicalSize::new(inner.width, (inner.height - BROWSER_BAR).max(0.0))))
}

// Tells the dashboard what its browser bar shows; it has no bar while the browser is closed.
fn browser_state(app: &AppHandle) {
    let state = if app.get_webview(BROWSER).is_some() {
        let (url, title) = BROWSER_PAGE.lock().clone();
        json!({ "open": true, "url": url, "title": title })
    } else {
        json!({ "open": false })
    };
    if let Some(main) = app.get_webview("main") {
        let _ = main.eval(format!("window.ompBrowser&&window.ompBrowser({state})"));
    }
}

fn browser_action(app: &AppHandle, action: &str) {
    let Some(browser) = app.get_webview(BROWSER) else { return browser_state(app) };
    match action {
        "back" => drop(browser.eval("history.back()")),
        "forward" => drop(browser.eval("history.forward()")),
        "reload" => drop(browser.reload()),
        "external" => {
            if let Ok(url) = Url::parse(&BROWSER_PAGE.lock().0) {
                open_external(app, &url);
            }
        }
        "close" => {
            let _ = browser.close();
            *BROWSER_PAGE.lock() = Default::default();
            // The webview may still be registered until it is destroyed, so the bar is closed directly.
            if let Some(main) = app.get_webview("main") {
                let _ = main.eval("window.ompBrowser&&window.ompBrowser({\"open\":false})");
                let _ = main.set_focus();
            }
        }
        _ => {}
    }
}

// The browser follows links itself, so browsing stays in it; schemes other than web ones are refused.
fn browser_nav_guard() -> impl Fn(&Url) -> bool + Send + 'static {
    |url| matches!(url.scheme(), "http" | "https") || url.as_str() == "about:blank"
}

// A page asking for a new window (target="_blank", window.open) loads in the browser instead, never in a dashboard popup.
fn browser_new_window_handler(app: AppHandle) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<Wry> + Send + Sync + 'static {
    move |url, _| {
        open_in_app_browser(&app, &url);
        NewWindowResponse::Deny
    }
}

// Tauri's native drag-drop handler replaces WebView2's drop target on Windows: the page then never sees drop events,
// so HTML5 drag and drop (reordering project headings, images dropped on the composer) does nothing. No window here
// listens for Tauri's DragDrop events, so every window turns it off.
fn new_window_handler(app: AppHandle, port: u16) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<Wry> + Send + Sync + 'static {
    move |url, features| {
        if !same_origin(&url, port) {
            open_in_app_browser(&app, &url);
            return NewWindowResponse::Deny;
        }
        let label = format!("popup-{}", POPUPS.fetch_add(1, Ordering::Relaxed) + 1);
        // The webview hands the popup its opener relationship; the dashboard then loads `url` into it.
        let built = WebviewWindowBuilder::new(&app, label, WebviewUrl::External("about:blank".parse().unwrap()))
            .window_features(features)
            .title(TITLE)
            .disable_drag_drop_handler()
            .on_navigation(nav_guard(app.clone(), port))
            .on_new_window(new_window_handler(app.clone(), port))
            .build();
        match built {
            Ok(window) => NewWindowResponse::Create { window },
            Err(_) => NewWindowResponse::Deny,
        }
    }
}

// The count in the dashboard's "(N) OMP Control Room" title; None (no badge) without one.
fn attention_count(title: &str) -> Option<i64> {
    let (count, _) = title.strip_prefix('(')?.split_once(") ")?;
    count.parse().ok().filter(|n| *n > 0)
}

// The main window opens on the bundled startup page while the companion starts, and moves to the dashboard once it runs
// (boot). Built again by show_main after a page-side window.close(), on the dashboard if the companion runs by then.
// quiet: built hidden (a login launch, or the update window on screen); it shows when the dashboard loads.
fn create_main(app: &AppHandle, quiet: bool) {
    let url = match app.try_state::<Shell>() {
        Some(shell) => WebviewUrl::External(main_url(&shell)),
        None => WebviewUrl::App(STARTING_PAGE.into()),
    };
    // Shown on the first finished load only: no white flash, and later reloads don't pop a window hidden in the tray.
    let shown = Arc::new(AtomicBool::new(false));
    let built = WebviewWindowBuilder::new(app, "main", url)
        .title(TITLE)
        .inner_size(1400.0, 900.0)
        .min_inner_size(360.0, 600.0)
        .disable_drag_drop_handler()
        .visible(false)
        // The dashboard can finish loading its modules after the native load callback.
        // Only the main webview gets these signals. Neither carries the credential.
        .initialization_script("if(window.top===window){
            window.ompRequestDesktopConnection=()=>location.assign('/__desktop/connect');
            window.ompDesktopThemeChanged=()=>location.assign('/__desktop/theme');
        }")
        .on_navigation(main_nav_guard(app.clone()))
        .on_new_window(main_new_window_handler(app.clone()))
        // The dashboard badges document.title with sessions that need attention ("(2) OMP Control Room"); the taskbar
        // shows the title, and on macOS the Dock icon carries the count as its badge.
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
            if cfg!(target_os = "macos") {
                let _ = window.set_badge_count(attention_count(&title));
            }
        })
        .on_page_load(move |window, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            let first = !shown.swap(true, Ordering::SeqCst);
            // The startup page: what is happening so far, then the window (unless it starts quietly).
            if own_page(payload.url()) {
                push_startup(window.app_handle());
                if first && !quiet {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                return;
            }
            // Keep the load callback for dashboards that don't signal readiness.
            if let Some(shell) = window.app_handle().try_state::<Shell>() {
                if same_origin(payload.url(), shell.port) && payload.url().path() == "/" {
                    connect_dashboard(window.app_handle());
                    update::sync_theme(window.app_handle());
                }
            }
            // A reloaded dashboard redraws the bar of a browser that is still open.
            browser_state(window.app_handle());
            if !DASHBOARD_LOADED.swap(true, Ordering::SeqCst) {
                if SHOW_DASHBOARD.load(Ordering::SeqCst) {
                    let _ = window.show();
                    let _ = window.set_focus();
                } else if AUTOSTART.load(Ordering::SeqCst) && !TOLD_ABOUT_TRAY.swap(true, Ordering::SeqCst) {
                    let _ = window.app_handle().notification().builder().title(TITLE).body(format!("{TITLE} is running in {TRAY}.")).show();
                }
                // This version works: confirm a fresh update, close the "Updated to X" screen, clean up.
                update::dashboard_ready(window.app_handle());
            } else if first && !quiet {
                let _ = window.show();
                let _ = window.set_focus();
            }
        })
        .build();
    if let Err(e) = built {
        error_dialog(app, format!("Could not open the window: {e}"));
    }
}

// Check the live document too. A navigation may have occurred since the request.
fn connect_dashboard(app: &AppHandle) {
    let Some(shell) = app.try_state::<Shell>() else { return };
    let Some(main) = app.get_webview("main") else { return };
    let origin = json!(main_url(&shell).origin().ascii_serialization());
    let token = json!(shell.token);
    let _ = main.eval(format!(
        "window.top===window && location.origin==={origin} && location.pathname==='/' && window.ompDesktopConnect?.({token})"
    ));
}

// The startup page's buttons (/__startup/<action>) are acted on here; once the companion runs, the dashboard's guards apply.
fn main_nav_guard(app: AppHandle) -> impl Fn(&Url) -> bool + Send + 'static {
    move |url| {
        if own_page(url) {
            let Some(action) = url.path().strip_prefix("/__startup/") else { return true };
            let (app, action) = (app.clone(), action.to_owned());
            thread::spawn(move || startup_action(&app, &action));
            return false;
        }
        match app.try_state::<Shell>() {
            Some(shell) if same_origin(url, shell.port) && url.path() == "/__desktop/connect" => {
                let app = app.clone();
                thread::spawn(move || connect_dashboard(&app));
                false
            }
            Some(shell) if same_origin(url, shell.port) && url.path() == "/__desktop/theme" => {
                update::sync_theme(&app);
                false
            }
            Some(shell) => nav_guard(app.clone(), shell.port)(url),
            None => false,
        }
    }
}

fn main_new_window_handler(app: AppHandle) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<Wry> + Send + Sync + 'static {
    move |url, features| match app.try_state::<Shell>() {
        Some(shell) => new_window_handler(app.clone(), shell.port)(url, features),
        None => NewWindowResponse::Deny,
    }
}

fn show_main(app: &AppHandle) {
    // get_window: get_webview_window finds no main window while it holds the in-app browser too.
    match app.get_window("main") {
        Some(window) => {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        // A page-side window.close() destroys the window; rebuild it instead of leaving a windowless app.
        None => create_main(app, false),
    }
}

// The tray's update entry; development builds have none (they run the repo's files).
enum UpdateItem {
    Hidden,
    Update(update::TrayItem),
}

fn update_item(shell: &Shell) -> UpdateItem {
    if cfg!(debug_assertions) {
        UpdateItem::Hidden
    } else {
        UpdateItem::Update(update::tray_item(shell))
    }
}

// Start with Windows (macOS: Open at Login). The check mark is read from the login entry itself every time the menu is built.
fn autostart_item(app: &AppHandle, on: bool) -> tauri::Result<CheckMenuItem<Wry>> {
    CheckMenuItem::with_id(app, "autostart", autostart::LABEL, true, on, None::<&str>)
}

// While the companion starts: Open, what it is doing (or Retry after a failed start), Start with Windows and Quit.
fn starting_menu(app: &AppHandle, failed: bool, autostart: bool) -> tauri::Result<Menu<Wry>> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let status = if failed {
        MenuItem::with_id(app, "start_retry", "Could not start — Retry", true, None::<&str>)?
    } else {
        MenuItem::new(app, "Starting…", false, None::<&str>)?
    };
    let autostart_item = autostart_item(app, autostart)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    Menu::with_items(app, &[&open, &status, &autostart_item, &separator, &quit])
}

#[allow(clippy::too_many_arguments)]
fn build_menu(app: &AppHandle, lan: bool, screen: bool, viewer: Option<&str>, links: &[(String, String)], update: &UpdateItem, autostart: bool) -> tauri::Result<Menu<Wry>> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let lan_item = CheckMenuItem::with_id(app, "lan", "Allow phones on my network", true, lan, None::<&str>)?;
    let screen_label = match viewer {
        Some(address) => format!("Allow screen sharing and control ({address} is viewing)"),
        None => "Allow screen sharing and control".to_owned(),
    };
    let screen_item = CheckMenuItem::with_id(app, "screen", screen_label, true, screen, None::<&str>)?;
    let autostart_item = autostart_item(app, autostart)?;
    let link_items: Vec<MenuItem<Wry>> = if links.is_empty() {
        vec![MenuItem::new(app, "No network address found", false, None::<&str>)?]
    } else {
        links
            .iter()
            .enumerate()
            .map(|(i, (label, _))| MenuItem::with_id(app, format!("link:{i}"), label, true, None::<&str>))
            .collect::<tauri::Result<_>>()?
    };
    let link_refs: Vec<&dyn IsMenuItem<Wry>> = link_items.iter().map(|i| i as &dyn IsMenuItem<Wry>).collect();
    let copy = Submenu::with_items(app, "Copy phone link", lan, &link_refs)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let update_item = match update {
        UpdateItem::Hidden => None,
        UpdateItem::Update(update::TrayItem::Check) => Some(MenuItem::with_id(app, "check_update", "Check for updates", true, None::<&str>)?),
        UpdateItem::Update(update::TrayItem::Downloading(percent)) => {
            let label = percent.map_or("Preparing update…".to_owned(), |p| format!("Downloading update {p} %…"));
            Some(MenuItem::with_id(app, "update_window", label, true, None::<&str>)?)
        }
        UpdateItem::Update(update::TrayItem::Install(version)) => Some(MenuItem::with_id(app, "update", format!("Install update {version}…"), true, None::<&str>)?),
        UpdateItem::Update(update::TrayItem::Ready(version)) => Some(MenuItem::with_id(app, "update", format!("Restart to update {version}…"), true, None::<&str>)?),
        UpdateItem::Update(update::TrayItem::Installing) => Some(MenuItem::with_id(app, "update_window", "Installing update…", true, None::<&str>)?),
    };
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&open, &lan_item, &copy];
    // The Screen page captures and drives the desktop through a Windows-only helper; elsewhere the companion refuses to turn it on.
    if cfg!(windows) {
        items.push(&screen_item);
    }
    items.push(&autostart_item);
    items.push(&separator);
    let channel;
    if let Some(item) = &update_item {
        let beta = update::beta(app);
        let stable_item = CheckMenuItem::with_id(app, "channel_stable", "Stable", true, !beta, None::<&str>)?;
        let beta_item = CheckMenuItem::with_id(app, "channel_beta", "Beta", true, beta, None::<&str>)?;
        let enabled = !matches!(update, UpdateItem::Update(update::TrayItem::Downloading(_) | update::TrayItem::Installing));
        channel = Submenu::with_items(app, "Update channel", enabled, &[&stable_item, &beta_item])?;
        items.push(&channel);
        items.push(item);
    }
    items.push(&quit);
    Menu::with_items(app, &items)
}

// What the tray shows: the companion's state once it runs, its startup before.
enum MenuState {
    Starting { failed: bool },
    Running { lan: bool, screen: bool, viewer: Option<String>, links: Vec<(String, String)>, update: UpdateItem },
}

fn menu_state(app: &AppHandle) -> MenuState {
    match app.try_state::<Shell>() {
        Some(shell) => MenuState::Running {
            lan: *shell.lan.lock(),
            screen: *shell.screen.lock(),
            viewer: shell.viewer.lock().clone(),
            links: shell.links.lock().clone(),
            update: update_item(&shell),
        },
        None => MenuState::Starting { failed: STARTUP.lock().as_ref().is_some_and(|s| s["state"] == "error") },
    }
}

fn tray_menu(app: &AppHandle, state: &MenuState, autostart: bool) -> tauri::Result<Menu<Wry>> {
    match state {
        MenuState::Starting { failed } => starting_menu(app, *failed, autostart),
        MenuState::Running { lan, screen, viewer, links, update } => build_menu(app, *lan, *screen, viewer.as_deref(), links, update, autostart),
    }
}

fn tray_tooltip(state: &MenuState) -> String {
    match state {
        MenuState::Starting { failed: false } => format!("{TITLE} — starting…"),
        MenuState::Starting { failed: true } => format!("{TITLE} — could not start"),
        MenuState::Running { viewer: Some(address), .. } => format!("{TITLE} — {address} is viewing this PC"),
        MenuState::Running { .. } => TITLE.to_owned(),
    }
}

fn refresh_menu(app: &AppHandle) {
    let state = menu_state(app);
    // Read here, off the event loop where it can be: a registry value (Windows) or a file (macOS).
    let autostart = autostart::is_enabled();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let (Some(tray), Ok(menu)) = (handle.tray_by_id("main"), tray_menu(&handle, &state, autostart)) {
            let _ = tray.set_menu(Some(menu));
            let _ = tray.set_tooltip(Some(tray_tooltip(&state)));
        }
    });
}

// The tray's Start with Windows / Open at Login: the login entry is written or removed at once, and that entry is the
// saved choice. The menu is rebuilt from what is really there, so a write that failed never shows as done.
fn toggle_autostart(app: &AppHandle) {
    let on = !autostart::is_enabled();
    match autostart::set(on) {
        Ok(()) if on => {
            // Said once, the first time it is turned on.
            let marker = app.path().app_config_dir().ok().map(|d| d.join("start-at-login-confirmed"));
            if marker.as_ref().is_some_and(|m| !m.exists()) {
                if let Some(m) = &marker {
                    let _ = m.parent().map(fs::create_dir_all);
                    let _ = fs::write(m, b"");
                }
                #[cfg(target_os = "macos")]
                let body = format!("{TITLE} will open when you log in, in the menu bar.");
                #[cfg(not(target_os = "macos"))]
                let body = format!("{TITLE} will start when you sign in to Windows.");
                let _ = app.notification().builder().title(TITLE).body(body).show();
            }
        }
        Ok(()) => {}
        Err(e) => {
            app.dialog()
                .message(format!("Could not change {}\n\n{e}", autostart::LABEL))
                .title(TITLE)
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    }
    refresh_menu(app);
}

fn toggle_lan(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let on = !*shell.lan.lock();
    match shell.host().request(json!({ "cmd": "lan", "on": on }), Duration::from_secs(15)) {
        Ok(reply) => *shell.lan.lock() = reply["lan"].as_bool().unwrap_or(false),
        Err(e) => {
            *shell.lan.lock() = false;
            app.dialog()
                .message(format!("Could not change network access\n\n{e}"))
                .title(TITLE)
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    }
    *shell.links.lock() = fetch_links(&shell.host());
    refresh_menu(app);
}

// Remembered across launches like network access (the host saves it). Turning it off ends a running view at once.
fn toggle_screen(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let on = !*shell.screen.lock();
    // Off goes into effect here, before the request: the host reports the dropped viewer ahead of its reply.
    if !on {
        *shell.screen.lock() = false;
    }
    match shell.host().request(json!({ "cmd": "screen", "on": on }), Duration::from_secs(15)) {
        Ok(reply) => *shell.screen.lock() = reply["screen"].as_bool().unwrap_or(false),
        Err(e) => {
            *shell.screen.lock() = false;
            app.dialog()
                .message(format!("Could not change screen sharing\n\n{e}"))
                .title(TITLE)
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    }
    refresh_menu(app);
}

fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref().to_owned();
    if id == "open" {
        return show_main(app);
    }
    // Off the event loop: requests and dialogs below block.
    let app = app.clone();
    thread::spawn(move || match id.as_str() {
        "autostart" => toggle_autostart(&app),
        "quit" => quit(&app, QuitReason::User),
        "start_retry" => startup_action(&app, "retry"),
        // Only in the running menu: the companion's own settings.
        _ if app.try_state::<Shell>().is_none() => {}
        "lan" => toggle_lan(&app),
        "screen" => toggle_screen(&app),
        "update" => install_update(&app),
        "check_update" => check_now(&app),
        "channel_stable" => update::select_channel(&app, false),
        "channel_beta" => update::select_channel(&app, true),
        "update_window" => update::focus(&app),
        _ => {
            let Some(i) = id.strip_prefix("link:").and_then(|i| i.parse::<usize>().ok()) else { return };
            let url = app.state::<Shell>().links.lock().get(i).map(|(_, url)| url.clone());
            if let Some(url) = url {
                let _ = app.clipboard().write_text(url);
            }
        }
    });
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let state = menu_state(app);
    let menu = tray_menu(app, &state, autostart::is_enabled())?;
    let tray = TrayIconBuilder::with_id("main").tooltip(tray_tooltip(&state)).menu(&menu).on_menu_event(on_menu_event);
    // macOS: a monochrome template image that the menu bar tints for its light or dark look, and the menu on click like
    // every other menu bar item (Open is its first entry; the Dock icon opens the window too).
    #[cfg(target_os = "macos")]
    let tray = tray.icon(menu_bar_icon()).icon_as_template(true).show_menu_on_left_click(true);
    // Windows: the app icon; double-click opens the window, right-click the menu.
    #[cfg(not(target_os = "macos"))]
    let tray = tray
        .icon(app.default_window_icon().unwrap().clone())
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } = event {
                show_main(tray.app_handle());
            }
        });
    tray.build(app)?;
    Ok(())
}

// 36×36 px black-on-transparent mark (18 pt on Retina menu bars); decoded at compile time on every platform, so a broken
// file fails every build rather than only the macOS one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn menu_bar_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-template.png")
}

// macOS gives every app a menu bar menu. Edit is what makes Cmd+C, Cmd+V, Cmd+X, Cmd+A and Cmd+Z work in the page.
// AppKit's own Quit item (terminate:) would end the app on the spot, without the question Quit asks while sessions are
// working, so Cmd+Q is a plain item handled by on_app_menu_event. Built on every platform, used on macOS only.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    use tauri::menu::{AboutMetadata, WINDOW_SUBMENU_ID};
    let about = AboutMetadata { name: Some(TITLE.into()), version: Some(app.package_info().version.to_string()), ..Default::default() };
    let app_items = Submenu::with_items(
        app,
        TITLE,
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "app_quit", format!("Quit {TITLE}"), true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(app, "View", true, &[&PredefinedMenuItem::fullscreen(app, None)?])?;
    // This id makes AppKit list the open windows in it.
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_items, &edit, &view, &window])
}

// Every menu event reaches this handler, the tray menu's included; it acts on the app menu's Quit only.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn on_app_menu_event(app: &AppHandle, event: MenuEvent) {
    if event.id().as_ref() != "app_quit" {
        return;
    }
    // Still starting: no session to save yet; boot stops the starting Bun and ends the app.
    if app.try_state::<Shell>().is_none() {
        return quit_starting(app);
    }
    // Off the event loop: quit() asks and waits for the companion.
    let app = app.clone();
    thread::spawn(move || quit(&app, QuitReason::User));
}

// An uninstaller must end the session processes too. Only an update leaves them running.
#[derive(Clone, Copy, PartialEq)]
enum QuitReason {
    User,
    Update,
    #[cfg(windows)]
    Uninstall,
}

fn quit(app: &AppHandle, reason: QuitReason) {
    let Some(shell) = app.try_state::<Shell>() else { return quit_starting(app) };
    // An update being installed quits by itself.
    if update::applying() || shell.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    if reason == QuitReason::User {
        let busy = busy_sessions(&shell);
        if busy > 0 {
            let message = if busy == 1 {
                "1 session is still working. Quit and stop it?".to_owned()
            } else {
                format!("{busy} sessions are still working. Quit and stop them?")
            };
            // No parent window: it may be hidden in the tray, and a dialog owned by a hidden window can stay invisible.
            let confirmed = app
                .dialog()
                .message(message)
                .title(TITLE)
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Quit".into(), "Cancel".into()))
                .blocking_show();
            if !confirmed {
                shell.quitting.store(false, Ordering::SeqCst);
                return;
            }
        }
    }
    stop_companion(app, reason == QuitReason::Update);
    // An update ready to install goes in on the way out (not when an installer asked: it installs its own version).
    if reason == QuitReason::User {
        update::apply_on_quit(app);
    }
    app.exit(0);
}

// The tray goes first so nothing starts new work. Updates detach running turns
// or leave a resume note for sessions that had to pause. Quit stops all hosts.
// wait_exit then ends whatever Bun leaves running (or Bun itself, should close() hang), so nothing holds the port or OMP's
// files once the app exits.
fn stop_companion(app: &AppHandle, resume: bool) {
    let shell = app.state::<Shell>();
    let _ = app.remove_tray_by_id("main");
    let host = shell.host();
    let _ = host.request(json!({ "cmd": "quit", "resume": resume }), Duration::from_secs(120));
    host.wait_exit(Duration::from_secs(10));
    shell.host_closed.store(true, Ordering::SeqCst);
}

// A newer installer started by hand sets this event before it replaces the app's files (installer-hooks.nsh,
// OMP_STOP_APP). An uninstall sets a separate event so it cannot leave a session running.
// The installer waits for this process to end and closes it by force only after that times out. Windows only: the macOS
// updater replaces the app bundle from inside the app.
#[cfg(windows)]
fn quit_on_installer_request(app: AppHandle, reason: QuitReason) {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject, INFINITE};
    let action = if reason == QuitReason::Update { "update" } else { "uninstall" };
    let name: Vec<u16> = format!("Local\\{}.quit-for-{action}", app.config().identifier).encode_utf16().chain(Some(0)).collect();
    // Manual reset, initially unset; the name is per user session, like the per-user install.
    let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, name.as_ptr()) };
    if event.is_null() {
        eprintln!("installer quit event: {}", std::io::Error::last_os_error());
        return;
    }
    let signaled = unsafe { WaitForSingleObject(event, INFINITE) } == WAIT_OBJECT_0;
    unsafe { CloseHandle(event) };
    if signaled {
        quit(&app, reason);
    }
}

fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::Resized(inner) = event {
        if let (true, Some(browser)) = (window.label() == "main", window.get_webview(BROWSER)) {
            if let Ok((position, size)) = browser_bounds(window, *inner) {
                let _ = browser.set_position(position);
                let _ = browser.set_size(size);
            }
        }
        return;
    }
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    // The update window closes (a download keeps going), except while the update is being installed.
    if window.label() == update::WINDOW {
        if update::applying() {
            api.prevent_close();
        }
        return;
    }
    if window.label() != "main" {
        return;
    }
    match window.try_state::<Shell>() {
        Some(shell) if shell.quitting.load(Ordering::SeqCst) => return,
        Some(_) => {}
        // Still starting: the startup window hides too, and the dashboard doesn't pop it back up once ready.
        None => SHOW_DASHBOARD.store(false, Ordering::SeqCst),
    }
    // Closing hides to the tray (macOS: the menu bar and Dock) so running agents keep working; Quit lives in its menu.
    api.prevent_close();
    let _ = window.hide();
    tell_about_tray(window.app_handle());
}

fn main() {
    // The update warm-up: started once from the staged folder so antivirus scans the new exe before the restart.
    if std::env::args().any(|a| a == "--omp-warmup") {
        return;
    }
    // Started by the login entry (Start with Windows / Open at Login): stay in the tray.
    if std::env::args().any(|a| a == autostart::ARG) {
        AUTOSTART.store(true, Ordering::SeqCst);
    }
    // Started by the version that just swapped this one in: wait until it is gone, or the single-instance check below
    // would hand this launch to it.
    #[cfg(windows)]
    if let Some(pid) = std::env::args().find_map(|a| a.strip_prefix("--omp-wait-pid=").and_then(|p| p.parse().ok())) {
        update::wait_for_pid(pid);
    }
    let builder = tauri::Builder::default()
        // First: a second instance focuses the first and never reaches setup or the Bun spawn. During an update it shows
        // the update window instead.
        // A second login launch (the entry run again while the app runs) stays quiet.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|a| a == autostart::ARG) {
                return;
            }
            if update::busy() {
                update::focus(app)
            } else {
                show_main(app)
            }
        }))
        // VISIBLE excluded: quitting while hidden in the tray must not start the next launch invisible.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                .with_denylist(&[update::WINDOW])
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // Without this the plugin injects a click handler into every page that cancels <a target="_blank"> clicks and
        // asks for opener's open_url over IPC, which no window here may call: the link did nothing and never reached
        // new_window_handler. Off, the click raises a new-window request and the link opens in the in-app browser.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();
            // Off the main thread: boot waits for Bun and may show blocking dialogs.
            thread::spawn(move || boot(handle));
            Ok(())
        })
        .on_window_event(on_window_event);
    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu).on_menu_event(on_app_menu_event);
    let app = builder.build(tauri::generate_context!()).expect("failed to build the app");
    app.run(|app, event| match event {
        // Hidden or extra windows closing must never end the app; only app.exit() does.
        RunEvent::ExitRequested { api, code: None, .. } => api.prevent_exit(),
        // Clicking the Dock icon, or opening the app again from Finder, brings back the window hidden in the menu bar.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        // Also reached on Windows logoff/shutdown, and on macOS on logout, shutdown or Quit from the Dock icon's menu
        // (AppKit ends the app without asking): save sessions and stop OMP without asking.
        RunEvent::Exit => {
            if let Some(shell) = app.try_state::<Shell>() {
                if !shell.host_closed.load(Ordering::SeqCst) {
                    shell.quitting.store(true, Ordering::SeqCst);
                    let host = shell.host();
                    host.send_quit();
                    host.wait_exit(Duration::from_secs(5));
                }
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::attention_count;

    #[test]
    fn dock_badge_follows_the_dashboard_title() {
        assert_eq!(attention_count("(2) OMP Control Room"), Some(2));
        assert_eq!(attention_count("(12) OMP Control Room"), Some(12));
        assert_eq!(attention_count("OMP Control Room"), None);
        assert_eq!(attention_count("(0) OMP Control Room"), None);
        assert_eq!(attention_count("(x) OMP Control Room"), None);
        assert_eq!(attention_count("(3)OMP Control Room"), None);
    }
}

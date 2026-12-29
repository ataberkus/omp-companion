// OMP Control Room desktop shell: runs the companion through the bundled Bun and shows the dashboard.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod autostart;
mod browser;
mod companion;
mod host;
mod links;
mod menu;
mod quit;
mod startup;
mod update;
mod windows;
#[cfg(windows)]
mod fast;

use browser::*;
use companion::*;
use links::*;
use menu::*;
use quit::*;
use startup::*;
use windows::*;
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

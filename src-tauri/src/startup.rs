//! The startup page: its stages, its buttons and what it says when starting failed.

use super::*;

/// Shows the state in the startup window (if it is on its startup page) and the tray.
pub(crate) fn set_startup(app: &AppHandle, state: Value) {
    *STARTUP.lock() = Some(state);
    push_startup(app);
    refresh_menu(app);
}

/// A new stage reported by the starting companion.
pub(crate) fn startup_stage(app: &AppHandle, stage: &str) {
    let mut current = STARTUP.lock();
    let Some(state) = current.as_mut().filter(|s| s["state"] == "starting") else { return };
    state["stage"] = json!(stage);
    drop(current);
    push_startup(app);
}

pub(crate) fn push_startup(app: &AppHandle) {
    let Some(state) = STARTUP.lock().clone() else { return };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(main) = handle.get_webview("main") {
            let _ = main.eval(format!("window.ompStartup&&window.ompStartup({state})"));
        }
    });
}

/// The app's own pages (the startup page): tauri://localhost on macOS, http://tauri.localhost on Windows.
pub(crate) fn own_page(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

// The startup window's buttons navigate to /__startup/<action>; the navigation is cancelled and acted on here.
pub(crate) fn startup_action(app: &AppHandle, action: &str) {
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
pub(crate) fn quit_starting(_app: &AppHandle) {
    START_ABORT.store(true, Ordering::SeqCst);
    if let Some(tx) = START_CHOICE.lock().take() {
        let _ = tx.send(false);
    }
}

/// Sleeps up to `total`; false when Quit came meanwhile.
pub(crate) fn wait_unless_quit(total: Duration) -> bool {
    let until = Instant::now() + total;
    while Instant::now() < until {
        if START_ABORT.load(Ordering::SeqCst) {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
    !START_ABORT.load(Ordering::SeqCst)
}

pub(crate) fn tell_about_tray(app: &AppHandle) {
    if !TOLD_ABOUT_TRAY.swap(true, Ordering::SeqCst) {
        let _ = app.notification().builder().title(TITLE).body(format!("Still running in {TRAY}.")).show();
    }
}

/// A failed start: the startup window shows what happened with Retry, Open log folder, Copy details and Quit, and the
/// tray offers Retry. Blocks until one is chosen: true to try again.
pub(crate) fn startup_failed(app: &AppHandle, error: &host::StartError, log: Option<PathBuf>) -> bool {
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

pub(crate) fn error_dialog(app: &AppHandle, message: impl Into<String>) {
    app.dialog().message(message).title(TITLE).kind(MessageDialogKind::Error).blocking_show();
}

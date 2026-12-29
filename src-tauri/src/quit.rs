//! Closing windows, stopping the companion and quitting.

use super::*;

// An uninstaller must end the session processes too. Only an update leaves them running.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum QuitReason {
    User,
    Update,
    #[cfg(windows)]
    Uninstall,
}

pub(crate) fn quit(app: &AppHandle, reason: QuitReason) {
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
pub(crate) fn stop_companion(app: &AppHandle, resume: bool) {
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
pub(crate) fn quit_on_installer_request(app: AppHandle, reason: QuitReason) {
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

pub(crate) fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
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

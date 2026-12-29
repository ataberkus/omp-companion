//! Installing a prepared update and starting the new version.

use super::*;

/// Install now / Restart to update / Retry: prepare first when needed, then install.
pub(super) fn begin_install(app: &AppHandle) {
    let ready = {
        let mut flow = FLOW.lock();
        if flow.applying {
            return;
        }
        flow.install = true;
        flow.ready.is_some()
    };
    store(app, |s| s.later = None);
    show(app, true);
    if ready {
        return apply_flow(app);
    }
    patch_ui(app, json!({ "state": "applying", "install": true }));
    start_job(app);
    // A job already running picks the install flag up when it finishes.
}

/// Saving sessions, installing, restarting. On failure the companion comes back and the app keeps running this version.
pub(super) fn apply_flow(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let Some(ready) = FLOW.lock().ready.clone() else { return };
    if shell.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    {
        let mut flow = FLOW.lock();
        flow.applying = true;
        flow.install = true;
    }
    shell.updating.store(true, Ordering::SeqCst);
    refresh_menu(app);
    let fast_update = !matches!(ready.how, How::Package(_));
    let base = json!({ "state": "applying", "install": true, "version": ready.version, "current": current(app), "notes": ready.notes, "size": ready.size, "phases": phases(fast_update) });
    let phase = |name: &str, progress: Option<f64>, detail: &str| {
        let mut state = base.clone();
        state["phase"] = json!(name);
        state["progress"] = json!(progress);
        state["detail"] = json!(detail);
        state
    };
    set_ui(app, phase("save", Some(0.0), "Saving sessions and handing off running turns"));
    show(app, true);
    let started = Instant::now();
    stop_companion(app, true);
    let saved = started.elapsed();
    log(app, format!("installing {}: sessions saved and companion stopped in {:.1} s", ready.version, saved.as_secs_f64()));
    set_ui(app, phase("install", Some(0.0), ""));
    let result = install_ready(app, &ready, true);
    // Only a failure gets here on Windows (success exits); on macOS the restart follows.
    match result {
        Ok(()) => {}
        Err(e) => {
            log(app, format!("install of {} failed after saving sessions for {:.1} s: {e:?}", ready.version, saved.as_secs_f64()));
            {
                let mut flow = FLOW.lock();
                flow.applying = false;
                flow.install = false;
                flow.retry = Retry::Apply;
                if matches!(e, Failure::Signature(_)) {
                    flow.ready = None;
                }
            }
            store(app, |s| s.installing = None);
            set_ui(app, error_state(app, &e, true));
            reopen(app);
        }
    }
}

/// Brings the companion, tray and dashboard back after an install that did not happen. Its sessions resume from the
/// update note the quit left.
pub(super) fn reopen(app: &AppHandle) {
    let shell = app.state::<Shell>();
    shell.quitting.store(false, Ordering::SeqCst);
    shell.updating.store(false, Ordering::SeqCst);
    match spawn_host(app, Some(&shell.token)) {
        Ok((host, ready)) if ready.port == shell.port => {
            shell.host_closed.store(false, Ordering::SeqCst);
            adopt(app, host, ready.lan, ready.screen, None);
            let handle = app.clone();
            let url = main_url(&shell);
            let _ = app.run_on_main_thread(move || {
                if let Err(e) = create_tray(&handle) {
                    eprintln!("tray: {e}");
                }
                if let Some(webview) = handle.get_webview("main") {
                    let _ = webview.navigate(url);
                }
            });
        }
        Ok((host, ready)) => {
            host.send_quit();
            host.wait_exit(Duration::from_secs(10));
            error_dialog(app, format!("The update did not install, and the companion could not start again (it listened on port {} instead of {}). Start OMP Control Room again.", ready.port, shell.port));
            app.exit(1);
        }
        Err(e) => {
            error_dialog(app, format!("The update did not install, and the companion could not start again. Start OMP Control Room again.\n\n{e}"));
            app.exit(1);
        }
    }
}

/// Swaps the prepared version in (or runs its package). relaunch: start it and exit (Install now); otherwise the app is
/// quitting and the next launch starts it.
pub(super) fn install_ready(app: &AppHandle, ready: &Ready, relaunch: bool) -> Result<(), Failure> {
    let from = current(app);
    store(app, |s| s.installing = Some(Installing { from: from.clone(), to: ready.version.clone(), at: now() }));
    let started = Instant::now();
    match &ready.how {
        #[cfg(windows)]
        How::Fast(staged) => {
            let install = install_dir().ok_or_else(|| Failure::Other("the install folder is unknown".into()))?;
            let exe = exe_name();
            let mut last = Instant::now();
            let swap = fast::apply(&install, &exe, &from, staged, &mut |done, total| {
                if last.elapsed() > Duration::from_millis(100) || done == total {
                    last = Instant::now();
                    patch_ui(app, json!({ "progress": done as f64 / total.max(1) as f64 }));
                }
            })
            .map_err(Failure::io)?;
            set_uninstall_version(app, &ready.version);
            log(app, format!("installed {} by swap in {:.2} s ({} entries, runtime {})", ready.version, started.elapsed().as_secs_f64(), swap.entries.len(), if staged.runtime.is_some() { "changed" } else { "kept" }));
            if !relaunch {
                return Ok(());
            }
            patch_ui(app, json!({ "phase": "restart", "progress": Value::Null, "detail": "" }));
            let pid = std::process::id();
            // The token goes along: the dashboard window and copied phone links reconnect to the new version instead of
            // asking for a token that changed (boot reads it back). None at startup, where no window or phone was open.
            let token = app.try_state::<Shell>().map(|shell| shell.token.clone());
            let mut command = std::process::Command::new(install.join(&exe));
            command.args(["--omp-updated".to_owned(), format!("--omp-wait-pid={pid}")]).current_dir(&install);
            if let Some(token) = token {
                command.env("OMP_WEB_DESKTOP_TOKEN", token);
            }
            let spawned = command.spawn();
            if let Err(e) = spawned {
                // Never leave a version installed that cannot be started from here: put the old one back.
                let _ = fast::rollback(&install, &swap, &e.to_string());
                set_uninstall_version(app, &from);
                return Err(Failure::Other(format!("the new version could not be started: {e}")));
            }
            app.exit(0);
            Ok(())
        }
        How::Package(file) => {
            let update = app.state::<Shell>().update.lock().clone().filter(|u| u.version == ready.version).ok_or_else(|| Failure::Other("the update is no longer offered; check again".into()))?;
            let bytes = fs::read(file).map_err(Failure::io)?;
            #[cfg(windows)]
            {
                // The installer runs silently (installMode "quiet"), then starts the app when relaunch is set; on
                // success install() exits this process. The app it starts inherits the token below.
                let update = update.restart_after_install(relaunch);
                log(app, format!("installing {} with the installer", ready.version));
                let token = if relaunch { app.try_state::<Shell>().map(|shell| shell.token.clone()) } else { None };
                if let Some(token) = &token {
                    std::env::set_var("OMP_WEB_DESKTOP_TOKEN", token);
                }
                let installed = update.install(bytes).map_err(|e| install_error(e.to_string()));
                if installed.is_err() && token.is_some() {
                    std::env::remove_var("OMP_WEB_DESKTOP_TOKEN");
                }
                installed?;
                Ok(())
            }
            #[cfg(not(windows))]
            {
                update.install(bytes).map_err(|e| install_error(e.to_string()))?;
                log(app, format!("installed {} in {:.2} s", ready.version, started.elapsed().as_secs_f64()));
                let _ = fs::remove_file(file);
                if relaunch {
                    patch_ui(app, json!({ "phase": "restart", "progress": Value::Null, "detail": "" }));
                    // app.restart() runs the new binary with this process's environment: the token comes along.
                    if let Some(shell) = app.try_state::<Shell>() {
                        std::env::set_var("OMP_WEB_DESKTOP_TOKEN", shell.token.clone());
                    }
                    app.restart();
                }
                Ok(())
            }
        }
    }
}

pub(super) fn install_error(text: String) -> Failure {
    let lower = text.to_lowercase();
    if lower.contains("signature") {
        Failure::Signature(text)
    } else {
        Failure::Other(text)
    }
}

/// Quit with an update ready: install it on the way out (no window; the next launch says "Updated to X").
pub fn apply_on_quit(app: &AppHandle) {
    CANCEL.store(true, Ordering::SeqCst);
    let Some(ready) = FLOW.lock().ready.clone() else { return };
    log(app, format!("installing {} on quit", ready.version));
    if let Err(e) = install_ready(app, &ready, false) {
        log(app, format!("install on quit failed: {e:?}"));
        store(app, |s| s.installing = None);
    }
}

/// The companion reported a session stopped during an update quit.
pub fn saving(app: &AppHandle, done: u64, total: u64) {
    if !FLOW.lock().applying {
        return;
    }
    let detail = if total > 1 { format!("{} of {} sessions saved", done.min(total - 1), total - 1) } else { "Saving sessions".into() };
    patch_ui(app, json!({ "progress": done as f64 / total.max(1) as f64, "detail": detail }));
}

#[cfg(windows)]
pub(super) fn set_uninstall_version(app: &AppHandle, version: &str) {
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_SZ};
    let product = app.config().product_name.clone().unwrap_or_else(|| TITLE.into());
    let key: Vec<u16> = format!("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{product}").encode_utf16().chain(Some(0)).collect();
    let name: Vec<u16> = "DisplayVersion".encode_utf16().chain(Some(0)).collect();
    let value: Vec<u16> = version.encode_utf16().chain(Some(0)).collect();
    let mut hkey: HKEY = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(HKEY_CURRENT_USER, key.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) == 0 {
            RegSetValueExW(hkey, name.as_ptr(), 0, REG_SZ, value.as_ptr().cast(), (value.len() * 2) as u32);
            RegCloseKey(hkey);
        }
    }
}

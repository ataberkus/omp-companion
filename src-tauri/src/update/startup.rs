//! The first launch after an update: confirming it, or rolling it back.

use super::*;

#[derive(PartialEq)]
pub enum Boot {
    Continue,
    Exit,
}

/// Before the companion starts: finish or undo an interrupted swap, roll back a version that keeps failing to start,
/// install an update prepared by an earlier run, and show "Updated to X" after an update.
pub fn startup(app: &AppHandle) -> Boot {
    if cfg!(debug_assertions) {
        return Boot::Continue;
    }
    *THEME.lock() = load(app).theme;
    let version = current(app);
    #[cfg(windows)]
    if let Some(install) = install_dir() {
        match fast::recover(&install) {
            Ok(Some(swap)) => log(app, format!("an update to {} was interrupted; {} was put back", swap.to, swap.from)),
            Ok(None) => {}
            Err(e) => log(app, format!("could not undo an interrupted update: {e}")),
        }
        match fast::note_start(&install, &version) {
            fast::Start::RollBack(swap) => {
                log(app, format!("{version} did not start {} times; putting {} back", fast::MAX_ATTEMPTS, swap.from));
                return roll_back(app, &install, &swap, "it did not start");
            }
            fast::Start::Unconfirmed(swap) => {
                log(app, format!("start {} of {version} (from {})", swap.attempts, swap.from));
                FLOW.lock().unconfirmed = true;
            }
            fast::Start::Normal => {}
        }
        if let Some(staged) = fast::staged(&install) {
            let failed = fast::failed(&install).is_some_and(|f| f.version == staged.version);
            let updated = std::env::args().any(|a| a == "--omp-updated");
            if fast::newer(&staged.version, &version) && !failed && !updated {
                let ready = Ready { version: staged.version.clone(), notes: String::new(), size: String::new(), how: How::Fast(staged) };
                set_ui(app, json!({ "state": "applying", "install": true, "version": ready.version, "current": version, "phases": ["install", "restart"], "phase": "install", "progress": 0.0 }));
                show(app, true);
                {
                    let mut flow = FLOW.lock();
                    flow.applying = true;
                }
                log(app, format!("installing {} prepared by an earlier run", ready.version));
                match install_ready(app, &ready, true) {
                    Ok(()) => return Boot::Exit,
                    Err(e) => {
                        log(app, format!("could not install {} at start: {e:?}", ready.version));
                        store(app, |s| s.installing = None);
                        let mut flow = FLOW.lock();
                        flow.applying = false;
                        flow.ready = Some(ready);
                        drop(flow);
                        close_window(app);
                    }
                }
            }
        }
    }
    let saved = load(app);
    if let Some(done) = saved.installing.clone() {
        store(app, |s| s.installing = None);
        if done.to == version && now().saturating_sub(done.at) < UPDATED_WINDOW {
            log(app, format!("updated from {} to {version}", done.from));
            FLOW.lock().updated_at = Some(done.at);
            set_ui(app, json!({ "state": "updated", "version": version, "from": done.from }));
            show(app, true);
        } else if done.to != version && now().saturating_sub(done.at) < UPDATED_WINDOW {
            log(app, format!("the update to {} did not finish; still {version}", done.to));
        }
    }
    Boot::Continue
}

#[cfg(windows)]
pub(super) fn roll_back(app: &AppHandle, install: &Path, swap: &fast::Swap, why: &str) -> Boot {
    match fast::rollback(install, swap, why) {
        Ok(()) => {
            set_uninstall_version(app, &swap.from);
            store(app, |s| s.installing = None);
            let pid = std::process::id();
            let started = std::process::Command::new(install.join(exe_name())).arg(format!("--omp-wait-pid={pid}")).current_dir(install).spawn();
            if let Err(e) = started {
                error_dialog(app, format!("OMP Control Room {} could not start, so {} was put back, but it did not start either: {e}\n\nStart OMP Control Room again.", swap.to, swap.from));
            }
        }
        Err(e) => {
            log(app, format!("rollback failed: {e}"));
            error_dialog(app, format!("OMP Control Room {} could not start, and the previous version could not be put back: {e}\n\nInstall OMP Control Room again from its website; your sessions and settings are kept.", swap.to));
        }
    }
    app.exit(0);
    Boot::Exit
}

/// The companion of a version swapped in moments ago did not start: put the previous version back and start that.
/// Returns true when it took over (the app exits).
pub fn companion_failed(app: &AppHandle, error: &str) -> bool {
    #[cfg(windows)]
    {
        if !FLOW.lock().unconfirmed {
            return false;
        }
        let Some(install) = install_dir() else { return false };
        let Some(swap) = fast::unconfirmed(&install) else { return false };
        log(app, format!("the companion of {} did not start: {error}", swap.to));
        roll_back(app, &install, &swap, error) == Boot::Exit
    }
    #[cfg(not(windows))]
    {
        let _ = (app, error);
        false
    }
}

/// The dashboard loaded: this version works. Confirm a fresh swap, report a rolled-back one, clean up in the background.
pub fn dashboard_ready(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let updated_at = FLOW.lock().updated_at.take();
        if let Some(at) = updated_at {
            log(&app, format!("dashboard of the new version {:.1} s after the install began", now().saturating_sub(at) as f64 / 1000.0));
        }
        if FLOW.lock().ui["state"] == "updated" {
            thread::sleep(Duration::from_millis(1500));
            close_window(&app);
        }
        #[cfg(windows)]
        if let Some(install) = install_dir() {
            let confirmed = std::mem::take(&mut FLOW.lock().unconfirmed);
            if confirmed {
                fast::confirm(&install);
                log(&app, "confirmed");
            }
            if let Some(failed) = fast::failed(&install).filter(|f| !f.reported) {
                fast::mark_reported(&install);
                let body = format!("OMP Control Room {} could not start ({}), so this version was put back. It will be offered again through the installer.", failed.version, failed.error);
                let _ = app.notification().builder().title(TITLE).body(body).show();
            }
            if cfg!(not(debug_assertions)) {
                let started = Instant::now();
                fast::cleanup(&install, &current(&app), confirmed.then_some(&[][..]));
                log(&app, format!("cleanup in {:.1} s", started.elapsed().as_secs_f64()));
            }
        }
        #[cfg(not(windows))]
        if let Ok(dir) = download_dir(&app) {
            if load(&app).installing.is_none() && FLOW.lock().job.is_none() {
                let _ = fs::remove_dir_all(dir);
            }
        }
    });
}

/// Blocks until the old process (which swapped this version in and is exiting) is gone, so the single-instance check
/// does not mistake it for a running copy. At most 30 s.
#[cfg(windows)]
pub fn wait_for_pid(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if !handle.is_null() {
            WaitForSingleObject(handle, 30_000);
            CloseHandle(handle);
        }
    }
}

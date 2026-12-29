//! Getting an update ready to install while the app keeps running.

use super::*;

/// Starts the background job for the newest known version unless it runs already.
pub(super) fn start_job(app: &AppHandle) {
    let version = app.state::<Shell>().update.lock().as_ref().map(|u| u.version.clone());
    let Some(version) = version else { return };
    {
        let mut flow = FLOW.lock();
        if flow.job.is_some() || flow.applying || flow.ready.as_ref().is_some_and(|r| r.version == version) {
            return;
        }
        flow.job = Some(version);
    }
    CANCEL.store(false, Ordering::SeqCst);
    let app = app.clone();
    thread::spawn(move || job(app));
}

pub(super) fn job(app: AppHandle) {
    let shell = app.state::<Shell>();
    let result = loop {
        let Some(update) = shell.update.lock().clone() else { break Err(Failure::Cancelled) };
        FLOW.lock().job = Some(update.version.clone());
        // A bug in preparing must not leave the update stuck as "downloading": it becomes an error with Retry.
        let prepared = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| prepare(&app, &update))).unwrap_or_else(|panic| {
            let text = panic.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| panic.downcast_ref::<String>().cloned()).unwrap_or_default();
            Err(Failure::Other(format!("preparing the update failed: {text}")))
        });
        match prepared {
            Err(Failure::Cancelled) if shell.update.lock().as_ref().is_some_and(|u| u.version != update.version) => {
                // A newer release turned up while this one downloaded.
                CANCEL.store(false, Ordering::SeqCst);
                continue;
            }
            other => break other,
        }
    };
    let install = {
        let mut flow = FLOW.lock();
        flow.job = None;
        flow.percent = None;
        if let Ok(ready) = &result {
            flow.ready = Some(ready.clone());
        }
        flow.install
    };
    refresh_menu(&app);
    match result {
        Ok(_) if install => apply_flow(&app),
        Ok(ready) => announce(&app, &ready),
        Err(Failure::Cancelled) => {
            log(&app, "download cancelled");
            FLOW.lock().install = false;
            if app.get_webview_window(WINDOW).is_some() {
                prompt(&app, false);
            }
        }
        Err(e) => {
            log(&app, format!("prepare failed: {e:?}"));
            let shown = app.get_webview_window(WINDOW).is_some();
            {
                let mut flow = FLOW.lock();
                flow.retry = Retry::Prepare;
                flow.install = false;
            }
            set_ui(&app, error_state(&app, &e, true));
            if !shown {
                let version = shell.update.lock().as_ref().map(|u| u.version.clone()).unwrap_or_default();
                // A chosen update that could not be prepared says why: no window is open to show it.
                let body = if install {
                    format!("OMP Control Room {version} could not be installed. {}. {}", e.title(), e.advice())
                } else if load(&app).later.as_deref() != Some(&version) {
                    // Found in the background and not downloadable right now: the tray still offers it.
                    format!("OMP Control Room {version} is available. Choose Install update in {TRAY} menu.")
                } else {
                    String::new()
                };
                if !body.is_empty() {
                    let _ = app.notification().builder().title(TITLE).body(body).show();
                }
            }
        }
    }
}

pub(super) fn error_state(app: &AppHandle, e: &Failure, retry: bool) -> Value {
    let version = app.state::<Shell>().update.lock().as_ref().map(|u| u.version.clone());
    json!({ "state": "error", "current": current(app), "version": version, "error": { "kind": e.kind(), "title": e.title(), "advice": e.advice(), "detail": e.detail(), "retry": retry } })
}

pub(super) fn phases(fast: bool) -> Value {
    if fast {
        json!(["download", "verify", "prepare", "save", "install", "restart"])
    } else {
        json!(["download", "verify", "save", "install", "restart"])
    }
}

/// Download, verify and (Windows fast updates) unpack next to the install. The app keeps running throughout.
pub(super) fn prepare(app: &AppHandle, update: &Update) -> Result<Ready, Failure> {
    let started = Instant::now();
    let version = update.version.clone();
    let notes = notes_of(update);
    #[cfg(windows)]
    let install = install_dir().ok_or_else(|| Failure::Other("the install folder is unknown".into()))?;
    // Unpacked by an earlier run that could not install it (quit during sign-out, files in use).
    #[cfg(windows)]
    if let Some(staged) = fast::staged(&install).filter(|s| s.version == version) {
        log(app, format!("{version} is staged already"));
        return Ok(Ready { version, notes, size: String::new(), how: How::Fast(staged) });
    }
    let plan = plan(app, update)?;
    #[cfg(windows)]
    let fast_update = plan.fast.is_some();
    #[cfg(not(windows))]
    let fast_update = false;
    let size = size_text(&plan);
    let base = json!({ "version": version, "current": current(app), "notes": notes, "size": size, "phases": phases(fast_update) });
    let ui = |phase: &str, progress: Option<f64>, detail: String| {
        let install = FLOW.lock().install;
        let mut state = base.clone();
        state["state"] = json!(if install { "applying" } else { "downloading" });
        state["install"] = json!(install);
        state["phase"] = json!(phase);
        state["progress"] = json!(progress);
        state["detail"] = json!(detail);
        state
    };
    set_ui(app, ui("download", Some(0.0), size.clone()));
    let dir = download_dir(app)?;
    fs::create_dir_all(&dir).map_err(Failure::io)?;
    // Downloads of versions this plan does not need (one a newer release replaced).
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !plan.artifacts.iter().any(|a| name == a.file || name == format!("{}.part", a.file)) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    let sizes: Vec<u64> = plan.artifacts.iter().map(|a| a.size.unwrap_or(0)).collect();
    let total: u64 = sizes.iter().sum();
    if let Some(free) = free_space(&dir) {
        let have: u64 = plan.artifacts.iter().map(|a| fs::metadata(dir.join(&a.file)).or_else(|_| fs::metadata(dir.join(format!("{}.part", a.file)))).map_or(0, |m| m.len())).sum();
        // The archives, then what they unpack to (brotli packs node_modules about 3.4 : 1), and some room.
        let need = total.saturating_sub(have) + total * 4 + 64 * 1_048_576;
        if free < need {
            return Err(Failure::DiskFull(format!("{} free, about {} needed", mb(free), mb(need))));
        }
    }
    let client = client(app)?;
    let mut files = Vec::new();
    let mut meter = Meter::new();
    let mut last = Instant::now() - Duration::from_secs(1);
    let mut before = 0u64;
    for art in &plan.artifacts {
        let file = download(app, &client, art, &dir, &mut |done, size| {
            if last.elapsed() < Duration::from_millis(200) {
                return;
            }
            last = Instant::now();
            let all = if total > 0 { Some(total) } else { size };
            let sum = before + done;
            let speed = meter.tick(sum);
            let progress = all.map(|t| (sum as f64 / t as f64).min(1.0));
            patch_ui(app, json!({ "progress": progress, "detail": download_detail(sum, all, speed) }));
            set_tray_percent(app, progress.map(|p| (p * 100.0) as u8));
        })?;
        before += fs::metadata(&file).map_or(0, |m| m.len());
        files.push(file);
    }
    let downloaded = started.elapsed();
    set_ui(app, ui("verify", Some(0.0), String::new()));
    let mut checked = 0u64;
    let key = pubkey(app)?;
    for (art, file) in plan.artifacts.iter().zip(&files) {
        let mut tick = Instant::now();
        let result = verify(&key, file, art, &version, &mut |done, _| {
            if tick.elapsed() > Duration::from_millis(150) {
                tick = Instant::now();
                patch_ui(app, json!({ "progress": ((checked + done) as f64 / before.max(1) as f64).min(1.0) }));
            }
        });
        if let Err(e) = result {
            if matches!(e, Failure::Signature(_)) {
                let _ = fs::remove_file(file);
            }
            return Err(e);
        }
        checked += fs::metadata(file).map_or(0, |m| m.len());
    }
    let verified = started.elapsed();
    #[cfg(windows)]
    if let Some(runtime) = &plan.fast {
        set_ui(app, ui("prepare", Some(0.0), String::new()));
        let tick = Mutex::new(Instant::now());
        let runtime_file = runtime.as_ref().map(|stamp| (files[1].as_path(), stamp.as_str()));
        let staged = fast::stage(&install, &exe_name(), &version, &files[0], runtime_file, &|done, total| {
            let mut tick = tick.lock();
            if tick.elapsed() > Duration::from_millis(150) {
                *tick = Instant::now();
                patch_ui(app, json!({ "progress": (done as f64 / total.max(1) as f64).min(1.0) }));
            }
        }, &CANCEL)
        .map_err(Failure::io)?;
        // Unpacked: the archives are not needed again.
        for file in &files {
            let _ = fs::remove_file(file);
        }
        warm_up(&install, &staged);
        log(app, format!("prepared {version}: download {:.1} s, verify {:.1} s, unpack + warm-up {:.1} s, {} (runtime {})", downloaded.as_secs_f64(), (verified - downloaded).as_secs_f64(), (started.elapsed() - verified).as_secs_f64(), mb(before), if runtime.is_some() { "changed" } else { "unchanged" }));
        return Ok(Ready { version, notes, size, how: How::Fast(staged) });
    }
    log(app, format!("prepared {version}: download {:.1} s, verify {:.1} s, {}", downloaded.as_secs_f64(), (verified - downloaded).as_secs_f64(), mb(before)));
    Ok(Ready { version, notes, size, how: How::Package(files.remove(0)) })
}

/// Starts the staged exe (and Bun when it is new) once, hidden, so the antivirus scan of the new binaries happens now
/// and not while the user waits for the restart. Each exits at once.
#[cfg(windows)]
pub(super) fn warm_up(install: &Path, staged: &fast::Staged) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let dir = fast::paths(install).staged.join(&staged.version);
    let mut runs = vec![(dir.join(exe_name()), "--omp-warmup")];
    if staged.runtime.is_some() {
        runs.push((dir.join("bun.exe"), "--version"));
    }
    for (exe, arg) in runs {
        if let Ok(mut child) = std::process::Command::new(&exe).arg(arg).current_dir(&dir).creation_flags(CREATE_NO_WINDOW).spawn() {
            let until = Instant::now() + Duration::from_secs(60);
            while Instant::now() < until && matches!(child.try_wait(), Ok(None)) {
                thread::sleep(Duration::from_millis(100));
            }
            let _ = child.kill();
        }
    }
}

/// A prepared update offered by itself: the window when the dashboard is on screen, a notification otherwise; nothing
/// for a version the user said Later to (the tray still has Restart to update).
pub(super) fn announce(app: &AppHandle, ready: &Ready) {
    log(app, format!("ready: {}", ready.version));
    if load(app).later.as_deref() == Some(&ready.version) {
        return;
    }
    let on_screen = app.get_window("main").is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
    if on_screen || app.get_webview_window(WINDOW).is_some() {
        prompt(app, false);
    } else {
        let body = format!("OMP Control Room {} is ready. Choose Restart to update in {TRAY} menu, or it installs when you quit.", ready.version);
        let _ = app.notification().builder().title(TITLE).body(body).show();
    }
}

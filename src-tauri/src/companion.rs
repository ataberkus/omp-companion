//! The companion process: starting it, following its messages, restarting and watching it, and its crash log.

use super::*;

pub(crate) fn fetch_links(host: &Host) -> Vec<(String, String)> {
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

pub(crate) fn paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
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
pub(crate) fn on_event(app: AppHandle) -> impl Fn(Value) + Send + 'static {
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
pub(crate) fn on_exit(app: AppHandle) -> impl FnOnce(String) + Send + 'static {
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
pub(crate) fn spawn_host(app: &AppHandle, restart_token: Option<&str>) -> Result<(Host, Ready), host::StartError> {
    static NEVER: AtomicBool = AtomicBool::new(false);
    let shell = app.try_state::<Shell>();
    let abort = shell.as_ref().map_or(&NEVER, |s| &s.quitting);
    start_host(app, restart_token, abort, |_| {})
}

pub(crate) fn start_host(app: &AppHandle, restart_token: Option<&str>, abort: &AtomicBool, on_progress: impl Fn(&str) + Send + 'static) -> Result<(Host, Ready), host::StartError> {
    let (bun, script) = paths(app)?;
    let version = app.package_info().version.to_string();
    let autostart = AUTOSTART.load(Ordering::SeqCst);
    host::spawn(&bun, &script, &version, restart_token, autostart, abort, on_progress, on_event(app.clone()), on_request(app.clone()), on_exit(app.clone()))
}

// A request from the companion that only the shell can answer: the dashboard's ⋯ menu asks for an app update (also from a
// phone), and the shell checks, downloads, installs and restarts without asking. Off this thread: the check can take a
// while, and the host's reader must stay free for quit replies.
pub(crate) fn on_request(app: AppHandle) -> impl Fn(Value, host::Reply) + Send + 'static {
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
pub(crate) fn start_session_host(app: &AppHandle, msg: &Value) -> Result<(), String> {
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

pub(crate) fn main_url(shell: &Shell) -> Url {
    format!("http://127.0.0.1:{}/", shell.port).parse().unwrap()
}

pub(crate) fn boot(app: AppHandle) {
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
pub(crate) fn restart(app: &AppHandle) {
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
pub(crate) fn recover(app: &AppHandle, mut reason: String) {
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
pub(crate) fn adopt(app: &AppHandle, host: Host, lan: bool, screen: bool, crash_notice: Option<String>) {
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
pub(crate) fn watchdog(app: AppHandle) {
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
pub(crate) fn log_crash(app: &AppHandle, reason: &str) -> Option<PathBuf> {
    append_log(app, "companion-crashes", &format!("--- {} UTC, app {}\n{}\n", utc_now(), app.package_info().version, reason.trim()))
}

// startup.log beside it: one line per launch with when each startup stage began, and each failed attempt. A slow
// start after a reboot leaves a trace to read: "first output" is Bun's own cold start (antivirus scanning it right after
// Windows starts shows here), "modules" loading the companion, "sessions" reading the saved sessions, and so on through
// createCompanion's steps (desktop/host.mjs). The crash log's stderr tail adds each stage's length and any heartbeat the
// host's event loop held back ("the event loop was held for about N s"): a step that held it, not one that waited.
pub(crate) fn log_startup(app: &AppHandle, line: &str) -> Option<PathBuf> {
    append_log(app, "startup", &format!("{} UTC, app {}: {}", utc_now(), app.package_info().version, line.trim()))
}

pub(crate) fn append_log(app: &AppHandle, name: &str, text: &str) -> Option<PathBuf> {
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
pub(crate) fn utc_now() -> String {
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

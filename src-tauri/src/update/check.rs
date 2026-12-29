//! Looking for an update: the channel, the check itself, and offering what it found.

use super::*;

pub fn beta(app: &AppHandle) -> bool {
    load(app).beta
}

pub fn select_channel(app: &AppHandle, use_beta: bool) {
    let shell = app.state::<Shell>();
    let mut flow = FLOW.lock();
    if use_beta == beta(app) || flow.job.is_some() || flow.install || flow.applying || shell.quitting.load(Ordering::SeqCst) {
        drop(flow);
        return refresh_menu(app);
    }
    // Startup can install a prepared Windows version without a network check.
    // Invalidate it before switching, including the install-on-quit offer.
    #[cfg(windows)]
    if let Some(install) = install_dir() {
        fast::drop_staged(&install);
        if fast::staged(&install).is_some() {
            drop(flow);
            refresh_menu(app);
            return error_dialog(app, "The prepared update is in use. Close the app and try again.");
        }
    }
    shell.update.lock().take();
    flow.ready = None;
    flow.percent = None;
    flow.ui = Value::Null;
    flow.retry = Retry::Check;
    store(app, |s| {
        s.beta = use_beta;
        s.later = None;
    });
    drop(flow);
    refresh_menu(app);
    if beta(app) != use_beta {
        return error_dialog(app, "The update channel could not be saved.");
    }
    check_now(app);
}

/// Use published numeric tags with a manifest. A promoted beta stays on this
/// feed. Build the URL here instead of following a link in the release notes.
pub(super) fn newest_release(releases: &[Value]) -> Option<semver::Version> {
    releases.iter().filter_map(|release| {
        if release["draft"] != false || !release["assets"].as_array()?.iter().any(|asset| asset["name"] == "latest.json") {
            return None;
        }
        let v = semver::Version::parse(release["tag_name"].as_str()?.strip_prefix('v')?).ok()?;
        (v.pre.is_empty() && v.build.is_empty()).then_some(v)
    }).max()
}

pub(super) fn beta_endpoint(app: &AppHandle) -> Result<Url, Failure> {
    const REPO: &str = "ataberkus/omp-companion";
    let http = client(app)?;
    let bytes = tauri::async_runtime::block_on(async {
        http.get(format!("https://api.github.com/repos/{REPO}/releases"))
            .timeout(Duration::from_secs(30)).send().await?.error_for_status()?.bytes().await
    }).map_err(|e| Failure::network(chain(&e)))?;
    let releases: Vec<Value> = serde_json::from_slice(&bytes).map_err(|e| Failure::Other(e.to_string()))?;
    let version = newest_release(&releases).ok_or_else(|| Failure::Other("No published releases with an update manifest.".into()))?;
    Url::parse(&format!("https://github.com/{REPO}/releases/download/v{version}/latest.json")).map_err(|e| Failure::Other(e.to_string()))
}

pub struct Checked {
    pub(super) beta: bool,
    pub(super) update: Update,
}

/// Keep the plugin's normal version comparison and signature checks on both channels.
pub fn check(app: &AppHandle) -> Result<Option<Checked>, Failure> {
    let beta = beta(app);
    let updater = if beta {
        app.updater_builder().endpoints(vec![beta_endpoint(app)?]).and_then(|builder| builder.build())
    } else {
        app.updater()
    }.map_err(|e| Failure::Other(e.to_string()))?;
    let found = tauri::async_runtime::block_on(updater.check()).map_err(|e| Failure::network(chain(&e)))?;
    Ok(found.map(|update| Checked { beta, update }))
}

/// Check for updates with the update window: it says what it found (the window's Retry, and the check action).
pub fn check_now(app: &AppHandle) {
    set_ui(app, json!({ "state": "checking", "current": current(app) }));
    show(app, true);
    match check(app) {
        Ok(Some(update)) => {
            offer(app, update);
            prompt(app, true);
        }
        Ok(None) => {
            log(app, "check: up to date");
            // A prepared update is still there to install when the endpoint no longer lists it (a pulled release).
            set_ui(app, json!({ "state": "uptodate", "current": current(app) }));
        }
        Err(e) => {
            log(app, format!("check failed: {e:?}"));
            FLOW.lock().retry = Retry::Check;
            set_ui(app, error_state(app, &e, true));
        }
    }
}

/// Check for updates and update without asking: the dashboard's ⋯ menu (also from a phone, through the companion). A
/// prepared update installs at once; a newer release found by the background check downloads and installs as soon as its
/// signature is verified; otherwise the check runs now. The install hands off running turns, and the new version
/// resumes any that had to pause. Returns what the caller can show, since the app restarts before it could ask
/// anything else.
pub fn auto(app: &AppHandle) -> Value {
    let current = current(app);
    if cfg!(debug_assertions) {
        return json!({ "ok": false, "state": "unsupported", "current": current, "error": "Development builds do not update themselves." });
    }
    let ready = {
        let mut flow = FLOW.lock();
        if flow.applying {
            let version = flow.ready.as_ref().map(|r| r.version.clone());
            return json!({ "ok": true, "state": "installing", "version": version, "current": current });
        }
        flow.install = true;
        flow.ready.as_ref().map(|r| r.version.clone())
    };
    store(app, |s| s.later = None);
    if let Some(version) = ready {
        log(app, format!("update: installing prepared {version} without asking"));
        // The caller's answer (a phone asking through the companion) goes out before the companion stops: the install
        // starts a moment later.
        let app = app.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(500));
            apply_flow(&app);
        });
        return json!({ "ok": true, "state": "installing", "version": version, "current": current });
    }
    // A release the background check found is already downloading (or about to): the job installs it when it finishes.
    let pending = app.state::<Shell>().update.lock().as_ref().map(|u| u.version.clone());
    if let Some(version) = pending {
        start_job(app);
        log(app, format!("update: installing {version} without asking once it is ready"));
        return json!({ "ok": true, "state": "downloading", "version": version, "current": current });
    }
    match check(app) {
        Ok(Some(update)) => {
            let version = update.update.version.clone();
            log(app, format!("update: found {version}; installing without asking"));
            offer(app, update);
            json!({ "ok": true, "state": "downloading", "version": version, "current": current })
        }
        Ok(None) => {
            cancel_auto();
            log(app, "update: up to date");
            let _ = app.notification().builder().title(TITLE).body(format!("{TITLE} {current} is the newest version.")).show();
            json!({ "ok": true, "state": "up-to-date", "current": current })
        }
        Err(e) => {
            cancel_auto();
            log(app, format!("update check failed: {e:?}"));
            let _ = app.notification().builder().title(TITLE).body(format!("The update check failed. {}. {}", e.title(), e.advice())).show();
            json!({ "ok": true, "state": "error", "current": current, "error": { "kind": e.kind(), "title": e.title(), "advice": e.advice(), "detail": e.detail() } })
        }
    }
}

/// A check that found nothing drops the install flag an auto update set, unless a job started meanwhile (the background
/// check finding a release at the same moment): that job installs when it is ready.
pub(super) fn cancel_auto() {
    let mut flow = FLOW.lock();
    if flow.job.is_none() && flow.ready.is_none() {
        flow.install = false;
    }
}

/// A newer release: remember it, start downloading it in the background and offer it in the tray. A newer one found
/// while an older one downloads replaces it.
pub fn offer(app: &AppHandle, checked: Checked) {
    let shell = app.state::<Shell>();
    let mut flow = FLOW.lock();
    // An in-flight check for the previous channel must never become an offer.
    if checked.beta != beta(app) {
        return;
    }
    let update = checked.update;
    let version = update.version.clone();
    let known = shell.update.lock().replace(update).is_some_and(|old| old.version == version);
    if !known {
        log(app, format!("found {version}"));
        if flow.job.as_ref().is_some_and(|v| *v != version) {
            CANCEL.store(true, Ordering::SeqCst);
        }
        if flow.ready.as_ref().is_some_and(|r| fast_newer(&version, &r.version)) {
            flow.ready = None;
        }
    }
    drop(flow);
    refresh_menu(app);
    start_job(app);
}

pub(super) fn fast_newer(a: &str, b: &str) -> bool {
    match (semver::Version::parse(a), semver::Version::parse(b)) {
        (Ok(a), Ok(b)) => a > b,
        _ => a != b,
    }
}

pub(super) fn notes_of(update: &Update) -> String {
    update.body.as_deref().map(str::trim).unwrap_or_default().chars().take(NOTES_MAX).collect()
}

/// The prompt for the newest known version: "ready" when prepared, else "available" (downloading in the background).
pub(super) fn prompt(app: &AppHandle, focus: bool) {
    let shell = app.state::<Shell>();
    let busy = busy_sessions(&shell);
    let update = shell.update.lock().clone();
    let flow = FLOW.lock();
    let later = load(app).later;
    let state = if let Some(ready) = &flow.ready {
        json!({ "state": "ready", "version": ready.version, "current": current(app), "notes": ready.notes, "size": ready.size, "busy": busy, "later": later.as_deref() == Some(&ready.version), "applyOnQuit": true })
    } else if let Some(update) = &update {
        let downloading = flow.job.as_deref() == Some(update.version.as_str());
        let progress = flow.ui["progress"].clone();
        json!({ "state": "available", "version": update.version, "current": current(app), "notes": notes_of(update), "size": flow.ui["size"].clone(), "busy": busy, "downloading": downloading, "progress": if downloading { progress } else { Value::Null } })
    } else {
        json!({ "state": "uptodate", "current": current(app) })
    };
    drop(flow);
    set_ui(app, state);
    show(app, focus);
}

/// The tray's update item and Restart to update.
pub fn show_prompt(app: &AppHandle) {
    let flow = FLOW.lock();
    let busy = flow.applying || flow.install;
    drop(flow);
    if busy {
        return show(app, true);
    }
    prompt(app, true);
}

/// Shows the window as it is (the tray's progress item, a second launch during an update).
pub fn focus(app: &AppHandle) {
    if FLOW.lock().ui.is_null() {
        return show_prompt(app);
    }
    show(app, true);
}

/// Whether an update is being installed (a second launch shows its window instead of the dashboard).
pub fn busy() -> bool {
    let flow = FLOW.lock();
    flow.applying || (flow.install && flow.job.is_some())
}

pub fn applying() -> bool {
    FLOW.lock().applying
}

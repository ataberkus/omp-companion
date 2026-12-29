//! The update window: opening it, its theme, what it shows and its buttons.

use super::*;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct WindowTheme {
    pub(super) name: String,
    pub(super) dark: bool,
}

// None means System. Keep the dashboard's palette and the native title bar in sync without
// duplicating the list of themes here or looking up preferences on every progress tick.
pub(super) static THEME: Mutex<Option<WindowTheme>> = parking_lot::const_mutex(None);

pub(super) fn native_theme(theme: Option<&WindowTheme>) -> Option<tauri::Theme> {
    theme.map(|t| if t.dark { tauri::Theme::Dark } else { tauri::Theme::Light })
}

pub(super) fn apply_theme(window: &tauri::WebviewWindow, theme: Option<&WindowTheme>) {
    let _ = window.set_theme(native_theme(theme));
    let name = json!(theme.map(|t| &t.name));
    let _ = window.eval(format!("window.ompUpdateTheme?.({name})"));
}

/// Read only the main dashboard's applied theme, not a value supplied by a navigation URL.
pub(crate) fn sync_theme(app: &AppHandle) {
    let Some(main) = app.get_webview("main") else { return };
    let app = app.clone();
    let _ = main.eval_with_callback(
        r#"(() => {
            const root = document.documentElement, name = root.dataset.theme;
            return name ? { name, dark: getComputedStyle(root).colorScheme === 'dark' } : null;
        })()"#,
        move |result| {
            let Ok(theme) = serde_json::from_str::<Option<WindowTheme>>(&result) else { return };
            {
                let mut current = THEME.lock();
                if *current == theme {
                    return;
                }
                *current = theme.clone();
            }
            if let Some(window) = app.get_webview_window(WINDOW) {
                apply_theme(&window, theme.as_ref());
            }
            // Read the latest choice under store's writer lock so rapid switches cannot save out of order.
            let app = app.clone();
            thread::spawn(move || store(&app, |s| s.theme = THEME.lock().clone()));
        },
    );
}

/// Shows or updates the update window. focus: bring it to the front (asked for); otherwise it opens without taking
/// the keyboard (a ready update offered by itself).
pub(super) fn show(app: &AppHandle, focus: bool) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        if focus {
            let _ = window.set_focus();
        }
        push(app);
        return;
    }
    let app2 = app.clone();
    let theme = THEME.lock().clone();
    let built = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("update.html".into()))
        .title(format!("{TITLE} update"))
        .theme(native_theme(theme.as_ref()))
        .initialization_script(format!("window.ompInitialTheme={};", json!(theme.as_ref().map(|t| &t.name))))
        .inner_size(500.0, 600.0)
        .min_inner_size(400.0, 440.0)
        .maximizable(false)
        .center()
        .visible(false)
        .focused(focus)
        .disable_drag_drop_handler()
        .on_navigation(move |url| navigate(&app2, url))
        .on_page_load(move |window, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            let current = THEME.lock().clone();
            if current != theme {
                apply_theme(&window, current.as_ref());
            }
            let state = FLOW.lock().ui.clone();
            let _ = window.eval(format!("window.ompUpdate&&window.ompUpdate({state})"));
            let _ = window.show();
            if focus {
                let _ = window.set_focus();
            }
        })
        .build();
    if let Err(e) = built {
        log(app, format!("update window: {e}"));
    }
}

/// Sends the current state to an open window and mirrors download progress on the taskbar button.
pub(super) fn push(app: &AppHandle) {
    let state = FLOW.lock().ui.clone();
    let Some(window) = app.get_webview_window(WINDOW) else { return };
    let _ = window.eval(format!("window.ompUpdate&&window.ompUpdate({state})"));
    let progress = state["progress"].as_f64();
    let bar = match (state["state"].as_str(), progress) {
        (Some("downloading" | "applying"), Some(p)) => ProgressBarState { status: Some(ProgressBarStatus::Normal), progress: Some((p * 100.0).round().clamp(0.0, 100.0) as u64) },
        (Some("downloading" | "applying" | "checking"), None) => ProgressBarState { status: Some(ProgressBarStatus::Indeterminate), progress: None },
        (Some("error"), _) => ProgressBarState { status: Some(ProgressBarStatus::Error), progress: Some(100) },
        _ => ProgressBarState { status: Some(ProgressBarStatus::None), progress: None },
    };
    let _ = window.set_progress_bar(bar);
}

pub(super) fn set_ui(app: &AppHandle, ui: Value) {
    FLOW.lock().ui = ui;
    push(app);
}

/// Merges fields into the shown state (progress ticks).
pub(super) fn patch_ui(app: &AppHandle, fields: Value) {
    {
        let mut flow = FLOW.lock();
        if let (Some(ui), Some(fields)) = (flow.ui.as_object_mut(), fields.as_object()) {
            for (k, v) in fields {
                ui.insert(k.clone(), v.clone());
            }
        }
    }
    push(app);
}

pub(super) fn close_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.close();
    }
}

/// The page's own origin (tauri://localhost on macOS, http://tauri.localhost on Windows).
pub(super) fn own(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

pub(super) fn navigate(app: &AppHandle, url: &Url) -> bool {
    if own(url) {
        let Some(action) = url.path().strip_prefix("/__update/") else { return true };
        let (app, action) = (app.clone(), action.to_owned());
        // Off the webview's event handler: actions block, and building a window inside it deadlocks on Windows.
        thread::spawn(move || act(&app, &action));
        return false;
    }
    // Links in the release notes.
    if matches!(url.scheme(), "http" | "https") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
    false
}

pub(super) fn act(app: &AppHandle, action: &str) {
    match action {
        "install" => begin_install(app),
        "later" => {
            let version = FLOW.lock().ready.as_ref().map(|r| r.version.clone()).or_else(|| app.state::<Shell>().update.lock().as_ref().map(|u| u.version.clone()));
            if let Some(version) = version {
                store(app, |s| s.later = Some(version.clone()));
                log(app, format!("later: {version}"));
            }
            FLOW.lock().install = false;
            close_window(app);
        }
        "cancel" => {
            let mut flow = FLOW.lock();
            if flow.applying {
                return;
            }
            flow.install = false;
            if flow.job.is_some() {
                CANCEL.store(true, Ordering::SeqCst);
            }
        }
        "retry" => {
            let retry = FLOW.lock().retry;
            match retry {
                Retry::Check => check_now(app),
                Retry::Prepare => begin_install(app),
                Retry::Apply => begin_install(app),
            }
        }
        "check" => check_now(app),
        "close" => close_window(app),
        _ => {}
    }
}

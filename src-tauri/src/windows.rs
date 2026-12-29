//! The dashboard window and its popups.

use super::*;

// Tauri's native drag-drop handler replaces WebView2's drop target on Windows: the page then never sees drop events,
// so HTML5 drag and drop (reordering project headings, images dropped on the composer) does nothing. No window here
// listens for Tauri's DragDrop events, so every window turns it off.
pub(crate) fn new_window_handler(app: AppHandle, port: u16) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<Wry> + Send + Sync + 'static {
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
pub(crate) fn attention_count(title: &str) -> Option<i64> {
    let (count, _) = title.strip_prefix('(')?.split_once(") ")?;
    count.parse().ok().filter(|n| *n > 0)
}

// The main window opens on the bundled startup page while the companion starts, and moves to the dashboard once it runs
// (boot). Built again by show_main after a page-side window.close(), on the dashboard if the companion runs by then.
// quiet: built hidden (a login launch, or the update window on screen); it shows when the dashboard loads.
pub(crate) fn create_main(app: &AppHandle, quiet: bool) {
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
pub(crate) fn connect_dashboard(app: &AppHandle) {
    let Some(shell) = app.try_state::<Shell>() else { return };
    let Some(main) = app.get_webview("main") else { return };
    let origin = json!(main_url(&shell).origin().ascii_serialization());
    let token = json!(shell.token);
    let _ = main.eval(format!(
        "window.top===window && location.origin==={origin} && location.pathname==='/' && window.ompDesktopConnect?.({token})"
    ));
}

// The startup page's buttons (/__startup/<action>) are acted on here; once the companion runs, the dashboard's guards apply.
pub(crate) fn main_nav_guard(app: AppHandle) -> impl Fn(&Url) -> bool + Send + 'static {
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

pub(crate) fn main_new_window_handler(app: AppHandle) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<Wry> + Send + Sync + 'static {
    move |url, features| match app.try_state::<Shell>() {
        Some(shell) => new_window_handler(app.clone(), shell.port)(url, features),
        None => NewWindowResponse::Deny,
    }
}

pub(crate) fn show_main(app: &AppHandle) {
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

//! The in-app browser: a child webview over the dashboard for http(s) pages.

use super::*;

// The in-app browser: one webview laid over the dashboard in the main window, below the dashboard's browser bar
// (BROWSER_BAR logical px; ompBrowser() in local-dist/app.js draws it). It is no popup of the dashboard: no opener, no
// token (that lives in the dashboard's sessionStorage) and, like every webview here, no IPC (the app declares no
// capabilities). A second link replaces its page. Other schemes are refused, as before.
pub(crate) const BROWSER: &str = "browser";
pub(crate) const BROWSER_BAR: f64 = 40.0;
// The page the browser shows (url, title), for the dashboard's bar.
pub(crate) static BROWSER_PAGE: Mutex<(String, String)> = parking_lot::const_mutex((String::new(), String::new()));

// Built on its own thread: on Windows, building a webview inside a webview event handler deadlocks (WebView2 issue).
pub(crate) fn open_in_app_browser(app: &AppHandle, url: &Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    let (app, url) = (app.clone(), url.clone());
    thread::spawn(move || {
        let shown = match app.get_webview(BROWSER) {
            Some(browser) => browser.navigate(url.clone()).map(|()| browser),
            None => add_browser(&app, &url),
        };
        match shown {
            Ok(browser) => {
                show_main(&app);
                let _ = browser.set_focus();
                browser_state(&app);
            }
            // A link click must still go somewhere, and without a modal in the way.
            Err(_) => open_external(&app, &url),
        }
    });
}

pub(crate) fn add_browser(app: &AppHandle, url: &Url) -> tauri::Result<Webview<Wry>> {
    let window = app.get_window("main").ok_or(tauri::Error::WindowNotFound)?;
    let (position, size) = browser_bounds(&window, window.inner_size()?)?;
    *BROWSER_PAGE.lock() = (url.to_string(), String::new());
    let builder = WebviewBuilder::new(BROWSER, WebviewUrl::External(url.clone()))
        .disable_drag_drop_handler()
        .on_navigation(browser_nav_guard())
        .on_new_window(browser_new_window_handler(app.clone()))
        .on_page_load(|browser, payload| {
            let mut page = BROWSER_PAGE.lock();
            if payload.event() == PageLoadEvent::Started {
                page.1.clear();
            }
            page.0 = payload.url().to_string();
            drop(page);
            browser_state(browser.app_handle());
        })
        .on_document_title_changed(|browser, title| {
            BROWSER_PAGE.lock().1 = title;
            browser_state(browser.app_handle());
        });
    window.add_child(builder, position, size)
}

// Everything below the dashboard's browser bar.
pub(crate) fn browser_bounds(window: &Window, inner: PhysicalSize<u32>) -> tauri::Result<(LogicalPosition<f64>, LogicalSize<f64>)> {
    let inner = inner.to_logical::<f64>(window.scale_factor()?);
    Ok((LogicalPosition::new(0.0, BROWSER_BAR), LogicalSize::new(inner.width, (inner.height - BROWSER_BAR).max(0.0))))
}

// Tells the dashboard what its browser bar shows; it has no bar while the browser is closed.
pub(crate) fn browser_state(app: &AppHandle) {
    let state = if app.get_webview(BROWSER).is_some() {
        let (url, title) = BROWSER_PAGE.lock().clone();
        json!({ "open": true, "url": url, "title": title })
    } else {
        json!({ "open": false })
    };
    if let Some(main) = app.get_webview("main") {
        let _ = main.eval(format!("window.ompBrowser&&window.ompBrowser({state})"));
    }
}

pub(crate) fn browser_action(app: &AppHandle, action: &str) {
    let Some(browser) = app.get_webview(BROWSER) else { return browser_state(app) };
    match action {
        "back" => drop(browser.eval("history.back()")),
        "forward" => drop(browser.eval("history.forward()")),
        "reload" => drop(browser.reload()),
        "external" => {
            if let Ok(url) = Url::parse(&BROWSER_PAGE.lock().0) {
                open_external(app, &url);
            }
        }
        "close" => {
            let _ = browser.close();
            *BROWSER_PAGE.lock() = Default::default();
            // The webview may still be registered until it is destroyed, so the bar is closed directly.
            if let Some(main) = app.get_webview("main") {
                let _ = main.eval("window.ompBrowser&&window.ompBrowser({\"open\":false})");
                let _ = main.set_focus();
            }
        }
        _ => {}
    }
}

// The browser follows links itself, so browsing stays in it; schemes other than web ones are refused.
pub(crate) fn browser_nav_guard() -> impl Fn(&Url) -> bool + Send + 'static {
    |url| matches!(url.scheme(), "http" | "https") || url.as_str() == "about:blank"
}

// A page asking for a new window (target="_blank", window.open) loads in the browser instead, never in a dashboard popup.
pub(crate) fn browser_new_window_handler(app: AppHandle) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<Wry> + Send + Sync + 'static {
    move |url, _| {
        open_in_app_browser(&app, &url);
        NewWindowResponse::Deny
    }
}

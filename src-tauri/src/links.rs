//! Where links and new windows of the dashboard may go.

use super::*;

pub(crate) fn same_origin(url: &Url, port: u16) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(port)
}

pub(crate) fn open_external(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

// Own-origin pages stay in the app (they inherit the token through sessionStorage), web links open in the in-app
// browser, anything else is refused. The dashboard's browser bar asks for its actions by navigating to
// /__desktop/browser/<action>; the navigation is cancelled here, so the dashboard stays where it is. A sign-in link
// (/__desktop/open?url=…, the dashboard's Open link on an OMP login) opens in the system browser instead, where the
// user's accounts, passwords and passkeys are.
pub(crate) fn nav_guard(app: AppHandle, port: u16) -> impl Fn(&Url) -> bool + Send + 'static {
    move |url| {
        if same_origin(url, port) {
            if url.path() == "/__desktop/open" {
                let (app, url) = (app.clone(), url.clone());
                thread::spawn(move || open_requested(&app, &url));
                return false;
            }
            let Some(action) = url.path().strip_prefix("/__desktop/browser/") else { return true };
            let (app, action) = (app.clone(), action.to_owned());
            thread::spawn(move || browser_action(&app, &action));
            return false;
        }
        if url.as_str() == "about:blank" {
            return true;
        }
        open_in_app_browser(&app, url);
        false
    }
}

// /__desktop/open?url=<link>: the dashboard asks for a sign-in link in the system browser (open_external keeps it to web
// links); a web link the dashboard merely navigates to still opens in the in-app browser.
pub(crate) fn open_requested(app: &AppHandle, request: &Url) {
    if let Some(target) = request.query_pairs().find(|(key, _)| key == "url").and_then(|(_, value)| Url::parse(&value).ok()) {
        open_external(app, &target);
    }
}

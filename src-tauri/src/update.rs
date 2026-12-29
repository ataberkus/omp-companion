//! In-app updates: find a newer signed release, download it in the background, and install it behind the app's own
//! update window (local-dist/update.html) instead of the installer's.
//!
//! Windows installs from two signed `.tar.br` archives listed under `windows-x86_64-fast` in latest.json
//! (scripts/pack-update.mjs): the app (exe, companion, local-dist, desktop; a few MB) every release, and the runtime
//! (node_modules plus bun.exe, ~100 MB) only when its stamp differs from the installed `node_modules\.runtime-id`. They
//! are unpacked next to the install while the app keeps running, then swapped in by directory renames (src/fast.rs)
//! once the companion has saved the sessions: no installer, no file-by-file extraction. Without that entry, or for a
//! version that already failed this way, it falls back to the NSIS setup, run silently.
//! macOS installs the `.app.tar.gz` through tauri-plugin-updater, behind the same window.
//!
//! The window has no IPC (no window here does): Rust shows state with `window.ompUpdate(state)`, and the page asks for
//! actions by navigating to `/__update/<action>`, which the navigation handler cancels and acts on.

mod check;
mod download;
mod failure;
mod install;
mod prepare;
mod startup;
mod tray;
mod window;

pub(crate) use check::*;
use download::*;
pub(crate) use failure::*;
pub(crate) use install::*;
use prepare::*;
pub(crate) use startup::*;
pub(crate) use tray::*;
pub(crate) use window::*;

use crate::{adopt, busy_sessions, create_tray, error_dialog, main_url, refresh_menu, spawn_host, stop_companion, utc_now, Shell, TITLE, TRAY};
#[cfg(windows)]
use crate::fast;
use futures_util::StreamExt;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::webview::PageLoadEvent;
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

pub const WINDOW: &str = "update";
#[cfg(windows)]
const FAST: &str = "windows-x86_64-fast";
/// Retries of one download before it is reported (a retry that got data starts the count again).
const ATTEMPTS: u32 = 8;
const NOTES_MAX: usize = 20_000;
/// The "Updated to X" screen is shown at the next launch only when the update finished this recently.
const UPDATED_WINDOW: u64 = 30 * 60 * 1000;

// ---------- state ----------

#[derive(Clone)]
enum How {
    #[cfg(windows)]
    Fast(fast::Staged),
    /// The platform package (macOS .app.tar.gz, the Windows NSIS setup): verified again by the plugin's install().
    Package(PathBuf),
}

#[derive(Clone)]
struct Ready {
    version: String,
    notes: String,
    size: String,
    how: How,
}

#[derive(Clone, Copy, PartialEq)]
enum Retry {
    Check,
    Prepare,
    Apply,
}

struct Flow {
    /// What the window shows; re-sent whenever it loads.
    ui: Value,
    /// The version the background job is preparing.
    job: Option<String>,
    /// Install as soon as it is prepared (Install now was chosen).
    install: bool,
    applying: bool,
    ready: Option<Ready>,
    retry: Retry,
    /// Download percent for the tray (refreshed in 5 % steps).
    percent: Option<u8>,
    /// The swap this start counts (Windows): confirmed once the dashboard loads.
    unconfirmed: bool,
    /// When the install that started this version began (ms since the epoch), for the log.
    updated_at: Option<u64>,
}

static FLOW: Mutex<Flow> = parking_lot::const_mutex(Flow { ui: Value::Null, job: None, install: false, applying: false, ready: None, retry: Retry::Check, percent: None, unconfirmed: false, updated_at: None });
static CANCEL: AtomicBool = AtomicBool::new(false);

/// app_local_data/update.json: choices and markers that outlive a restart.
#[derive(Serialize, Deserialize, Default)]
struct Saved {
    /// Pre-channel installs stay on GitHub's stable-only /latest endpoint.
    #[serde(default)]
    beta: bool,
    /// The updater can open before the dashboard, including on the first launch after an install.
    #[serde(default)]
    theme: Option<WindowTheme>,
    /// Later on this version: no prompt and no notification until a newer one.
    #[serde(default)]
    later: Option<String>,
    /// Written just before an install, read by the next launch ("Updated to X", or the failure).
    #[serde(default)]
    installing: Option<Installing>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Installing {
    from: String,
    to: String,
    at: u64,
}

fn saved_file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("update.json"))
}

fn load(app: &AppHandle) -> Saved {
    saved_file(app).and_then(|f| fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn store(app: &AppHandle, change: impl FnOnce(&mut Saved)) {
    static WRITER: Mutex<()> = parking_lot::const_mutex(());
    let _guard = WRITER.lock();
    let Some(file) = saved_file(app) else { return };
    let mut saved = load(app);
    change(&mut saved);
    if let Some(dir) = file.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let tmp = file.with_extension("tmp");
    if fs::write(&tmp, serde_json::to_vec_pretty(&saved).unwrap_or_default()).is_ok() {
        let _ = fs::rename(tmp, file);
    }
}

/// Milliseconds since the epoch.
fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn current(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

/// app_log/updater.log: every check, phase and timing, for support and for measuring updates.
pub fn log(app: &AppHandle, line: impl AsRef<str>) {
    let Ok(dir) = app.path().app_log_dir() else { return };
    let _ = fs::create_dir_all(&dir);
    let file = dir.join("updater.log");
    if fs::metadata(&file).is_ok_and(|m| m.len() > 1_000_000) {
        let _ = fs::rename(&file, dir.join("updater.old.log"));
    }
    if let Ok(mut out) = fs::OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(out, "{} UTC [{}] {}", utc_now(), current(app), line.as_ref());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_defaults_to_stable_and_only_offers_published_manifests() {
        let old: Saved = serde_json::from_str(r#"{"later":"1.2.0"}"#).unwrap();
        assert!(!old.beta);
        let releases = vec![
            json!({"tag_name":"v2.0.9", "draft":false, "assets":[{"name":"latest.json"}]}),
            json!({"tag_name":"v2.1.0", "draft":true, "assets":[{"name":"latest.json"}]}),
            json!({"tag_name":"v2.0.11", "draft":false, "assets":[]}),
            json!({"tag_name":"v2.0.10", "draft":false, "prerelease":true, "assets":[{"name":"latest.json"}]}),
        ];
        assert_eq!(newest_release(&releases).unwrap().to_string(), "2.0.10");
        assert_eq!(newest_release(&releases[1..3]), None);
    }

    // A file signed with a throwaway key by `tauri signer sign --app-version 1.2.3`, as release.yml signs the archives.
    const PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRGQjJDM0FENjcxREQ4OEEKUldTSzJCMW5yY095VDRxWVpPRVZ2NXUvWGlYQnp4WG0zbklRdXF5Qmg1TUZBbFpHbmdkL2FsbGMK";
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTSzJCMW5yY095VDVwMXNLTmxTcVpPaGdOS2xVdWdJTlQyQ0RycTQ2NHZnN1A4eXdsd2lVWjkySTdBRXg5dlR1Tzk1MVpVcUJ5cnlTTG9VaFN3Si9ocFVMWlFJeU1hNEFrPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk0OTYzMTQ5CWZpbGU6b21wLWNvbnRyb2wtcm9vbV8xLjIuM194NjQtYXBwLnRhci5icgl2ZXJzaW9uOjEuMi4zCkVZZkJNUWR1dDJ5MnVETTJpbWpmb05mQlZLNUp3ekx2YUJSS0VjSXY5ZEpqZHpDRmlGd1RINzlFKzhSY0MyTmxrdU5KNmpXcE5YWW1hL0Z2USt4Q0FBPT0K";
    const SIGNED: &[u8] = b"OMP fast update fixture\n";
    const NAME: &str = "omp-control-room_1.2.3_x64-app.tar.br";

    fn fixture(content: &[u8]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("omp-verify-{}-{}", std::process::id(), now()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(NAME);
        fs::write(&file, content).unwrap();
        file
    }

    fn artifact(file: &str, signed_name: bool) -> Artifact {
        Artifact { url: Url::parse("http://127.0.0.1/x").unwrap(), signature: SIGNATURE.into(), size: None, file: file.into(), signed_name }
    }

    fn check(content: &[u8], art: &Artifact, version: &str) -> Result<(), Failure> {
        let key = minisign_verify::PublicKey::decode(&b64_text(PUBKEY).unwrap()).unwrap();
        let file = fixture(content);
        let result = verify(&key, &file, art, version, &mut |_, _| {});
        let _ = fs::remove_dir_all(file.parent().unwrap());
        result
    }

    #[test]
    fn a_signed_archive_passes_only_under_its_own_name_and_version() {
        assert!(check(SIGNED, &artifact(NAME, true), "1.2.3").is_ok());
        let mut changed = SIGNED.to_vec();
        changed[0] ^= 1;
        assert!(matches!(check(&changed, &artifact(NAME, true), "1.2.3"), Err(Failure::Signature(_))), "a changed byte");
        assert!(matches!(check(SIGNED, &artifact(NAME, true), "1.2.4"), Err(Failure::Signature(_))), "offered as another version");
        let runtime = "omp-control-room_runtime-00ff_x64.tar.br";
        assert!(matches!(check(SIGNED, &artifact(runtime, true), "1.2.3"), Err(Failure::Signature(_))), "offered as another archive");
        // Packages (the installer, the .app.tar.gz) are saved under another name; their version still has to match.
        assert!(check(SIGNED, &artifact("1.2.3-setup.exe", false), "1.2.3").is_ok());
        assert!(matches!(check(SIGNED, &artifact("1.2.4-setup.exe", false), "1.2.4"), Err(Failure::Signature(_))));
    }

    fn fetch(url: &str) -> Failure {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).build().unwrap();
        let error = tauri::async_runtime::block_on(async { client.get(url).send().await }).expect_err("the request should fail");
        Failure::network(chain(&error))
    }

    #[test]
    fn network_errors_tell_offline_from_an_unreachable_server() {
        // .invalid never resolves (RFC 2606): what a machine without network sees for any host.
        assert!(matches!(fetch("http://omp-update.invalid/latest.json"), Failure::Offline(_)));
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert!(matches!(fetch(&format!("http://127.0.0.1:{port}/latest.json")), Failure::Unreachable(_)), "nothing listens there");
    }
}

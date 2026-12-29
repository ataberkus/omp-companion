//! Downloading and verifying: which files an update needs, resuming them, and their signatures.

use super::*;

pub(super) struct Artifact {
    pub(super) url: Url,
    pub(super) signature: String,
    pub(super) size: Option<u64>,
    /// The local file name, which is also the name the signature was made for (fast archives).
    pub(super) file: String,
    pub(super) signed_name: bool,
}

pub(super) struct Plan {
    pub(super) artifacts: Vec<Artifact>,
    /// Windows fast update: the runtime stamp when the runtime comes along.
    #[cfg(windows)]
    pub(super) fast: Option<Option<String>>,
}

pub(super) fn install_dir() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(|d| dunce::simplified(d).to_path_buf())
}

pub(super) fn exe_name() -> String {
    std::env::current_exe().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())).unwrap_or_else(|| "omp-control-room.exe".into())
}

pub(super) fn download_dir(app: &AppHandle) -> Result<PathBuf, Failure> {
    #[cfg(windows)]
    {
        let _ = app;
        install_dir().map(|d| fast::paths(&d).download).ok_or_else(|| Failure::Other("the install folder is unknown".into()))
    }
    #[cfg(not(windows))]
    {
        app.path().app_cache_dir().map(|d| d.join("updates")).map_err(|e| Failure::Other(e.to_string()))
    }
}

pub(super) fn plan(app: &AppHandle, update: &Update) -> Result<Plan, Failure> {
    #[cfg(windows)]
    {
        let install = install_dir().ok_or_else(|| Failure::Other("the install folder is unknown".into()))?;
        let failed = fast::failed(&install).is_some_and(|f| f.version == update.version);
        let entry = &update.raw_json["platforms"][FAST];
        if entry.is_object() && !failed {
            let artifact = |e: &Value, file: String| -> Result<Artifact, Failure> {
                let url = e["url"].as_str().and_then(|u| Url::parse(u).ok()).ok_or_else(|| Failure::Other("the update manifest lists no download".into()))?;
                let signature = e["signature"].as_str().ok_or_else(|| Failure::Other("the update manifest lists no signature".into()))?.to_owned();
                Ok(Artifact { url, signature, size: e["size"].as_u64(), file, signed_name: true })
            };
            let app_file = format!("omp-control-room_{}_x64-app.tar.br", update.version);
            let mut artifacts = vec![artifact(entry, app_file)?];
            let stamp = entry["runtime"]["stamp"].as_str().unwrap_or_default().to_owned();
            if stamp.is_empty() || !stamp.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(Failure::Other("the update manifest names no runtime".into()));
            }
            let runtime = (fast::installed_runtime(&install) != stamp).then_some(stamp.clone());
            if runtime.is_some() {
                artifacts.push(artifact(&entry["runtime"], format!("omp-control-room_runtime-{stamp}_x64.tar.br"))?);
            }
            return Ok(Plan { artifacts, fast: Some(runtime) });
        }
        if failed {
            log(app, format!("{} failed to start after a fast update before; using the installer", update.version));
        }
    }
    let name = update.download_url.path_segments().and_then(|mut s| s.next_back().map(str::to_owned)).filter(|n| !n.is_empty()).unwrap_or_else(|| "package".into());
    let size = probe_size(app, &update.download_url);
    Ok(Plan {
        artifacts: vec![Artifact { url: update.download_url.clone(), signature: update.signature.clone(), size, file: format!("{}-{name}", update.version), signed_name: false }],
        #[cfg(windows)]
        fast: None,
    })
}

pub(super) fn size_text(plan: &Plan) -> String {
    let Some(total) = plan.artifacts.iter().map(|a| a.size).sum::<Option<u64>>() else { return String::new() };
    #[cfg(windows)]
    if let Some(runtime) = &plan.fast {
        return if runtime.is_some() { format!("Update: {} (includes a new OMP runtime)", mb(total)) } else { format!("Small update: {}", mb(total)) };
    }
    format!("Download: {}", mb(total))
}

pub(super) fn mb(bytes: u64) -> String {
    let mb = bytes as f64 / 1_048_576.0;
    if mb < 10.0 {
        format!("{mb:.1} MB")
    } else {
        format!("{mb:.0} MB")
    }
}

pub(super) fn client(app: &AppHandle) -> Result<reqwest::Client, Failure> {
    // The plugin installs the same provider for its check; whichever runs first wins, the other call is a no-op.
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .user_agent(format!("omp-control-room/{}", current(app)))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| Failure::Other(e.to_string()))
}

pub(super) fn probe_size(app: &AppHandle, url: &Url) -> Option<u64> {
    let client = client(app).ok()?;
    // The request is built inside the runtime: its timeout needs Tokio's timer.
    let reply = tauri::async_runtime::block_on(async { client.head(url.clone()).timeout(Duration::from_secs(20)).send().await }).ok()?;
    // The header: content_length() is the size of the (empty) body of a HEAD reply.
    let length = reply.headers().get(reqwest::header::CONTENT_LENGTH)?.to_str().ok()?.parse::<u64>().ok();
    reply.status().is_success().then_some(length).flatten().filter(|n| *n > 0)
}

/// Bytes per second over the last few seconds, and the time left.
pub(super) struct Meter {
    pub(super) samples: VecDeque<(Instant, u64)>,
}

impl Meter {
    pub(super) fn new() -> Self {
        Meter { samples: VecDeque::new() }
    }

    pub(super) fn tick(&mut self, done: u64) -> f64 {
        let now = Instant::now();
        self.samples.push_back((now, done));
        while self.samples.len() > 2 && now.duration_since(self.samples[0].0) > Duration::from_secs(5) {
            self.samples.pop_front();
        }
        let (t0, d0) = self.samples[0];
        let secs = now.duration_since(t0).as_secs_f64();
        if secs < 0.3 {
            0.0
        } else {
            done.saturating_sub(d0) as f64 / secs
        }
    }
}

pub(super) fn download_detail(done: u64, total: Option<u64>, speed: f64) -> String {
    let mut parts = vec![match total {
        Some(t) => format!("{} of {}", mb(done), mb(t)),
        None => mb(done),
    }];
    if speed > 0.0 {
        parts.push(format!("{}/s", mb(speed as u64)));
        if let Some(t) = total {
            let left = (t.saturating_sub(done) as f64 / speed).ceil() as u64;
            parts.push(match left {
                0..=59 => format!("{left} s left"),
                60..=3599 => format!("{} min left", left.div_ceil(60)),
                _ => format!("{} h {} min left", left / 3600, left % 3600 / 60),
            });
        }
    }
    parts.join(" · ")
}

pub(super) enum Attempt {
    Done,
    /// Worth another try (network trouble, server busy); true when data arrived.
    Retry(String, bool),
    Fail(Failure),
}

pub(super) async fn attempt(client: &reqwest::Client, art: &Artifact, part: &Path, total: &mut Option<u64>, on: &mut dyn FnMut(u64, Option<u64>)) -> Attempt {
    let mut have = fs::metadata(part).map_or(0, |m| m.len());
    let mut request = client.get(art.url.clone());
    if have > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let response = match request.send().await {
        Ok(r) => r,
        Err(e) => return Attempt::Retry(chain(&e), false),
    };
    let status = response.status();
    let append = match status.as_u16() {
        206 => true,
        200 => {
            have = 0;
            false
        }
        416 if total.is_some_and(|t| t == have) => return Attempt::Done,
        416 => {
            let _ = fs::remove_file(part);
            return Attempt::Retry("the partial download did not match the file on the server".into(), false);
        }
        429 | 500..=599 => return Attempt::Retry(format!("the server answered {status}"), false),
        _ => return Attempt::Fail(Failure::Unreachable(format!("{} answered {status}", art.url))),
    };
    if let Some(len) = response.content_length() {
        *total = Some(have + len);
    }
    if let (Some(expected), Some(t)) = (art.size, *total) {
        if expected != t {
            let _ = fs::remove_file(part);
            return Attempt::Fail(Failure::Partial(format!("the server has {t} bytes, the manifest says {expected}")));
        }
    }
    let file = fs::OpenOptions::new().create(true).write(true).append(append).truncate(!append).open(part);
    let mut file = match file {
        Ok(f) => io::BufWriter::with_capacity(1 << 20, f),
        Err(e) => return Attempt::Fail(Failure::io(e)),
    };
    let mut stream = response.bytes_stream();
    let mut got = false;
    on(have, *total);
    while let Some(chunk) = stream.next().await {
        if CANCEL.load(Ordering::SeqCst) {
            let _ = file.flush();
            return Attempt::Fail(Failure::Cancelled);
        }
        let chunk = match chunk {
            Ok(c) => c,
            Err(e) => {
                let _ = file.flush();
                return Attempt::Retry(chain(&e), got);
            }
        };
        if let Err(e) = file.write_all(&chunk) {
            return Attempt::Fail(Failure::io(e));
        }
        got = true;
        have += chunk.len() as u64;
        on(have, *total);
    }
    if let Err(e) = file.flush() {
        return Attempt::Fail(Failure::io(e));
    }
    match *total {
        Some(t) if have < t => Attempt::Retry("the connection ended early".into(), got),
        _ => Attempt::Done,
    }
}

/// Downloads one artifact into `dir`, resuming a `.part` left by an earlier run (Range), with retries and backoff.
pub(super) fn download(app: &AppHandle, client: &reqwest::Client, art: &Artifact, dir: &Path, on: &mut dyn FnMut(u64, Option<u64>)) -> Result<PathBuf, Failure> {
    let done = dir.join(&art.file);
    if let Ok(meta) = fs::metadata(&done) {
        if art.size.is_none_or(|s| s == meta.len()) {
            on(meta.len(), Some(meta.len()));
            return Ok(done);
        }
        let _ = fs::remove_file(&done);
    }
    let part = dir.join(format!("{}.part", art.file));
    let mut total = art.size;
    let mut tries = 0;
    let mut delay = Duration::from_secs(1);
    loop {
        if CANCEL.load(Ordering::SeqCst) {
            return Err(Failure::Cancelled);
        }
        match tauri::async_runtime::block_on(attempt(client, art, &part, &mut total, on)) {
            Attempt::Done => break,
            Attempt::Fail(f) => return Err(f),
            Attempt::Retry(reason, got) => {
                if got {
                    tries = 0;
                    delay = Duration::from_secs(1);
                }
                tries += 1;
                log(app, format!("download {} retry {tries}: {reason}", art.file));
                if tries >= ATTEMPTS {
                    return Err(Failure::network(reason));
                }
                let until = Instant::now() + delay;
                while Instant::now() < until {
                    if CANCEL.load(Ordering::SeqCst) {
                        return Err(Failure::Cancelled);
                    }
                    thread::sleep(Duration::from_millis(200));
                }
                delay = (delay * 2).min(Duration::from_secs(30));
            }
        }
    }
    fs::rename(&part, &done).map_err(Failure::io)?;
    Ok(done)
}

pub(super) fn pubkey(app: &AppHandle) -> Result<minisign_verify::PublicKey, Failure> {
    let encoded = app.config().plugins.0.get("updater").and_then(|u| u["pubkey"].as_str()).ok_or_else(|| Failure::Other("no update public key is configured".into()))?;
    let text = b64_text(encoded)?;
    minisign_verify::PublicKey::decode(&text).map_err(|e| Failure::Other(format!("the update public key: {e}")))
}

pub(super) fn b64_text(encoded: &str) -> Result<String, Failure> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(encoded.trim()).map_err(|e| Failure::Signature(e.to_string()))?;
    String::from_utf8(bytes).map_err(|e| Failure::Signature(e.to_string()))
}

/// Checks a downloaded file against its minisign signature while reading it once. The signature's trusted comment (signed
/// too) must name this version, and for the fast archives this file name, so a tampered manifest can neither pass off
/// an older release nor swap the app and runtime archives.
pub(super) fn verify(key: &minisign_verify::PublicKey, file: &Path, art: &Artifact, version: &str, on: &mut dyn FnMut(u64, u64)) -> Result<(), Failure> {
    let signature = minisign_verify::Signature::decode(&b64_text(&art.signature)?).map_err(|e| Failure::Signature(e.to_string()))?;
    let mut verifier = key.verify_stream(&signature).map_err(|e| Failure::Signature(e.to_string()))?;
    let mut input = fs::File::open(file).map_err(Failure::io)?;
    let total = input.metadata().map_or(0, |m| m.len());
    let mut buf = vec![0u8; 1 << 20];
    let mut done = 0u64;
    loop {
        if CANCEL.load(Ordering::SeqCst) {
            return Err(Failure::Cancelled);
        }
        let n = input.read(&mut buf).map_err(Failure::io)?;
        if n == 0 {
            break;
        }
        verifier.update(&buf[..n]);
        done += n as u64;
        on(done, total);
    }
    verifier.finalize().map_err(|e| Failure::Signature(e.to_string()))?;
    let comment = signature.trusted_comment();
    let field = |name: &str| comment.split('\t').find_map(|f| f.strip_prefix(name)).map(str::to_owned);
    let signed = field("version:");
    let same = signed.as_deref().is_some_and(|s| match (semver::Version::parse(s.trim_start_matches('v')), semver::Version::parse(version)) {
        (Ok(a), Ok(b)) => a == b,
        _ => s == version,
    });
    if !same {
        return Err(Failure::Signature(format!("signed for version {}, offered as {version}", signed.as_deref().unwrap_or("(none)"))));
    }
    if art.signed_name && field("file:").as_deref() != Some(art.file.as_str()) {
        return Err(Failure::Signature(format!("signed for {}, offered as {}", field("file:").unwrap_or_default(), art.file)));
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn free_space(dir: &Path) -> Option<u64> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = dir.as_os_str().to_string_lossy().encode_utf16().chain(Some(0)).collect();
    let mut free = 0u64;
    (unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) } != 0).then_some(free)
}

#[cfg(unix)]
pub(super) fn free_space(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    (unsafe { libc::statvfs(path.as_ptr(), &mut stat) } == 0).then(|| stat.f_bavail as u64 * stat.f_frsize as u64)
}

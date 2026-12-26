// Bundled Bun running desktop/host.mjs: line-delimited JSON over stdin/stdout.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use parking_lot::Mutex;
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const STDERR_TAIL: usize = 4000;
// Startup is given as long as it keeps moving: the host reports each stage ({"event":"progress"}, plus a heartbeat every
// few seconds), and any stderr output counts too. A cold disk right after Windows starts (Defender scanning a fresh Bun
// and its modules) is slow but moving; only a host that says nothing for STALL is stuck. The heartbeat is a timer in the
// host's event loop, so the host keeps work that holds the loop (importing OMP's SDK) until after ready (desktop/host.mjs).
// Before its first output nothing in Bun runs that could report: the first launch after a boot waits for the antivirus to
// scan bun.exe and the host's files, so the "launch" stage has FIRST_OUTPUT, as long as the process is still there.
// HARD_CAP bounds the whole start.
const STALL: Duration = Duration::from_secs(30);
const FIRST_OUTPUT: Duration = Duration::from_secs(90);
const HARD_CAP: Duration = Duration::from_secs(180);
const POLL: Duration = Duration::from_millis(100);

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>;

/// The answer to a request from the companion (`{"req":N,"what":…}` on stdout): `{"res":N,…}` written to its stdin.
/// A handler that does slow work moves this to another thread and replies there.
pub type Reply = Box<dyn FnOnce(Value) + Send>;

pub struct Host {
    child: Mutex<Child>,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Pending,
    next_id: AtomicU64,
    tree: Tree,
}

// Bun and every process it starts, however deep. Killing Bun alone (or Bun exiting after quit) left the rest running:
// processes that OMP's tools and MCP servers start through cmd or .cmd shims, terminals opened with `start`. libuv ends
// Bun's direct children with it, but lets their own children leave its job. On Windows those inherit Bun's listening socket,
// so the next launch found port 4545 taken by a process whose owner had exited and refused to start ("already running").
// Windows: a job object that allows no breakaway, so those grandchildren stay in it. Its last handle closing (the app
// exiting, even by a crash) ends every process in it. Bun is assigned right after it starts, before it has loaded anything.
#[cfg(windows)]
struct Tree(windows_sys::Win32::Foundation::HANDLE);
// Unix: Bun leads its own process group, which its children join unless they start their own session.
#[cfg(unix)]
struct Tree(i32);

// The job handle is only passed to job APIs, which may be called from any thread.
#[cfg(windows)]
unsafe impl Send for Tree {}
#[cfg(windows)]
unsafe impl Sync for Tree {}

#[cfg(windows)]
impl Tree {
    fn new(child: &Child) -> Result<Tree, String> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return Err(format!("Could not create a job object for the companion: {}", std::io::Error::last_os_error()));
        }
        let tree = Tree(job);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
        let ok = unsafe {
            SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as *const _, size) != 0
                && AssignProcessToJobObject(job, child.as_raw_handle()) != 0
        };
        if !ok {
            return Err(format!("Could not put the companion in a job object: {}", std::io::Error::last_os_error()));
        }
        Ok(tree)
    }

    fn end(&self) {
        unsafe { windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1) };
    }
}

#[cfg(windows)]
impl Drop for Tree {
    fn drop(&mut self) {
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
    }
}

#[cfg(unix)]
impl Tree {
    fn new(child: &Child) -> Result<Tree, String> {
        Ok(Tree(child.id() as i32))
    }

    fn end(&self) {
        unsafe { libc::kill(-self.0, libc::SIGKILL) };
    }
}

pub struct Ready {
    pub port: u16,
    pub token: String,
    /// Network access ("Allow phones on my network") as the host restored it from the last launch.
    pub lan: bool,
    /// Screen sharing ("Allow screen sharing and control") as the host restored it from the last launch.
    pub screen: bool,
    /// How long each startup stage took, for startup.log: "first output 420 ms, modules 1830 ms, …, ready 2950 ms".
    pub timings: String,
}

/// Why a companion did not start, with what the startup window and the logs show about it.
pub struct StartError {
    pub message: String,
    /// The stage it was in (a host stage id such as "sessions", or "launch" before Bun said anything).
    pub stage: String,
    /// The end of its stderr.
    pub tail: String,
    /// The stage timings it got through, as in Ready::timings.
    pub timings: String,
    /// Stopped on purpose (Quit while starting): not an error to show.
    pub aborted: bool,
}

impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message.trim())?;
        if !self.stage.is_empty() {
            write!(f, "\n\nStage: {}", self.stage)?;
        }
        if !self.timings.is_empty() {
            write!(f, "\nTimings: {}", self.timings)?;
        }
        if !self.tail.trim().is_empty() && !self.message.contains(self.tail.trim()) {
            write!(f, "\n\n{}", self.tail.trim())?;
        }
        Ok(())
    }
}

impl From<String> for StartError {
    fn from(message: String) -> Self {
        StartError { message, stage: String::new(), tail: String::new(), timings: String::new(), aborted: false }
    }
}

// What the startup wait watches: the last sign of life, the stage, and when each stage began.
struct Watch {
    started: Instant,
    alive: Instant,
    stage: String,
    first_output: Option<Duration>,
    timings: Vec<(String, u128)>,
}

impl Watch {
    fn alive(&mut self) {
        self.alive = Instant::now();
        if self.first_output.is_none() {
            self.first_output = Some(self.started.elapsed());
        }
    }

    fn summary(&self) -> String {
        let mut parts = Vec::new();
        if let Some(first) = self.first_output {
            parts.push(format!("first output {} ms", first.as_millis()));
        }
        parts.extend(self.timings.iter().map(|(stage, ms)| format!("{stage} {ms} ms")));
        parts.join(", ")
    }
}

fn tail(buf: &Mutex<String>) -> String {
    buf.lock().clone()
}

/// `restart_token` restarts a host after a crash or restart: it keeps the window's token and skips the `omp update` check (while still syncing a newer OMP SDK).
/// `version` is the app's own version, so the dashboard can tell that an update changed it. `autostart`: a login launch,
/// whose OMP update check waits for the network. `on_progress` gets each startup stage the host reports. `abort` set
/// while starting (Quit) stops the host and returns an aborted StartError.
#[allow(clippy::too_many_arguments)]
pub fn spawn(
    bun: &Path,
    script: &Path,
    version: &str,
    restart_token: Option<&str>,
    autostart: bool,
    abort: &AtomicBool,
    on_progress: impl Fn(&str) + Send + 'static,
    on_event: impl Fn(Value) + Send + 'static,
    on_request: impl Fn(Value, Reply) + Send + 'static,
    on_exit: impl FnOnce(String) + Send + 'static,
) -> Result<(Host, Ready), StartError> {
    let mut cmd = Command::new(bun);
    cmd.env("OMP_WEB_APP_VERSION", version);
    // Keep development sessions on the live source tree.
    if cfg!(debug_assertions) {
        cmd.env("OMP_WEB_DESKTOP_DEV", "1");
    } else {
        cmd.env_remove("OMP_WEB_DESKTOP_DEV");
    }
    if autostart {
        cmd.env("OMP_WEB_AUTOSTART", "1");
    }
    // `npm run desktop` (debug build) skips the token by default; release builds keep it unless the user opts out.
    if cfg!(debug_assertions) && std::env::var_os("OMP_WEB_NO_TOKEN").is_none() {
        cmd.env("OMP_WEB_NO_TOKEN", "1");
    }
    if let Some(token) = restart_token {
        cmd.env("OMP_WEB_DESKTOP_TOKEN", token).env("OMP_WEB_NO_CLI_UPDATE", "1");
    }
    cmd.arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // A GUI app has no console; without this flag Windows opens one for Bun.
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    #[cfg(unix)]
    cmd.process_group(0);
    let watch = Arc::new(Mutex::new(Watch { started: Instant::now(), alive: Instant::now(), stage: "launch".into(), first_output: None, timings: Vec::new() }));
    let mut child = cmd.spawn().map_err(|e| StartError { stage: "launch".into(), ..StartError::from(format!("Could not start the bundled Bun ({}): {e}", bun.display())) })?;
    let tree = match Tree::new(&child) {
        Ok(tree) => tree,
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(StartError { stage: "launch".into(), ..StartError::from(e) });
        }
    };
    let stdin = Arc::new(Mutex::new(child.stdin.take().unwrap()));
    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();

    let stderr_tail = Arc::new(Mutex::new(String::new()));
    let stderr_thread = {
        let stderr_tail = stderr_tail.clone();
        let watch = watch.clone();
        thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                watch.lock().alive();
                let mut buf = stderr_tail.lock();
                buf.push_str(&String::from_utf8_lossy(&chunk[..n]));
                if buf.len() > STDERR_TAIL {
                    let mut cut = buf.len() - STDERR_TAIL;
                    while !buf.is_char_boundary(cut) {
                        cut += 1;
                    }
                    buf.drain(..cut);
                }
            }
        })
    };

    let pending: Pending = Arc::default();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<Ready, String>>();
    {
        let pending = pending.clone();
        let stderr_tail = stderr_tail.clone();
        let reply_stdin = stdin.clone();
        let watch = watch.clone();
        thread::spawn(move || {
            let mut ready_tx = Some(ready_tx);
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if ready_tx.is_some() {
                    watch.lock().alive();
                }
                let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
                if msg["req"].is_u64() {
                    // The companion asking the shell for what only it can do (an app update; the session host, also while it is
                    // still starting). The handler replies from whatever thread it finishes on; a slow one must not hold this
                    // loop, which also reads quit replies.
                    let stdin = reply_stdin.clone();
                    on_request(msg, Box::new(move |reply: Value| {
                        let mut out = stdin.lock();
                        let _ = writeln!(&mut *out, "{reply}").and_then(|_| out.flush());
                    }));
                    continue;
                }
                if let Some(tx) = &ready_tx {
                    match msg["event"].as_str() {
                        // A new stage (or a heartbeat repeating the current one).
                        Some("progress") => {
                            let stage = msg["stage"].as_str().unwrap_or_default().to_owned();
                            let changed = {
                                let mut w = watch.lock();
                                let changed = !stage.is_empty() && stage != w.stage;
                                if changed {
                                    let ms = w.started.elapsed().as_millis();
                                    w.stage = stage.clone();
                                    w.timings.push((stage.clone(), ms));
                                }
                                changed
                            };
                            if changed {
                                on_progress(&stage);
                            }
                        }
                        Some("ready") => {
                            let port = msg["port"].as_u64().and_then(|p| u16::try_from(p).ok());
                            let token = msg["token"].as_str().map(str::to_owned);
                            let timings = {
                                let mut w = watch.lock();
                                let ms = w.started.elapsed().as_millis();
                                w.timings.push(("ready".into(), ms));
                                w.summary()
                            };
                            let _ = tx.send(match (port, token) {
                                (Some(port), Some(token)) => Ok(Ready { port, token, lan: msg["lan"].as_bool().unwrap_or(false), screen: msg["screen"].as_bool().unwrap_or(false), timings }),
                                _ => Err(format!("The companion sent an invalid ready message: {line}")),
                            });
                            ready_tx = None;
                        }
                        Some("fatal") => {
                            let _ = tx.send(Err(msg["message"].as_str().unwrap_or("The companion could not start.").to_owned()));
                            ready_tx = None;
                        }
                        _ => {}
                    }
                    continue;
                }
                if let Some(id) = msg["id"].as_u64() {
                    if let Some(tx) = pending.lock().remove(&id) {
                        let _ = tx.send(msg);
                    }
                } else if msg["event"].is_string() {
                    // Unsolicited events after ready (e.g. "attention").
                    on_event(msg);
                }
            }
            // stdout closed: the process is gone. Give stderr a moment to drain so the tail explains why.
            let deadline = Instant::now() + Duration::from_millis(500);
            while !stderr_thread.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(20));
            }
            pending.lock().clear();
            match ready_tx {
                Some(tx) => {
                    let _ = tx.send(Err(format!("The companion stopped before it was ready.\n\n{}", tail(&stderr_tail))));
                }
                None => on_exit(tail(&stderr_tail)),
            }
        });
    }

    let host = Host { child: Mutex::new(child), stdin, pending, next_id: AtomicU64::new(1), tree };
    let fail = |message: String, aborted: bool| {
        let w = watch.lock();
        let mut tail = tail(&stderr_tail);
        if message.contains(tail.trim()) {
            tail.clear();
        }
        StartError { message, stage: w.stage.clone(), tail, timings: w.summary(), aborted }
    };
    loop {
        match ready_rx.recv_timeout(POLL) {
            Ok(Ok(ready)) => return Ok((host, ready)),
            Ok(Err(e)) => {
                host.wait_exit(Duration::from_secs(5));
                return Err(fail(e, false));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                host.wait_exit(Duration::ZERO);
                return Err(fail("The companion stopped before it was ready.".into(), false));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if abort.load(Ordering::SeqCst) {
            // Nothing is running yet that a quit could lose; the host exits at once when asked, or is ended.
            host.send_quit();
            host.wait_exit(Duration::from_secs(5));
            return Err(fail("Startup was cancelled.".into(), true));
        }
        let (idle, total, stage, in_stage, silent_start) = {
            let w = watch.lock();
            let in_stage = w.timings.last().map_or(w.started.elapsed(), |(_, ms)| w.started.elapsed().saturating_sub(Duration::from_millis(*ms as u64)));
            (w.alive.elapsed(), w.started.elapsed(), w.stage.clone(), in_stage, w.first_output.is_none())
        };
        let stall = if silent_start { FIRST_OUTPUT } else { STALL };
        if idle >= stall || total >= HARD_CAP {
            host.wait_exit(Duration::ZERO);
            let message = if idle >= stall && silent_start {
                format!("The companion's runtime (Bun) printed nothing for {} seconds after it was started. Right after the computer starts, an antivirus scan can hold it up; Retry usually works once that is done.", idle.as_secs())
            } else if idle >= stall {
                format!("The companion stopped making progress: nothing happened for {} seconds while it was at the \"{stage}\" stage ({} s into that stage).", idle.as_secs(), in_stage.as_secs())
            } else {
                format!("The companion was still starting after {} seconds (at the \"{stage}\" stage, {} s into it).", total.as_secs(), in_stage.as_secs())
            };
            // A moment for the killed process's last stderr to arrive.
            thread::sleep(Duration::from_millis(200));
            return Err(fail(message, false));
        }
    }
}

/// Starts the session host (companion/session-host-main.mjs): the process that keeps sessions running while the companion
/// restarts. It is started here because it must not be in Bun's `Tree`, and with a hidden console, which the commands its
/// agents run share instead of opening windows. It ends itself on the companion's request (Quit), or when no
/// companion has come for a while.
pub fn spawn_session_host(bun: &Path, script: &Path, msg: &Value) -> Result<(), String> {
    let field = |name: &str| msg[name].as_str().ok_or_else(|| format!("The request has no {name}."));
    let log = std::fs::OpenOptions::new().create(true).append(true).open(field("logFile")?).map_err(|e| format!("Could not open the session host's log: {e}"))?;
    let err = log.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(bun);
    cmd.arg(script).env("OMP_SESSION_HOST", field("config")?).current_dir(field("dataDir")?);
    cmd.stdin(Stdio::null()).stdout(log).stderr(err);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.spawn().map(|_| ()).map_err(|e| format!("Could not start the session host: {e}"))
}

impl Host {
    fn write(&self, msg: &Value) -> Result<(), String> {
        let mut stdin = self.stdin.lock();
        writeln!(&mut *stdin, "{msg}").and_then(|_| stdin.flush()).map_err(|_| "The companion is not running.".to_owned())
    }

    pub fn request(&self, mut msg: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        msg["id"] = json!(id);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().insert(id, tx);
        if let Err(e) = self.write(&msg) {
            self.pending.lock().remove(&id);
            return Err(e);
        }
        let reply = match rx.recv_timeout(timeout) {
            Ok(reply) => reply,
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("The companion is not running.".into()),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.pending.lock().remove(&id);
                return Err("The companion did not answer.".into());
            }
        };
        if reply["ok"].as_bool() == Some(true) {
            Ok(reply)
        } else {
            Err(reply["error"].as_str().unwrap_or("The companion reported an error.").to_owned())
        }
    }

    /// Fire-and-forget quit for shutdown paths that cannot wait for the answer.
    pub fn send_quit(&self) {
        let _ = self.write(&json!({ "id": 0, "cmd": "quit" }));
    }

    /// The process has not exited yet (it may still be stuck).
    pub fn running(&self) -> bool {
        matches!(self.child.lock().try_wait(), Ok(None))
    }

    /// Waits for the process to exit; kills it once `timeout` passes. Either way, then ends every process it started.
    pub fn wait_exit(&self, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        let mut child = self.child.lock();
        loop {
            match child.try_wait() {
                Ok(Some(_)) | Err(_) => break,
                Ok(None) if Instant::now() >= deadline => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                Ok(None) => thread::sleep(Duration::from_millis(100)),
            }
        }
        self.tree.end();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The real program is Bun; cargo itself stands in for it with a script-shaped argument, as any program would do here:
    // what matters is that a request missing a field starts nothing and that the output reaches the named log.
    #[test]
    fn session_host_starts_with_its_log_and_refuses_an_incomplete_request() {
        let dir = std::env::temp_dir().join(format!("omp-session-host-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let log = dir.join("host.log");
        let program = Path::new(env!("CARGO"));
        assert!(spawn_session_host(program, Path::new("--version"), &json!({ "logFile": log, "dataDir": dir })).is_err());
        spawn_session_host(program, Path::new("--version"), &json!({ "logFile": log, "dataDir": dir, "config": "{}" })).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !std::fs::read_to_string(&log).unwrap_or_default().contains("cargo") {
            assert!(Instant::now() < deadline, "its output did not reach the log");
            thread::sleep(Duration::from_millis(50));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

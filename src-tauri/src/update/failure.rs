//! What can go wrong in an update, in words the user can act on.

use super::*;

#[derive(Clone, Debug)]
pub enum Failure {
    Offline(String),
    Unreachable(String),
    Signature(String),
    DiskFull(String),
    Locked(String),
    Partial(String),
    Cancelled,
    Other(String),
}

impl Failure {
    pub(super) fn kind(&self) -> &'static str {
        match self {
            Failure::Offline(_) => "offline",
            Failure::Unreachable(_) => "unreachable",
            Failure::Signature(_) => "signature",
            Failure::DiskFull(_) => "disk",
            Failure::Locked(_) => "locked",
            Failure::Partial(_) => "partial",
            Failure::Cancelled => "cancelled",
            Failure::Other(_) => "other",
        }
    }

    pub(super) fn title(&self) -> &'static str {
        match self {
            Failure::Offline(_) => "You seem to be offline",
            Failure::Unreachable(_) => "The update server could not be reached",
            Failure::Signature(_) => "The update's signature did not match",
            Failure::DiskFull(_) => "Not enough disk space",
            Failure::Locked(_) => "Some files are in use",
            Failure::Partial(_) => "The update was incomplete",
            Failure::Cancelled => "Update cancelled",
            Failure::Other(_) => "The update did not work",
        }
    }

    pub(super) fn advice(&self) -> &'static str {
        match self {
            Failure::Offline(_) => "Check your internet connection, then try again.",
            Failure::Unreachable(_) => "GitHub may be busy or blocked on this network. Try again in a moment.",
            Failure::Signature(_) => "Nothing was installed. The download was deleted; trying again downloads it fresh.",
            Failure::DiskFull(_) => "Free some space on the drive OMP Control Room is installed on, then try again.",
            Failure::Locked(_) => "Another program (often an antivirus scan) is holding files of the app. Nothing was changed; try again in a moment.",
            Failure::Partial(_) => "Nothing was changed. Trying again downloads the missing parts.",
            Failure::Cancelled => "",
            Failure::Other(_) => "Nothing was changed; this version keeps running.",
        }
    }

    pub(super) fn detail(&self) -> String {
        match self {
            Failure::Offline(d) | Failure::Unreachable(d) | Failure::Signature(d) | Failure::DiskFull(d) | Failure::Locked(d) | Failure::Partial(d) | Failure::Other(d) => d.clone(),
            Failure::Cancelled => String::new(),
        }
    }

    pub(super) fn io(e: io::Error) -> Self {
        let text = e.to_string();
        #[cfg(windows)]
        {
            if fast::is_disk_full(&e) {
                return Failure::DiskFull(text);
            }
            if fast::is_locked(&e) {
                return Failure::Locked(text);
            }
        }
        #[cfg(unix)]
        if e.raw_os_error() == Some(libc::ENOSPC) {
            return Failure::DiskFull(text);
        }
        match e.kind() {
            io::ErrorKind::Interrupted => Failure::Cancelled,
            io::ErrorKind::StorageFull => Failure::DiskFull(text),
            io::ErrorKind::UnexpectedEof | io::ErrorKind::InvalidData => Failure::Partial(text),
            _ => Failure::Other(text),
        }
    }

    /// From the message of a reqwest or updater-plugin error (with its causes: see `chain`).
    pub(super) fn network(text: String) -> Self {
        let lower = text.to_lowercase();
        let offline = ["dns error", "failed to lookup", "no such host", "nodename nor servname", "getaddrinfo", "os error 11001", "network is unreachable", "os error 10051", "os error 10065"];
        if offline.iter().any(|p| lower.contains(p)) {
            Failure::Offline(text)
        } else {
            Failure::Unreachable(text)
        }
    }
}

/// An error with its causes: reqwest's own message never says why ("error sending request for url …"); the reason
/// (a DNS failure, a refused connection) is in its sources.
pub(super) fn chain(error: &dyn std::error::Error) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let more = cause.to_string();
        if !text.contains(&more) {
            text = format!("{text}: {more}");
        }
        source = cause.source();
    }
    text
}

//! Start with Windows / Open at Login: one login entry that starts the app hidden in the tray (\`--autostart\`).
//! The entry itself is the saved choice, so the tray always shows what Windows or macOS will actually do.
//! Windows: HKCU\Software\Microsoft\Windows\CurrentVersion\Run, value "OMP Control Room" = "<exe>" --autostart. Task
//! Manager's Startup tab turns an entry off without removing it (Explorer\StartupApproved\Run, an odd first byte); such an
//! entry shows unchecked, and checking it clears that flag. The uninstaller deletes the value (installer-hooks.nsh).
//! macOS: ~/Library/LaunchAgents/dev.omp.control-room.plist with RunAtLoad, run by launchd at the next login.
//! An update or a reinstall to another folder leaves the entry pointing at the old exe: repair() rewrites it at launch.

/// The argument the login entry starts the app with: hidden in the tray, the dashboard ready behind it.
pub const ARG: &str = "--autostart";

#[cfg(target_os = "macos")]
pub const LABEL: &str = "Open at Login";
#[cfg(not(target_os = "macos"))]
pub const LABEL: &str = "Start with Windows";

fn exe() -> Result<std::path::PathBuf, String> {
    std::env::current_exe().map(|p| dunce::simplified(&p).to_path_buf()).map_err(|e| format!("Could not find the app's own executable: {e}"))
}

#[cfg(windows)]
mod imp {
    use super::{exe, ARG};
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_NOEXPAND, RRF_RT_REG_BINARY, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const NAME: &str = "OMP Control Room";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    fn os_error(code: u32) -> String {
        std::io::Error::from_raw_os_error(code as i32).to_string()
    }

    /// The value's bytes, None when it does not exist (or cannot be read).
    fn read(key: &str, flags: u32) -> Option<Vec<u8>> {
        let (key, name) = (wide(key), wide(NAME));
        let mut size = 0u32;
        let status = unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), flags, std::ptr::null_mut(), std::ptr::null_mut(), &mut size) };
        if status != ERROR_SUCCESS {
            return None;
        }
        // Grows between the two calls only when something rewrites it meanwhile; one retry with room to spare.
        let mut buf = vec![0u8; size as usize + 64];
        let mut size = buf.len() as u32;
        let status = unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), flags, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut size) };
        if status != ERROR_SUCCESS {
            return None;
        }
        buf.truncate(size as usize);
        Some(buf)
    }

    /// The Run value as text; None when missing, of another type or empty.
    fn command() -> Option<String> {
        let bytes = read(RUN, RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND)?;
        let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|&u| u != 0).collect();
        Some(String::from_utf16_lossy(&units)).filter(|s| !s.trim().is_empty())
    }

    /// The executable a Run command starts: the quoted path, or an unquoted one up to ".exe".
    fn program(command: &str) -> Option<String> {
        let command = command.trim();
        let path = match command.strip_prefix('"') {
            Some(rest) => rest.split_once('"')?.0.to_owned(),
            None => {
                let end = command.to_ascii_lowercase().find(".exe")? + 4;
                command[..end].to_owned()
            }
        };
        Some(path).filter(|p| !p.trim().is_empty())
    }

    // Task Manager → Startup → Disable writes an odd first byte here; an even one (or no value) means enabled.
    fn disabled_in_task_manager() -> bool {
        read(APPROVED, RRF_RT_REG_BINARY).and_then(|b| b.first().copied()).is_some_and(|b| b & 1 == 1)
    }

    fn delete(key: &str) -> Result<(), String> {
        let (key, name) = (wide(key), wide(NAME));
        match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()) } {
            ERROR_SUCCESS | ERROR_FILE_NOT_FOUND => Ok(()),
            code => Err(os_error(code)),
        }
    }

    fn write() -> Result<(), String> {
        let exe = exe()?;
        let data = wide(&format!("\"{}\" {ARG}", exe.display()));
        let (key, name) = (wide(RUN), wide(NAME));
        let size = (data.len() * 2) as u32;
        match unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), REG_SZ, data.as_ptr().cast(), size) } {
            ERROR_SUCCESS => Ok(()),
            code => Err(os_error(code)),
        }
    }

    pub fn is_enabled() -> bool {
        command().is_some_and(|c| program(&c).is_some()) && !disabled_in_task_manager()
    }

    pub fn set(on: bool) -> Result<(), String> {
        if on {
            write()?;
            // Clears Task Manager's "Disabled": a missing StartupApproved value means enabled.
            delete(APPROVED)
        } else {
            delete(RUN)?;
            let _ = delete(APPROVED);
            Ok(())
        }
    }

    pub fn repair() -> Result<bool, String> {
        let Some(command) = command() else { return Ok(false) };
        let Some(program) = program(&command) else { return Ok(false) };
        let exe = exe()?;
        let same = program.eq_ignore_ascii_case(&exe.display().to_string());
        if same && command.split_whitespace().any(|a| a == ARG) {
            return Ok(false);
        }
        // Rewritten in place: Task Manager's on/off (keyed by the value's name) stays as the user left it.
        write().map(|()| true)
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::{exe, ARG};
    use std::path::PathBuf;

    const IDENTIFIER: &str = "dev.omp.control-room";

    fn plist() -> Result<PathBuf, String> {
        let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
        Ok(PathBuf::from(home).join("Library/LaunchAgents").join(format!("{IDENTIFIER}.plist")))
    }

    fn escape(s: &str) -> String {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
    }

    fn unescape(s: &str) -> String {
        s.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    }

    /// The first ProgramArguments entry of the agent's plist.
    fn program(text: &str) -> Option<String> {
        let rest = &text[text.find("<key>ProgramArguments</key>")?..];
        let start = rest.find("<string>")? + "<string>".len();
        let end = rest[start..].find("</string>")? + start;
        Some(unescape(rest[start..end].trim())).filter(|p| !p.is_empty())
    }

    fn write() -> Result<(), String> {
        let file = plist()?;
        let exe = exe()?;
        let text = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\t<key>Label</key>\n\t<string>{IDENTIFIER}</string>\n\t<key>ProgramArguments</key>\n\t<array>\n\t\t<string>{}</string>\n\t\t<string>{ARG}</string>\n\t</array>\n\t<key>RunAtLoad</key>\n\t<true/>\n\t<key>LimitLoadToSessionType</key>\n\t<string>Aqua</string>\n\t<key>ProcessType</key>\n\t<string>Interactive</string>\n</dict>\n</plist>\n",
            escape(&exe.display().to_string())
        );
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        }
        std::fs::write(&file, text).map_err(|e| format!("{}: {e}", file.display()))
    }

    pub fn is_enabled() -> bool {
        plist().ok().and_then(|f| std::fs::read_to_string(f).ok()).is_some_and(|t| program(&t).is_some())
    }

    pub fn set(on: bool) -> Result<(), String> {
        if on {
            return write();
        }
        let file = plist()?;
        match std::fs::remove_file(&file) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("{}: {e}", file.display())),
        }
    }

    pub fn repair() -> Result<bool, String> {
        let Some(text) = plist().ok().and_then(|f| std::fs::read_to_string(f).ok()) else { return Ok(false) };
        let Some(program) = program(&text) else { return Ok(false) };
        if program == exe()?.display().to_string() && text.contains(ARG) {
            return Ok(false);
        }
        write().map(|()| true)
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    pub fn is_enabled() -> bool {
        false
    }
    pub fn set(_on: bool) -> Result<(), String> {
        Err("Starting at login is not supported on this system.".into())
    }
    pub fn repair() -> Result<bool, String> {
        Ok(false)
    }
}

/// Whether the app starts at login, read from the entry itself (and Task Manager's switch on Windows).
pub fn is_enabled() -> bool {
    imp::is_enabled()
}

/// Turns the login entry on or off. Err: what failed; the caller re-reads is_enabled() for the real state.
pub fn set(on: bool) -> Result<(), String> {
    imp::set(on)
}

/// Points an existing entry at this executable again after an update or a reinstall elsewhere. Ok(true): rewritten.
/// Development builds leave it alone: their exe lives in target\debug and must not take over an installed app's entry.
pub fn repair() -> Result<bool, String> {
    if cfg!(debug_assertions) {
        return Ok(false);
    }
    imp::repair()
}

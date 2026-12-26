# Desktop app in detail

See the [README](../README.md#desktop-app-windows-and-macos) for build prerequisites, installation and the release signing key.

## Build pipeline

The desktop build commands first run `scripts/check-build.mjs`. It runs `npm ci` when dependencies are missing and prints installation help if Bun, Rust or the platform's build tools are unavailable. The Windows build needs MSVC. The macOS build needs the Xcode Command Line Tools.

Before building, Tauri runs `scripts/stage-runtime.mjs`. This stages production packages in `src-tauri/runtime/` for the installer or app bundle. It leaves out development tools, source maps, declaration files and native binaries for other platforms. Staging runs again when the lockfile or installed packages change. Deleting `src-tauri/runtime/` forces a fresh stage.

## Updating by hand (Windows)

Run a newer `…_x64-setup.exe` over the existing installation to update in place. The installer keeps the Start menu entry and launches the app again. User data and settings stay outside the install folder. The installer asks the running app to prepare for the update. Older versions may pause their sessions first. An unresponsive app can be closed by force after about two and a half minutes.

The NSIS hooks in `src-tauri/windows/installer-hooks.nsh` compare `node_modules\.runtime-id` with the incoming runtime stamp. If they match, the installer keeps the existing packages. Otherwise it sets the old copy aside for background deletion before installing the new one. Running the same or an older installer offers the usual setup choices.

## Using the app

- **Closing the window** hides it to the tray and sessions keep working. Double-click the tray icon, choose **Open**, or launch the app again. On macOS, click π in the menu bar or use the Dock icon. The Dock badge counts sessions that finished, failed or asked a question since you last looked.
- **Quit** in the tray, or **⌘Q** on macOS, stops the companion, session hosts and the programs they started. This includes terminals opened from the dashboard and, on Windows, editors the dashboard needed to start. Active sessions are saved as paused. The app asks first if sessions are working. Signing out, shutting down and **Quit** from the macOS Dock menu skip that question.
- **Web links** open inside the app with navigation controls and **Open in browser**. The linked page has no dashboard credential or app access. **Close** returns to the dashboard. Links the app cannot display open in the default browser.
- **Crash recovery** for an individual session is described in [Session processes and recovery](session-hosts.md). If the companion itself stops or hangs for about two minutes, the app restarts it on the same port. The window reloads, network sharing keeps its setting and screen sharing turns off. Review interrupted work and send a message to continue. The app gives up after four crashes in ten minutes. Inspect `companion-crashes.log` under `%LOCALAPPDATA%\dev.omp.control-room\logs` on Windows or `~/Library/Logs/dev.omp.control-room` on macOS.

## Updates

Choose **Update channel** in the tray. **Stable** is the default and includes only promoted releases. Existing 1.x installations keep using GitHub's stable-only latest release. **Beta** includes published prereleases and stable releases. The app checks the newest numeric version with a `latest.json` manifest. Switching channels clears the previous offer and checks again. Finish any active download or installation first. Returning to Stable while on a newer beta means waiting for a newer stable version.

Installed apps check shortly after startup and every six hours. **Check for updates** opens the update window with the result, release notes, download size and working sessions. You can install, choose **Later** or cancel a download before installation starts. Background downloads resume after interruptions. An update ready for installation can also install on quit. **App and PC → Check for updates and update** on a full-access device checks and installs immediately. Keep this in mind when using a phone. The window and open dashboard tabs reconnect after the app restarts. `updater.log` in the app's log directory records timing and errors. Development builds skip automatic updates.

The app checks signatures against its bundled public key. On Windows it can fetch separate signed archives for the app and runtime. It only fetches the runtime if the installed stamp differs. The app unpacks the files in `.update\\` beside the installation before swapping folders. An interrupted swap restores the old version at startup. Two unsuccessful launches in a row restore the previous version and fall back to the installer. Older releases without the archives also use the installer. macOS replaces the app in place and can request administrator permission.

A running session normally continues on its own copy of the runtime during a desktop update. If the app cannot keep those processes running safely, it notifies you and saves a list of paused sessions to resume on the next launch within ten minutes. See [runtime copies, handover and recovery](session-hosts.md#restarts-and-desktop-updates). An ordinary **Quit**, sign-out or crash recovery leaves no update resume note.

## Network and launch settings

The app listens on loopback for its own window. Its credential comes directly from the desktop shell. See [Devices and remote access](remote-access.md) for read-only and full access, QR pairing, revocation, Tailscale Serve and HTTPS.

- **Allow phones on my network** opens the LAN listener. It starts off and remembers your choice. Allow the Windows Firewall prompt for private networks only. On macOS, allow incoming connections for the bundled Bun if prompted. **Copy phone link** copies an address without a credential. Use **Settings → Notifications & editor → Manage devices** to pair a device.
- **Allow screen sharing and control** is a Windows tray setting that resets at launch. It permits full-access devices to view the screen and control the keyboard and mouse. The tray shows the viewer's address and Windows notifies you when a viewer connects or leaves. Turn it off to disconnect instantly. The desktop app ignores `OMP_WEB_SCREEN`.
- **Tailscale** can connect even with LAN sharing off. By default direct tailnet clients are trusted. Set `OMP_WEB_TAILNET_LOGIN=1` to require login. The app checks for address changes every 30 seconds. It keeps the listener during short interruptions and closes it after five minutes without Tailscale. To pin a tailnet address, set `OMP_WEB_HOST` to that address. A loopback value disables the separate tailnet listener. If you enable LAN sharing, the wildcard listener also covers your tailnet.
- **Development builds** set `OMP_WEB_NO_TOKEN=1` unless you override it. Anyone who can reach an automatically signed-in panel has full access, including the ability to run commands. Set `OMP_WEB_NO_TOKEN=0` and require tailnet login when testing access controls.
- **One companion at a time** can use a given port. Use separate `OMP_WEB_DATA_DIR` values and different `OMP_WEB_PORT` values for independent instances.
- **Browser launchers** `start.bat` and `start.command` start the companion in a terminal. Each checks for Bun and installs missing dependencies. They default to `OMP_WEB_HOST=0.0.0.0`, so set `OMP_WEB_HOST=127.0.0.1` for local use only. **Restart companion** exits with code 75 and the launcher starts it again.
- **macOS environment** comes from your login shell when the app starts from Finder, the Dock or Login Items. Configure Homebrew, nvm, `omp`, API keys and `OMP_*` variables in the shell profile. After eight seconds without a response the app adds standard Homebrew locations, `~/.local/bin` and `~/.bun/bin` to its path. A terminal launch inherits that terminal's environment.
- **macOS privacy** prompts can appear when a session first uses protected folders, local network devices or System Events for **Shut down PC**.

## Release workflow

A push to `main` creates a **beta** through [Release](../.github/workflows/release.yml). A push limited to `README.md`, `docs/`, `ios/`, `tests/` or `.github/` files other than the release workflow skips publication. The workflow also supports manual dispatch on `main`.

1. **Desktop tests** runs the Node suite and `cargo test` on Windows and macOS for pull requests and releases. Publication waits for that matrix and all three builds, Windows x64, macOS Apple silicon and macOS Intel.
2. The workflow reads major and minor from `src-tauri/tauri.conf.json` and picks the next numeric patch from existing tags. The first release in a series is `X.Y.0`. To start a new series, set the same version in that file, `src-tauri/Cargo.toml` and `package.json`. The workflow edits only its own checkout. It refuses an older version and never overwrites an existing published release.
3. The builds produce a Windows installer, fast update archives, Mac disk images, Mac update packages and updater signatures. The publishing job combines them with `latest.json` and notes covering changes since the last stable release. It creates a GitHub prerelease tagged `vX.Y.Z` at that commit. The run retains a checksum artifact for every published file.
4. After testing the beta, open **Actions → Promote stable → Run workflow** on `main`. Enter its tag and the original successful **Release** run ID from the summary. [Promote stable](../.github/workflows/promote.yml) checks the run, commit and version, then compares all downloaded asset checksums with that run's artifact. It marks the same release stable and latest. The tag, files, signatures and URLs stay unchanged. A missing checksum artifact or changed file blocks promotion. Promote while the original artifact is available.

The separate [macOS app workflow](../.github/workflows/macos.yml) smoke-tests both architectures on relevant app changes and manual runs. Its disk images are ad-hoc signed test artifacts.

[← Back to the README](../README.md)

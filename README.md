<p align="center"><img src="docs/banner.svg" alt="OMP Control Room" width="100%"/></p>

<p align="center">
  <img alt="Bun 1.4.4+" src="https://img.shields.io/badge/bun-1.4.4%2B-8b5cf6?style=flat-square&labelColor=09090b"/>
  <img alt="Runs locally on 127.0.0.1" src="https://img.shields.io/badge/runs-locally-ec4fbf?style=flat-square&labelColor=09090b"/>
  <img alt="Browser companion: no build step" src="https://img.shields.io/badge/companion%20build-none-3fd0e6?style=flat-square&labelColor=09090b"/>
</p>

**One dashboard for all your [oh-my-pi](https://github.com/can1357/oh-my-pi) sessions.** Run, watch and review OMP agents across many projects without juggling terminals: in a browser tab, a Windows/macOS desktop app, or the iPhone and iPad app.

<!-- Animated preview (plays inline, no sound). For a real player with sound, upload the MP4 through GitHub's web editor and put the resulting https://github.com/user-attachments/assets/... URL on its own line here. -->
<p align="center"><img src="docs/showreel.webp" alt="30-second showreel of OMP Control Room: sessions sidebar, chat, diffs, live plan, composer and more" width="100%"/></p>

![A session ready for review: chat with rendered Markdown, a folded activity summary, and the plan panel](docs/screenshots/dashboard-session.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/dashboard-diff.png" alt="Side-by-side diff of every file the session changed"/></td>
    <td width="50%"><img src="docs/screenshots/dashboard-home.png" alt="New session screen with recent folders and sessions to pick up"/></td>
  </tr>
  <tr>
    <td align="center"><sub>Review every change as a unified or split diff</sub></td>
    <td align="center"><sub>Start a session in any folder in two keystrokes</sub></td>
  </tr>
</table>

## What changed in 2.0

- **Search messages** across panel sessions and the terminal histories in the sidebar. Open a match at the right line and page through older messages on the web or iOS.
- **Undo file changes** for one file or a whole turn, including changes made by shell commands. [Turn history and recovery](docs/data-and-recovery.md) explains exclusions and conflict checks.
- [Prepare a worktree and open a pull request](docs/worktrees.md) with a saved setup command, private files and a port range. Bring failed checks or review comments back to the session.
- **Other engines** in the session menu can compare independent runs, review a diff or take over after a quota error. [See engine support](docs/engines.md).
- [Schedule a task](docs/automation.md), create a task-specific webhook and set daily and monthly limits in **⋯ → App and PC → Tasks & budgets**.
- [Give each device its own access](docs/remote-access.md). Install the web app over HTTPS, enable Web Push or use [OMP Companion for iOS](docs/ios.md).

**Upgrading from 1.x** — Quit the previous companion first and back up the complete data folder. Version 2 imports the existing files into SQLite in the background and keeps the originals for rollback. [Read the recovery guide](docs/data-and-recovery.md) before alternating between versions.

## Features

- **Inbox:** every question, failure and finished session in one list. Answer, retry or mark as done in the row, and start the next session from the box below.
- **Every session in one sidebar**, including ones started in a terminal: group by workspace or status, pin, search (**Ctrl+K**, twice for the command palette), archive, and jump to the next session that needs you (**Alt+J**); **?** lists every shortcut.
- **Terminal sessions:** see which OMP sessions are open in a terminal, then **Take over** or **Hand back** without the two writing to the same file.
- **Readable chat:** Markdown, code, LaTeX math, and tool calls and thinking folded into one activity summary.
- **GitHub-style diffs** of what a session changed (its edits, the working tree or its commits), with per-file *Viewed* and line comments sent back as **Request changes**.
- **Live plan and activity panel:** todos, subagents with live reasoning (steer or stop them), background jobs and advisor transcripts.
- **Smart composer:** steer a running turn, queue follow-ups, attach images, PDFs and videos, switch model and reasoning level, fast mode, advisor, `/commands`, `!shell` and word autocomplete.
- **✨ Enhance prompt** (**Ctrl+Shift+E**): choose from [six modes](docs/superpowers/specs/2026-10-10-enhance-prompt-design.md#modes) to refine a draft after a short read-only look at the code. Use **Best-in-class** (Max) for open-ended products, UI/UX and games. For open-ended motion design showcases, **Video** can ask for showreel-quality work. Nothing is sent until you send it, and **Undo** brings your draft back.
- **[Native plan mode](#native-plan-mode)** and **[goal mode](#native-goal-mode)**, plus OMP's terminal-only commands (`/loop`, `/fork`, `/login`, `/collab`…) run from the dashboard.
- **Answer OMP's questions** and approve tools in the browser, or let **Auto-approve** answer tool prompts for a session.
- **Isolated git worktrees** (or a folder copy outside Git) so parallel sessions don't overwrite each other's files, with **Finish worktree** to merge, rebase, push or delete.
- **Notifications** when a session finishes, fails or asks something, in the browser, the desktop app and on paired phones.
- **Provider usage and spend:** live quota bars per provider and account, and dollar cost per model by day and month.
- **Settings, MCP servers, plugins and OMP's CLI tools** without a terminal; **OMP installs and updates itself** on start.
- **Screen page** (Windows): see and control the PC from a phone. Off until you allow it on the PC itself.
- **Other engines:** run [Claude Code, Antigravity CLI or Codex CLI](#other-engines) sessions beside OMP's.
- **Phones and tablets:** touch-sized layout, drafts that follow you between devices, and the [iPhone and iPad app](#iphone-and-ipad-app).

Every feature in full: [docs/features.md](docs/features.md).

## Quick start

Requires **[Bun](https://bun.sh) 1.4.4+**, **Node.js 24** with npm (to install the OMP SDK and run the tests), and a model provider logged in to OMP. The OMP CLI (`omp`, for updates, usage, enhance and the Tools page) is installed on the first start when it isn't on PATH (turn that off with `OMP_WEB_NO_INSTALL=1`, see [Configuration](#configuration)).

```sh
npm ci
node companion/server.mjs
```

`npm ci` installs the SDK and runtime dependencies. Each active session normally runs in a separate Bun process. The browser loads ES modules directly. On Windows and macOS, `start.bat` and `start.command` also open the companion to your local network. See [Phone or tablet on your network](#phone-or-tablet-on-your-network).

The dashboard opens in your browser. Sign in with the connection token printed separately in the terminal, or with your configured password. Press **Alt+N**, pick a folder, type a prompt and press Enter. Keep the companion terminal open while you work. Type `/` in the composer for commands and skills.

On every start the companion runs `omp update` and installs the matching OMP SDK when the CLI is newer; `OMP_WEB_NO_UPDATE=1` skips that. After updating the companion, restart it and refresh the browser.

Each data folder has a single writer. The desktop and source versions share `~/.omp-web` by default. Quit the current companion before opening another, even on a different port. For an independent instance set both `OMP_WEB_DATA_DIR` and `OMP_WEB_PORT`.

## Desktop app (Windows and macOS)

The same dashboard in its own window, with the companion running inside the app: no console window, no browser tab. It lives in the tray on Windows and in the menu bar and Dock on macOS. Like the plain companion it listens on `127.0.0.1` with a token. Each system builds its own app for its own CPU (macOS 13 or later); on Linux use `node companion/server.mjs`.

### Build prerequisites

- **Bun 1.4.4+** from [bun.sh](https://bun.sh). The build bundles the Bun that runs it, so the installed app needs no separate Bun or Node.js; after upgrading Bun, delete `src-tauri/binaries/`. Older Bun (1.3.x) makes the Screen page hang at "Connecting".
- **Node.js 24** with npm.
- **Rust**, installed with rustup (open a new terminal afterwards so `cargo` is on PATH).
- **Windows:** MSVC C++ build tools. **macOS:** Xcode Command Line Tools.

On Windows:

```sh
winget install --id Rustlang.Rustup -e
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

On macOS:

```sh
xcode-select --install
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

The Tauri CLI comes from `npm ci`, which the build runs when it's missing.

### Run and build

```sh
npm run desktop   # development build from this checkout
npm run build     # installer (Windows) or app + disk image (macOS)
npm run dist      # release build with signed update packages; needs the signing key (see Releases)
```

Each command first checks for Bun, Rust and the platform's build tools and prints the install command for anything missing.

### Install

**Windows:** run `src-tauri/target/release/bundle/nsis/OMP Control Room_<version>_x64-setup.exe`. It installs for your user only (no admin rights) and adds **OMP Control Room** to the Start menu; no separate Bun or Node.js is needed. The installer is unsigned, so SmartScreen may show *Unknown publisher* on first run: choose **More info → Run anyway**. Running a newer installer over an installed app updates it in place and keeps your settings and sessions.

**macOS:** open `src-tauri/target/release/bundle/dmg/OMP Control Room_<version>_<aarch64|x64>.dmg` and drag **OMP Control Room** to **Applications**. The app is signed ad hoc and not notarized: a copy you built yourself opens normally, but one downloaded from GitHub is blocked the first time (*Apple could not verify "OMP Control Room" is free of malware*). Choose **Done**, then **System Settings › Privacy & Security › Open Anyway**, or run once in Terminal:

```sh
xattr -dr com.apple.quarantine "/Applications/OMP Control Room.app"
```

On macOS the app reads your login shell's environment at start, so set `omp`'s PATH, API keys and the `OMP_*` variables with `export` in `~/.zprofile` or `~/.zshrc`.

Closing the window hides it to the tray. **Quit** stops the companion and its session hosts. Choose **Stable** or **Beta** in the tray. Updates keep active turns in their existing hosts where supported. If the installer needs to pause them, the app explains how they will resume. See [session hosts](docs/session-hosts.md). The tray also controls local network access and screen sharing.

- **Allow phones on my network** (off until you turn it on; remembered) opens the app to your local network. The token stays required unless `OMP_WEB_NO_TOKEN=1`; **Copy phone link** gives a link for your phone's adapter. Allow the Windows Firewall prompt for **private networks only**; on macOS allow incoming connections for **bun**.
- **Allow screen sharing and control** (Windows only, off at every launch) lets the **Screen** page show and control this PC. `OMP_WEB_SCREEN` doesn't apply to the app.

While Tailscale is connected, the app also listens on this PC's Tailscale address, with your local network still closed (see [Away from home with Tailscale](#away-from-home-with-tailscale)). **`npm run desktop` sets `OMP_WEB_NO_TOKEN=1` by default**, so a debug build is open to your tailnet without a login; set `OMP_WEB_NO_TOKEN=0` to keep the token, or `OMP_WEB_HOST=127.0.0.1` to keep it off the tailnet.

Crash recovery, the update process, in-app links, macOS privacy prompts and the build pipeline: [docs/desktop-app.md](docs/desktop-app.md).

### Releases

Eligible pushes to `main` produce a signed GitHub **prerelease** after Windows and macOS tests and builds. Changes confined to `ios/`, `tests/`, `docs/` or the README skip the desktop release. **Promote stable** takes a beta tag and its successful release run ID, verifies the published assets and changes the existing release to stable. It reuses the tested files. Stable is the default and the only channel visible to 1.x. See [desktop releases](docs/desktop-app.md).

**Signing key.** Update packages are signed with the updater key pair. The public key is in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`); the private key lives outside the repo (`%USERPROFILE%\.tauri\omp-control-room.key`). The workflow reads it from two repository secrets (**Settings → Secrets and variables → Actions**): `TAURI_SIGNING_PRIVATE_KEY`, the key file's contents, and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, its password (leave it empty for a key without one). Without `TAURI_SIGNING_PRIVATE_KEY` the job fails at its first step instead of publishing a release installed apps can't update to. For a local `npm run dist`, set the same two variables in the environment first. **Losing the private key means installed apps can't verify signed updates and must be reinstalled by hand.**

The updater key is Tauri's own and unrelated to Apple's code signing: the Mac apps are signed ad hoc, so first-time downloads need the Gatekeeper step under [Install](#install), while updates installed by the app don't.

## Other engines

Pick the engine per session with **Engine** on New session. Each runs its own CLI directly, lists its own history in the sidebar, and can take over or hand back a session open in a terminal. Full details: [docs/engines.md](docs/engines.md).

### Claude Code sessions

Runs the `claude` CLI headless. Log in once by running `claude` in a terminal. **Shift+Tab** cycles the permission mode; **Continue in OMP** / **Continue in Claude Code** switch engines mid-session.

### Antigravity CLI sessions

Runs the `agy` binary directly, without OMP in between. **◔ Usage** shows its weekly and 5-hour quotas.

### Codex CLI sessions

Runs OpenAI's `codex` (0.120.0 or newer) through `codex app-server`. Install it with `npm install -g @openai/codex` and sign in with `codex login`. **Shift+Tab** cycles *Ask → Auto → Plan → Full access*; **◔ Usage** shows Codex's 5-hour and weekly limits first.

## OMP modes and commands

### Native plan mode

Click **Enable plan mode** before sending your task, or press **Alt+Shift+P**. The project stays read-only until you approve the plan (with the current, a fresh or a compacted context) or turn plan mode off; **Request refinement** sends feedback. `/plan` and `/plan-review` work as in OMP's terminal UI. Needs `plan.enabled` in OMP's settings.

### Native goal mode

`/goal <objective>` starts autonomous work; `/goal` alone opens the current goal's controls (pause, resume, token budget, drop). Needs `goal.enabled`; a goal can't start while plan mode or vibe mode is on.

Plan and goal mode internals and every terminal-UI command the dashboard runs (`/fork`, `/clear`, `/login`, `/loop`, `/tan`, `/collab`, `/vibe`…): [docs/omp-commands.md](docs/omp-commands.md).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `OMP_BIN` | `omp` | OMP CLI for updates, usage, enhance and the Tools page, and the version the session SDK follows; a prepared checkout's `cli.ts` also makes sessions use that checkout's SDK. Unset, a missing `omp` is installed on start; set, it is never replaced by an install (a path that doesn't exist is reported on start) |
| `OMP_UPDATE_COMMAND` | unset | JSON argv array run instead of `omp update` on start and by **Update OMP** in Settings, also for a checkout's `cli.ts` (which otherwise is never updated). For an OMP you build or manage elsewhere, e.g. `["bun","C:/path/to/updater.ts","update"]`, usually with `OMP_BIN` set to the full path of that build |
| `OMP_WEB_PORT` | `4545` | Companion port |
| `OMP_WEB_HOST` | `127.0.0.1` | Bind address; `0.0.0.0` opens it to your local network (see below), a single address such as this PC's Tailscale `100.x.y.z` accepts only connections to that address. The desktop app always keeps `127.0.0.1` and adds a listener on this PC's Tailscale address: unset finds it automatically, a Tailscale address pins it, any other value turns that listener off |
| `OMP_WEB_PASSWORD` | unset | Full-access password. Use printable ASCII with no leading or trailing spaces. Overrides `OMP_WEB_NO_TOKEN`. Direct tailnet login is configured separately. |
| `OMP_WEB_PUBLIC_HOSTS` | none | Comma-separated host names accepted in the Host and Origin headers, matched exactly, e.g. a reverse-proxy name or a Tailscale short name `my-pc` (this PC's full MagicDNS name is accepted without it when bound to `0.0.0.0` or the Tailscale address) |
| `OMP_WEB_NO_TOKEN` | unset | `1` serves the token inside the page, so no device is asked for it. Ignored when `OMP_WEB_PASSWORD` is set. **Anyone who can reach the port can then run commands on this PC** |
| `OMP_WEB_TAILNET_LOGIN` | unset | `1` asks for the password or token over Tailscale too. Without it, devices on your tailnet open the dashboard without a login |
| `OMP_WEB_SCREEN` | unset | `1` allows the **Screen** page to show and control this PC (Windows only). Ignored by the desktop app, which has its own tray toggle |
| `OMP_WEB_DATA_DIR` | `~/.omp-web` | SQLite workspace, session files, private keys, snapshots and worktrees |
| `OMP_WEB_SESSION_HOST` | enabled | Set to `0` to disable session isolation or `1` to force it on |
| `OMP_WEB_HOST_MEMORY_MB` | `4096` | Per-host RSS threshold in MiB, checked every two seconds |
| `OMP_SESSIONS_DIR` | `<agent dir>/sessions` | OMP's native session store |
| `PI_CODING_AGENT_DIR` | `~/.omp/agent` | OMP agent directory (`config.yml`, `WATCHDOG.yml`) |
| `OMP_ALLOWED_ORIGINS` | none | Extra browser origins allowed to connect (see below) |
| `OMP_WEB_NO_OPEN` | unset | Don't open the browser on start |
| `OMP_WEB_NO_UPDATE` | unset | `1` skips the `omp update` run, the OMP install when `omp` is missing, and the matching SDK install on start |
| `OMP_WEB_NO_CLI_UPDATE` | unset | `1` skips the `omp update` run and the OMP install but still installs the SDK matching an updated CLI on start (the desktop app sets it for a restart) |
| `OMP_WEB_NO_INSTALL` | unset | `1` skips installing OMP on start when `OMP_BIN` is unset and `omp` is missing (updates still run when it is there); **Update OMP** in Settings still installs it |

### Security

- `node companion/server.mjs` listens only on `127.0.0.1` unless you set `OMP_WEB_HOST`. `start.bat` and `start.command` set `OMP_WEB_HOST=0.0.0.0` unless it is already set; set `OMP_WEB_HOST=127.0.0.1` to keep them on this PC.
- Pair a named device under **Settings → Manage devices**. Choose full or read-only access and revoke individual credentials there. Revoke the shared 1.x row after replacing it on older clients. See [Devices and remote access](docs/remote-access.md).
- **Full access allows shell commands and changes to your computer.** Read-only devices can still read sensitive messages. A webhook key can only trigger its assigned task.
- **`OMP_WEB_NO_TOKEN=1` drops the login: anyone who can reach the port can run commands on this PC** (on your network, or on your tailnet). Use it only on networks you trust.
- The **Screen** page is off until you allow it on the PC itself: the desktop app's tray item, or `OMP_WEB_SCREEN=1`. The dashboard can't turn it on.
- The companion checks Host and Origin (only `127.0.0.1`, `localhost`, this PC's addresses, its Tailscale MagicDNS name and `OMP_WEB_PUBLIC_HOSTS`), so DNS-rebinding pages are refused.
- The companion serves HTTP. Keep its port private. For remote access and browser notifications, use [Tailscale Serve over HTTPS](docs/remote-access.md#install-the-web-app-and-turn-on-push).
- Connection addresses contain no credential. Treat the terminal token and pairing QR codes as secrets. The password in `OMP_WEB_PASSWORD` is never printed.

### Hosted dashboard (optional)

The local dashboard is the most reliable option. To use the hosted one instead, allow its origin, then connect to `http://127.0.0.1:4545` with the printed token:

```sh
OMP_ALLOWED_ORIGINS=https://omp-control-room.ataberk-oztrk3.chatgpt.site node companion/server.mjs
```

Your browser may block HTTPS-to-localhost requests. If it does, use the local dashboard.

### Phone or tablet on your network

In the desktop app, use the tray's **Allow phones on my network** and **Copy phone link** (see [Desktop app](#desktop-app-windows-and-macos)); the token stays required.

Without the app, start the companion on every network adapter with a password (`start.bat` binds to `0.0.0.0` already):

```bat
set OMP_WEB_HOST=0.0.0.0
set OMP_WEB_PASSWORD=choose-a-long-password
node companion/server.mjs
```

Open the printed LAN address on the same Wi-Fi and enter the password or a device token. The address alone cannot authenticate a phone. Use a trusted private network or HTTPS.

To keep the password across launches, store it in your user environment once (`setx OMP_WEB_PASSWORD "…"` in a new console, or *Edit environment variables for your account*) instead of in `start.bat` or any file in this repo.

### Away from home with Tailscale

Use [Tailscale](https://tailscale.com) to reach the companion over mobile data or another Wi-Fi. It connects your devices over an encrypted WireGuard network (a *tailnet*), so nothing is opened on your router. Don't forward the companion port on your router instead.

1. On this PC: install Tailscale (`winget install --id Tailscale.Tailscale -e`), sign in, and note its addresses with `tailscale ip -4` (a `100.x.y.z` address) and `tailscale status --json` (`Self.DNSName`, e.g. `my-pc.tailnet-1234.ts.net`).
2. On the phone: install the Tailscale app and sign in to the **same** tailnet. Leave the VPN toggle on.
3. Start the companion with `OMP_WEB_HOST=0.0.0.0` and `OMP_WEB_PASSWORD` set (`start.bat` does the first); both Tailscale addresses are accepted without further settings. The desktop app needs no setting: while Tailscale is connected it listens on this PC's Tailscale address while your local network stays closed. Optionally pin the address with `setx OMP_WEB_HOST 100.x.y.z` (macOS: `export OMP_WEB_HOST=100.x.y.z` in `~/.zprofile`) and restart the app.
4. Allow the port from the tailnet only, in an administrator console: `netsh advfirewall firewall add rule name="OMP companion (Tailscale)" dir=in action=allow protocol=TCP localport=4545 remoteip=100.64.0.0/10`. The rule covers the desktop app too.
5. On the phone open `http://100.x.y.z:4545/` (or `http://my-pc.tailnet-1234.ts.net:4545/`); it opens without a login. The **Screen** page works over Tailscale too once screen sharing is allowed on the PC.

#### No login over Tailscale

A device on your tailnet opens the dashboard without a password or token. Everywhere else (your local network, `127.0.0.1`, a reverse proxy, Tailscale Funnel) the login stays.

- **Anyone who can reach this PC over your tailnet can run commands on it**, and with `OMP_WEB_SCREEN=1` also see and control its screen. Remove devices you don't use from the tailnet and don't share this PC with other users.
- To ask for the password or token over Tailscale too, run `setx OMP_WEB_TAILNET_LOGIN 1` and restart the companion from a new console.
- To answer only on Tailscale, bind the companion to this PC's Tailscale address (`setx OMP_WEB_HOST 100.x.y.z`). `http://127.0.0.1:4545` then stops working on the PC itself, and Tailscale must be connected when the companion starts. The desktop app keeps `127.0.0.1` for its own window, finds the Tailscale address itself and retries every 30 seconds until Tailscale connects.

### iPhone and iPad app

[OMP Companion](docs/ios.md) supports iPhone and iPad. Pair it in **Settings → Manage devices**. Version 2 adds authenticated notification actions, Live Activities, paged history, search and controls for tasks, worktrees and engines. Existing 1.x clients can keep using their original credential until it is revoked.

## Development

```sh
npx playwright install chromium
node --test --test-concurrency=1 "tests/*.test.mjs"
```

See [Development](docs/development.md) for safe test environments, the protocol and desktop builds. [Performance measurements](docs/performance.md) compare startup time and process memory with 1.2.0.

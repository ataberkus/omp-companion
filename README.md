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

## Features

- **Every session in one sidebar**, including ones started in a terminal: group by status or project, pin, search, archive, and jump to the next session that needs you (**Alt+J**). **Ctrl+K** opens the command palette; **?** lists every shortcut.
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

Requires **[Bun](https://bun.sh) 1.4.4+**, **Node.js 22+** with npm (to install the OMP SDK and run the tests), and a model provider logged in to OMP. The OMP CLI (`omp`, for updates, usage, enhance and the Tools page) is installed on the first start when it isn't on PATH (turn that off with `OMP_WEB_NO_INSTALL=1`, see [Configuration](#configuration)).

```sh
npm ci
node companion/server.mjs
```

`npm ci` installs OMP's SDK (`@oh-my-pi/pi-coding-agent`), which the companion runs in its own process. There is no build step: `node companion/server.mjs` hands over to Bun (`bun companion/server.mjs` does the same) and runs straight from this folder. On Windows and macOS you can double-click `start.bat` or `start.command` instead; unlike a plain `node companion/server.mjs`, they open the companion to your network (see [Phone or tablet on your network](#phone-or-tablet-on-your-network)). Only the [desktop app](#desktop-app-windows-and-macos) needs a build.

The dashboard opens in your browser, already connected. Press **Alt+N** (or click **New session**), pick a folder, type a prompt and press Enter. Keep the companion terminal open while you work. Type `/` in the composer for commands and skills.

On every start the companion runs `omp update` and installs the matching OMP SDK when the CLI is newer; `OMP_WEB_NO_UPDATE=1` skips that. After updating the companion, restart it and refresh the browser.

Run only one companion at a time: the desktop app, `start.bat`/`start.command` and `node companion/server.mjs` share `~/.omp-web`, so each refuses to start while another runs on the same port. Don't continue a session in the panel while it's still open in a terminal; both would write to the same file.

## Desktop app (Windows and macOS)

The same dashboard in its own window, with the companion running inside the app: no console window, no browser tab. It lives in the tray on Windows and in the menu bar and Dock on macOS. Like the plain companion it listens on `127.0.0.1` with a token. Each system builds its own app for its own CPU (macOS 13 or later); on Linux use `node companion/server.mjs`.

### Build prerequisites

- **Bun 1.4.4+** from [bun.sh](https://bun.sh). The build bundles the Bun that runs it, so the installed app needs no separate Bun or Node.js; after upgrading Bun, delete `src-tauri/binaries/`. Older Bun (1.3.x) makes the Screen page hang at "Connecting".
- **Node.js 22+** with npm.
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

**Using the app:** closing the window hides it to the tray and sessions keep working; **Quit** stops the companion and everything it started. Installed apps update themselves from GitHub releases (**Check for updates** in the tray), and sessions that were working carry on after the update. The tray has two switches that matter for safety:

- **Allow phones on my network** (off until you turn it on; remembered) opens the app to your local network. The token stays required unless `OMP_WEB_NO_TOKEN=1`; **Copy phone link** gives a link for your phone's adapter. Allow the Windows Firewall prompt for **private networks only**; on macOS allow incoming connections for **bun**.
- **Allow screen sharing and control** (Windows only, off at every launch) lets the **Screen** page show and control this PC. `OMP_WEB_SCREEN` doesn't apply to the app.

While Tailscale is connected, the app also listens on this PC's Tailscale address, with your local network still closed (see [Away from home with Tailscale](#away-from-home-with-tailscale)). **`npm run desktop` sets `OMP_WEB_NO_TOKEN=1` by default**, so a debug build is open to your tailnet without a login; set `OMP_WEB_NO_TOKEN=0` to keep the token, or `OMP_WEB_HOST=127.0.0.1` to keep it off the tailnet.

Crash recovery, the update process, in-app links, macOS privacy prompts and the build pipeline: [docs/desktop-app.md](docs/desktop-app.md).

### Releases

Every push to `main` runs `.github/workflows/release.yml`: it picks the next version (`<major>.<minor>` from `src-tauri/tauri.conf.json`, patch counted from the existing tags), builds Windows and both Mac apps and publishes GitHub release `v<version>` with the `latest.json` installed apps check. Pushes that only change `README.md`, `docs/` or `.github/` files other than the workflow don't release. To change major or minor, set the same `X.Y.0` in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`. Details: [docs/desktop-app.md](docs/desktop-app.md#release-workflow).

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
| `OMP_UPDATE_COMMAND` | unset | JSON argv array run instead of `omp update` on start and by **Update OMP** in Settings, also for a checkout's `cli.ts` (which otherwise is never updated). For an OMP managed elsewhere, e.g. [omp-enhanced](https://github.com/ataberkus/omp-enhanced): `["bun","C:/path/omp-enhanced/bin/omp-enhanced.ts","update","--omp","C:/path/oh-my-pi","--fetch","--target","latest"]` with `OMP_BIN` set to the full path of `<home>/.omp-enhanced/current/omp/packages/coding-agent/src/cli.ts` |
| `OMP_WEB_PORT` | `4545` | Companion port |
| `OMP_WEB_HOST` | `127.0.0.1` | Bind address; `0.0.0.0` opens it to your local network (see below), a single address such as this PC's Tailscale `100.x.y.z` accepts only connections to that address. The desktop app always keeps `127.0.0.1` and adds a listener on this PC's Tailscale address: unset finds it automatically, a Tailscale address pins it, any other value turns that listener off |
| `OMP_WEB_PASSWORD` | unset | Password every device must enter (replaces the saved random token in `<data dir>/connection-token`). Printable ASCII, no leading or trailing spaces. Never printed or served in the page; overrides `OMP_WEB_NO_TOKEN` |
| `OMP_WEB_PUBLIC_HOSTS` | none | Comma-separated host names accepted in the Host and Origin headers, matched exactly, e.g. a reverse-proxy name or a Tailscale short name `my-pc` (this PC's full MagicDNS name is accepted without it when bound to `0.0.0.0` or the Tailscale address) |
| `OMP_WEB_NO_TOKEN` | unset | `1` serves the token inside the page, so no device is asked for it. Ignored when `OMP_WEB_PASSWORD` is set. **Anyone who can reach the port can then run commands on this PC** |
| `OMP_WEB_SCREEN` | unset | `1` allows the **Screen** page to show and control this PC (Windows only). Ignored by the desktop app, which has its own tray toggle |
| `OMP_WEB_DATA_DIR` | `~/.omp-web` | Panel state, sessions and worktrees |
| `OMP_SESSIONS_DIR` | `<agent dir>/sessions` | OMP's native session store |
| `PI_CODING_AGENT_DIR` | `~/.omp/agent` | OMP agent directory (`config.yml`, `WATCHDOG.yml`) |
| `OMP_ALLOWED_ORIGINS` | none | Extra browser origins allowed to connect (see below) |
| `OMP_WEB_NO_OPEN` | unset | Don't open the browser on start |
| `OMP_WEB_NO_UPDATE` | unset | `1` skips the `omp update` run, the OMP install when `omp` is missing, and the matching SDK install on start |
| `OMP_WEB_NO_CLI_UPDATE` | unset | `1` skips the `omp update` run and the OMP install but still installs the SDK matching an updated CLI on start (the desktop app sets it for a restart) |
| `OMP_WEB_NO_INSTALL` | unset | `1` skips installing OMP on start when `OMP_BIN` is unset and `omp` is missing (updates still run when it is there); **Update OMP** in Settings still installs it |

### Security

- `node companion/server.mjs` listens only on `127.0.0.1` unless you set `OMP_WEB_HOST`. `start.bat` and `start.command` set `OMP_WEB_HOST=0.0.0.0` unless it is already set; set `OMP_WEB_HOST=127.0.0.1` to keep them on this PC.
- Every API request needs the connection token: the password from `OMP_WEB_PASSWORD` if set, otherwise a random token kept in `<data dir>/connection-token` that stays the same across restarts. To revoke every device, stop the companion (or quit the app), delete that file and start again.
- **Anyone with the password or token can run shell commands in a session's folder**, and OMP keeps its usual tools and permissions; with screen sharing allowed, they can also see and control the PC's screen.
- **`OMP_WEB_NO_TOKEN=1` drops the login: anyone who can reach the port can run commands on this PC** (on your network, or on your tailnet). Use it only on networks you trust.
- The **Screen** page is off until you allow it on the PC itself: the desktop app's tray item, or `OMP_WEB_SCREEN=1`. The dashboard can't turn it on.
- The companion checks Host and Origin (only `127.0.0.1`, `localhost`, this PC's addresses, its Tailscale MagicDNS name and `OMP_WEB_PUBLIC_HOSTS`), so DNS-rebinding pages are refused.
- It speaks plain HTTP: **never forward its port on your router**; reach it from outside through Tailscale.
- A random token is printed in the console and passed to the browser it opens; on a shared machine set `OMP_WEB_NO_OPEN=1` and paste the link yourself. A password from `OMP_WEB_PASSWORD` is never printed, put in a link or served in the page.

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

Open the printed `LAN:` address (usually `192.168.x.x`) on a phone on the same Wi-Fi and enter the password. Without `OMP_WEB_PASSWORD`, the `LAN:` links carry the saved random token. Allow Bun through Windows Firewall for **private networks** when prompted. Adding `set OMP_WEB_NO_TOKEN=1` (without a password) skips the login, but then **anyone on that network can open the address and run commands on this PC**.

To keep the password across launches, store it in your user environment once (`setx OMP_WEB_PASSWORD "…"` in a new console, or *Edit environment variables for your account*) instead of in `start.bat` or any file in this repo.

### Away from home with Tailscale

Use [Tailscale](https://tailscale.com) to reach the companion over mobile data or another Wi-Fi. It connects your devices over an encrypted WireGuard network (a *tailnet*), so nothing is opened on your router. Don't forward the companion port on your router instead.

1. On this PC: install Tailscale (`winget install --id Tailscale.Tailscale -e`), sign in, and note its addresses with `tailscale ip -4` (a `100.x.y.z` address) and `tailscale status --json` (`Self.DNSName`, e.g. `my-pc.tailnet-1234.ts.net`).
2. On the phone: install the Tailscale app and sign in to the **same** tailnet. Leave the VPN toggle on.
3. Start the companion with `OMP_WEB_HOST=0.0.0.0` and `OMP_WEB_PASSWORD` set (`start.bat` does the first); both Tailscale addresses are accepted without further settings. The desktop app needs no setting: while Tailscale is connected it listens on this PC's Tailscale address while your local network stays closed. Optionally pin the address with `setx OMP_WEB_HOST 100.x.y.z` (macOS: `export OMP_WEB_HOST=100.x.y.z` in `~/.zprofile`) and restart the app.
4. Allow the port from the tailnet only, in an administrator console: `netsh advfirewall firewall add rule name="OMP companion (Tailscale)" dir=in action=allow protocol=TCP localport=4545 remoteip=100.64.0.0/10`. The rule covers the desktop app too.
5. On the phone open `http://100.x.y.z:4545/` (or `http://my-pc.tailnet-1234.ts.net:4545/`) and enter the password. The **Screen** page works over Tailscale too once screen sharing is allowed on the PC.

#### Tailscale only, no login (optional)

To have the dashboard open straight away on your tailnet devices, bind the companion to this PC's Tailscale address and turn the login off. In a normal console (`OMP_WEB_PASSWORD` must go, because it overrides `OMP_WEB_NO_TOKEN`):

```bat
reg delete HKCU\Environment /v OMP_WEB_PASSWORD /f
setx OMP_WEB_NO_TOKEN 1
setx OMP_WEB_HOST 100.x.y.z
```

Then start `start.bat` from Explorer or a **new** console (open consoles keep the old variables).

- Only the Tailscale address answers, also on the PC itself (`http://127.0.0.1:4545` stops working), and Tailscale must be connected when the companion starts. Your home LAN can't reach it.
- The desktop app keeps `127.0.0.1` for its own window and adds the Tailscale address, retrying every 30 seconds until Tailscale connects. Without `OMP_WEB_HOST` it finds the address itself, so `setx OMP_WEB_NO_TOKEN 1` alone already opens it to your tailnet without a login.
- **Anyone on your tailnet can open the address and run commands on this PC**, with no password, and with `OMP_WEB_SCREEN=1` also see and control its screen. Remove devices you don't use from the tailnet and don't share this PC with other users.
- With `OMP_WEB_NO_TOKEN=1`, the desktop app's **Allow phones on my network** would open it to your local network without a token too.

To go back, run `reg delete HKCU\Environment /v OMP_WEB_NO_TOKEN /f`, `reg delete HKCU\Environment /v OMP_WEB_HOST /f` and `setx OMP_WEB_PASSWORD "…"`, then restart the companion from a new console.

### iPhone and iPad app

`ios/` holds a native SwiftUI app (iOS/iPadOS 17+) with the dashboard's controls. It talks to the companion over Tailscale. Build it with [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`cd ios && xcodegen generate`) and Xcode 15.4+, then pair it from the dashboard's settings: **Pair iOS app → Show QR code**. Show a QR code that includes the credential only where nobody else can see it. Tokens are kept in the iOS Keychain only. Pairing, push notifications (APNs setup), the offline queue and TestFlight: [docs/ios.md](docs/ios.md).

## Development

```sh
node --test "tests/*.test.mjs"
```

`companion/` is the server (Bun, importable by Node for the tests), `local-dist/` the prebuilt dashboard (edit it directly), `src-tauri/` and `desktop/` the desktop app, `ios/` the iOS app. Architecture notes: [docs/development.md](docs/development.md).

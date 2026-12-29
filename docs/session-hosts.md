# Session processes and recovery

By default, each running panel session has its own Bun process. The companion serves the dashboard, stores messages and passes commands and events between the client and the session. A host runs OMP through its SDK or starts the selected external CLI. Two sessions of the same engine also get separate processes. A host crash ends its turn and leaves an error on that session. Check the last message and any edits, then resume it. Work already written to disk survives. A crashed process loses any response it had yet to send.

A session process isolates engine failures. It still runs as your user, with your account permissions. Use **Work isolated** to give it a separate Git worktree or folder copy. Keep credentials out of files shared with an engine. See [engine settings and permissions](engines.md).

## Launch and memory

In a session, **⋯ → App and PC → Keep sessions running during a restart** controls session hosting. Turning it on while the companion runs without hosts takes effect after the next restart. That first restart still pauses work. The setting is hidden when an environment variable fixes it.

| Environment variable | Default | Effect |
| --- | --- | --- |
| `OMP_WEB_SESSION_HOST` | Panel setting, initially on | `1` forces separate hosts. `0` runs sessions in the companion, giving up process isolation and live handover. |
| `OMP_WEB_HOST_MEMORY_MB` | `4096` | Resident memory threshold in MiB for one Bun session process. Use a positive number. |

The watchdog checks the process every two seconds and stops it if it exceeds the threshold. External CLI processes and programs started by tools have their own memory usage. The watchdog cannot enforce a machine-wide limit or prevent a large allocation between checks. See [startup and process measurements](performance.md) for the cost of running multiple sessions.

One spare process with OMP loaded waits for the next OMP session, so opening one does not wait for the SDK. Another replaces it when a session takes it. A session with nothing to do keeps its process for 30 minutes. The companion keeps it longer for ongoing work: an open approval, a plan waiting for review, a queued message, a loop, a live call, a shared session or a background job of its shells. Sending another message starts a new process if needed. The conversation stays in the panel.

## Restarts and desktop updates

During **Restart companion** the old companion waits up to 15 seconds for commands in flight. It records the active sessions and their host connections in `<data dir>/host/handoff.json`. Each authenticated local connection uses a Windows named pipe or Unix socket. The new companion adopts the matching sessions and collects events buffered in the meantime. A host from an older build finishes the current work and retires when idle. If a host cannot be adopted, the companion can resume recently active sessions from saved state. Keep the entire data directory private, including host records and handoff data.

The installed desktop app copies Bun, the companion, its bundled dependencies and the dashboard into `<data dir>/session-runtimes/v<version>/` when it first needs a host for that release. Sessions do not wait for the copy, which can take minutes under an antivirus scanner: until it is complete they run from the installed app. The files have their own directory entries and contents, so an active process on Windows can keep the old runtime open during an update. The Windows shell starts it outside the companion's job. A later launch removes unused old copies when the app can tell which ones are still in use. Allow disk space for more than one version while older sessions finish.

An app update may need to pause work. Examples include a failed runtime copy, a host still starting, a host running from the install directory, or a host record the updater cannot read. The app notifies you when it pauses sessions. It saves the affected session IDs in `<data dir>/update-resume.json`. A new launch within ten minutes consumes that note and resumes them. If the note could not be saved or has expired, resume from the dashboard. Never resubmit a prompt without checking what the engine finished.

**Quit** stops the companion, hosts and their tools, and saves active sessions as paused. Closing the window leaves them working. A host that loses its companion waits for reconnection, then exits after ten minutes of inactivity or an hour without events during a turn. Startup also stops hosts left without a valid handoff. A forced OS shutdown can interrupt cleanup.

## Developer checks

- `companion/engines/index.mjs` registers the four engine adapters and publishes their capabilities. Each adapter supplies model choice, configuration, launch, history and command behavior. The session queue and handover code use that common interface.
- `companion/omp/omp-compat.mjs` maps OMP's internal modules. Keep version-specific paths there when updating the SDK.
- **OMP SDK compatibility** runs daily at 04:27 UTC and on manual dispatch. It installs the newest SDK in the CI checkout and runs `node scripts/check-omp-sdk.mjs` against a temporary local provider. The check creates a real SDK session, sends a prompt, stops the session and resumes it. It requires Bun and uses isolated state. It leaves the release lockfile unchanged.
- `companion/session-host/host-client.mjs` owns the connections. `session-host-main.mjs` owns each runner. `session-handover.mjs` attaches, detaches and retires hosts. `session-runtime.mjs` prepares the desktop runtime copy. Treat `<data dir>/host/host.log` as private when diagnosing launch failures.

[Desktop updates](desktop-app.md) · [Development](development.md) · [README](../README.md)

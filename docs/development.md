# Development

Use Node 24 with npm and Bun 1.4.4, matching the desktop test matrix. Work with a temporary data directory and a free port whenever testing a second companion. For example, in a POSIX shell run the following from the checkout.

```sh
export OMP_WEB_DATA_DIR="$(mktemp -d)"
export OMP_WEB_PORT=24895
export OMP_WEB_NO_OPEN=1
export OMP_WEB_NO_UPDATE=1
npm ci
npx playwright install chromium
node --test --test-concurrency=1 "tests/*.test.mjs"
```

The browser fixtures also accept `OMP_TEST_CHROMIUM` pointing to an installed Chromium. On a new macOS checkout, run `node scripts/stage-runtime.mjs` to prepare Tauri's runtime resources. On both desktop targets run `cargo test` from `src-tauri/`. The [desktop guide](desktop-app.md) covers packaging and releases. See [iOS](ios.md) for Xcode, signing and physical-device checks.

## Runtime

- `companion/server.mjs` exports `createCompanion()`. The executable entry hands off to Bun. Tests can import it from Node and inject a scripted engine. Each companion owns its own context, store, listeners and lifecycle. HTTP dispatch in `router.mjs` checks Host and Origin before authentication. Full access is the default requirement for new routes. Grant read access explicitly in `access.mjs` after checking for side effects.
- `database.mjs` opens the versioned SQLite store and workspace lock. `store.mjs` owns migration, transactional saves and message paging. The application stores session summaries separately from ordered messages. Search indexes are derived data. See [recovery](data-and-recovery.md) and [performance](performance.md).
- `engines/index.mjs` defines the registry. Adapters choose models, configure sessions and declare capabilities. `runner.mjs` applies engine events. `session-command.mjs` handles common commands. `omp-compat.mjs` maps private OMP imports. The nightly SDK compatibility workflow runs `node scripts/check-omp-sdk.mjs` against a local provider and the newest SDK.
- `desktop/host.mjs` runs the companion and communicates with the Tauri shell over standard input and output. The shell starts the session processes. See [process ownership, update handover and recovery](session-hosts.md).
- `local-dist/` contains the editable browser source. Serve it directly. Top-level JavaScript files use relative imports. The companion pins the module graph to a content-derived path so a tab cannot silently mix releases. The test-only VM harness uses esbuild in memory. Playwright tests run the shipped modules directly.
- Keep interactive surfaces in `local-dist/layers.js`. Route actions through the main click dispatcher. Check keyboard focus, Escape, a narrow viewport and a full desktop window. Exercise rendered behaviour in tests.

## Shared protocol

`companion/protocol.json` is the versioned schema for state, revision cursors and error envelopes. The server advertises the core protocol and capabilities in response headers and serves the schema at authenticated `GET /api/protocol`. Browser and iOS requests include `X-OMP-Protocol` and `X-OMP-Capabilities`. Older iOS versions may omit both.

After changing the protocol, run `node scripts/ios-protocol.mjs`. Commit both the generated Swift constants and `local-dist/protocol.js` alongside the schema. No build step is needed to serve the browser. The schema's examples array holds the full state, a delta against that state, a page and an error in that order. Node validates the document as served, checks live replies and exercises the browser merge. Swift tests decode and merge the same examples.

A client requests a single-use ticket from `POST /api/stream-ticket`, opens `/api/stream` and sends the ticket through the WebSocket subprotocol. Each view supplies its session and last store and transcript cursors. The server uses the same delta implementation as HTTP. A cursor that no longer fits gets a fresh snapshot. Clients fall back to `/api/state` if the stream cannot open. Message pages use `GET /api/sessions/{id}/messages`. Historical pages have their own cursors and do not replace live revisions.

Changes to authentication need coverage for read-only requests, revoked credentials, existing connections, proxy headers and legacy clients. Keep passwords, access tokens and transcript text out of URLs, error traces and audit entries.

[Back to the README](../README.md)

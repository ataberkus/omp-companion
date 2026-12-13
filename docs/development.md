# Development

```sh
node --test "tests/*.test.mjs"
```

`companion/` is the server; it runs on Bun (`node companion/server.mjs` starts it under Bun) and stays importable by Node for the tests. `companion/server.mjs` is the entry point and public API: `createCompanion()` builds one shared context per companion and wires the domain modules beside it into it (`store.mjs` persistence, `runner.mjs` live sessions, `session-command.mjs` session commands, `settings.mjs`, `workspaces.mjs`, `screen.mjs` and the rest, each with a header saying what it covers), with the HTTP routes in `companion/routes/` dispatched by `companion/router.mjs`. `local-dist/` is the prebuilt dashboard, which you edit directly because the frontend source isn't in this repo. `src-tauri/` is the Tauri shell for the Windows and macOS app; it starts the bundled Bun with `desktop/host.mjs`, which runs the companion and talks to the shell over stdin/stdout (on macOS after `desktop/shell-env.mjs` has read the login shell's environment). Sessions run in-process through OMP's SDK (`companion/omp.mjs`): each one is an OMP `AgentSession` built with OMP's own CLI option builders, so launch flags, resume and continue behave as in `omp`, and hosted with OMP's in-process controllers for dialogs, side questions, subagents, prompt results, settling and goals (plus plan mode and OMP's own `/goal` host when the SDK ships them; otherwise `companion/plan-host.mjs` and `companion/goal-host.mjs` host them). Terminal-UI commands run through the hosts listed in `companion/command-hosts.mjs`, whose header documents the host contract; `companion/custom-ui.mjs` bridges `ctx.ui.custom` components to the dashboard's terminal panel. `companion/omp-sdk.mjs` chooses the SDK copy sessions load and installs the release matching the `omp` CLI. Error messages that mention RPC refer to the plan/goal hosts, which OMP ships under `modes/rpc/`.

**Not supported:** attaching to already-running terminal sessions and automatic Git merges.

[← Back to the README](../README.md)

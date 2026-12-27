# Recurring tasks and spending limits

Open **⋯ → App and PC → Tasks & budgets** in a session or use **Settings → Scheduled work**. On iOS open **Engines and tasks**. A task runs with the selected session's permissions. Use a dedicated session if you want its context and working folder kept separate.

1. Choose a session in OMP, Claude Code, Codex or Antigravity. Save the task name, exact prompt and interval in minutes. Choose the first run or leave it blank to wait one interval. Zero minutes creates a webhook-only task.
2. Check the next run and last delivery status. A busy session keeps a due task waiting. When the companion restarts, a missed task runs once and advances to the next future interval. The companion checks due tasks every 15 seconds.
3. Use **Pause**, **Enable**, **Run now** or **Delete task**. If the session changes engines, recreate the task for the selected engine. A failed or interrupted dispatch may already have reached the engine. Check the conversation before retrying. A sent prompt can still fail later in the engine.

## A key for one task

Choose **Create webhook key**. Save the authorization header in the calling service's secret store. The companion keeps a digest and displays the key once. Use the URL shown in the task. The URL contains only a task ID. Use HTTPS outside loopback.

```sh
curl --request POST "$COMPANION_URL/api/hooks/$TASK_ID" \
  --header "Authorization: Bearer $TASK_KEY"
```

An accepted trigger returns HTTP 202. The body is ignored and cannot change the prompt, session or engine. A dashboard token does not authorize a webhook. A task key cannot access the dashboard or run a different task. **Replace key** invalidates the previous one. **Revoke key** disables external triggers without cancelling scheduled runs. Protect webhook keys because each successful call can start billable work.

## Spending limits

Set daily and monthly amounts in USD. A zero disables that limit. The companion uses the computer's local day and month and hourly cost records. Reported spend is reconciled with the Spend ledger and OMP statistics. At 80% of either limit the panel warns you. At 100% it holds automatic work including recurring tasks, webhooks, queued follow-ups and quota transfers. Manually submitted work requires an explicit confirmation for that request. When spending falls below the limit, overdue scheduled tasks can run again.

This is a guard on dispatch. A turn already running can continue to accrue cost, an engine may report late or omit a price, and an hourly bucket can straddle midnight in some time zones. Missing charges are identified as unavailable. An engine's subscription and actual invoice remain the provider's responsibility. Use provider-side limits when a strict ceiling is required.

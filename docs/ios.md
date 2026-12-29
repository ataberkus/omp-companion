# iPhone and iPad app

OMP Control runs on iOS and iPadOS 17 or later. The SwiftUI app uses the same companion as the browser. A 1.x phone can still connect to a 2.x companion with its existing credential. Install the updated app for the controls below.

## Pair a device

1. Connect the phone and computer to the same tailnet. In the dashboard, open **Settings → Manage devices** with full access.
2. Name the phone and choose **Read-only** or **Full access**. Read-only devices can follow conversations and search messages. Sending prompts, changing settings, downloading private attachments, registering for push and controlling the screen require full access.
3. Choose **Create device token** and scan the QR code in **Add host** on the phone. The dashboard shows the credential once, both as text and inside the QR code. Keep both private. **Copy address only** leaves the token out of the link. For manual setup, enter the address and token separately.
4. Use **Settings → Device access** to see last use, review recent actions or revoke another device. A shared 1.x credential appears separately. Replace it on every phone that uses it before revoking it.

The app keeps credentials in the iOS Keychain, masks the app switcher and can require Face ID or Touch ID. It accepts MagicDNS names, Tailscale addresses and HTTPS URLs from `tailscale serve`. Plain HTTP to a tailnet IP or `*.ts.net` stays inside WireGuard. The app asks before sending a credential over ordinary HTTP outside the tailnet or loopback. If a paired address stops working, it can try another known tailnet or HTTPS address for the same companion. It never switches to an unencrypted LAN address automatically.

## Use a session

- **Sessions → Group by → Inbox** shows each conversation once. Filter by **Needs you**, **Working** or **Recent**. Questions and plans appear ahead of errors, completed work to review and unread updates. New installations open in Inbox; existing installations keep their saved grouping.
- In **Needs you**, answer a short question in the row by tapping an option, **Yes** or **No**. **Answer** opens the session for longer questions. A failed session offers **Try again**, a plan **Review plan**, and finished work **Mark as done**.
- The field at the bottom of the inbox starts a session: pick the workspace, type the first message and tap **Start**. The slider button opens **New Session** with your text and every option.
- In a session, a question sits on top of the message field in one box. Tap an option, or type your own answer and send it.
- Tap **×** on a notice above the conversation to close it on this phone. A closed **OMP config** warning stays closed in every session until its text changes.
- **Search messages** in Sessions searches panel conversations and the engines’ histories. The progress indicator tracks indexing. A result opens the message with earlier and later pages. Use **Jump to latest** to return to the live transcript. The app resumes streaming from its last revision after a disconnect and polls when streaming is unavailable.
- Reopening a conversation restores your reading position, including pages outside the latest 80 messages. Use **Show newer messages** to continue from an older page or **Jump to latest** to rejoin the live conversation. If the phone cannot load your saved position, it keeps that position for another attempt.
- **Changes → Turns** lists the files captured for each turn, along with excluded paths and capture warnings. Undo or redo a single file or the whole available set. Newer edits require a separate confirmation. Review the conflict list before allowing an overwrite.
- **New Session → Isolate in Git Worktree → Configure worktree setup** saves a setup command, ignored files and port pool for the selected project. Review suggestions from the repository before approving them. The first message waits for setup. Tap the setup status for output, retry or **Continue anyway**.
- **Changes → Worktree** checks for a GitHub pull request. Install GitHub CLI on the computer and sign in with `gh auth login` first. Confirm before publishing a branch and opening a PR. Read checks and reviews here or send failed CI logs and comments to the session. Merge separately.
- **⋯ → Engines and tasks** compares engines in separate folders, opens a read-only review, configures a one-time quota transfer and manages recurring tasks. Review diffs before choosing which result to keep. Transfers are off by default. Use the Handoff tab to approve possible charges on a pending transfer. A webhook key only starts its saved task. Save it when issued or replace it later.
- **Settings → Spending limits** sets daily and monthly USD limits. The app warns at 80%. At the limit the companion pauses automatic work and asks before manual sends. Some engines do not report cost.
- The composer supports steers, queued messages, photos, PDFs, slash commands, file references and Enhance. Long-press a diff line to comment, then use **Request changes**. Viewed flags and draft comments stay on the device. The Screen page requires the computer’s screen-sharing switch.

## Offline queue

The phone holds up to 25 pending messages and 45 MB of attachments per host, encrypted and excluded from backups. Once the computer answers, the app delivers them in order. If the connection failed before a message could reach the computer, the active, unlocked app retries with increasing delays up to 30 seconds, even when there are no new messages in the session. If the computer may have received a message, the app keeps it above the composer for **Send now**, **Edit** or **Delete**. Check the transcript before resending. Only an explicit budget refusal before dispatch can offer a confirmed retry. Notification actions never enter the outbox.

## Notifications and Live Activities

Local notifications work while the app is open and during iOS background refresh. A companion configured for Apple Push Notification service (APNs) can also reach a terminated app when a panel turn finishes, fails, asks a question or has a plan to review. Tapping a terminal alert opens the matching history even when the session has no panel entry.

For direct push, create an APNs key in Apple Developer under **Certificates, Identifiers & Profiles → Keys**. Set `APNS_KEY_ID` and `APNS_TEAM_ID` on the computer running the companion. Set `APNS_KEY_FILE` to the downloaded `.p8` path or supply its PEM text as `APNS_KEY`. Use `APNS_TOPIC` only when the app bundle ID differs from `dev.omp.companion`. Restart the companion after changing these settings. No shared push server is involved.

- Allow notifications on the phone. Each saved host receives its own registration via `POST /api/push/register`. Disabling notifications or removing a host withdraws the phone’s alert registration. The companion keeps up to 20 phone tokens in `push-devices.json` and removes registrations rejected by Apple or revoked from Device access.
- Expand a supported request on the lock screen to approve or type a reply. iOS requires device authentication. The app checks its own lock and reloads the current request before submitting it. Each action expires after ten minutes. Replacing or answering the request invalidates its action immediately. Secret fields, complex forms and alerts redacted by the app lock require opening the session.
- Open a running session to start a Live Activity when enabled in iOS. It shows elapsed time and status without session titles or chat content. A separate per-activity APNs token lets the companion end the display while the app is suspended, including when you press **Stop** on the computer. Each token follows one run, so a delayed update for that run leaves the next run alone. Without APNs, reopen the app to refresh stale status.

## Build and verify

Install [XcodeGen](https://github.com/yonaskolb/XcodeGen) on a Mac. From `ios/`, run `xcodegen generate` and open `OMPCompanion.xcodeproj` with Xcode 15.4 or later. Choose the same team for the app and the `OMPActivity` extension. The app requires Push Notifications and the activity extension uses `dev.omp.companion.activity`. Debug uses Apple’s sandbox. TestFlight and App Store builds use production.

The app logic lives in `ios/OMPCompanionKit`. The [iOS tests workflow](../.github/workflows/ios-tests.yml) runs its tests on a simulator, with networking stubbed through URLProtocol. Use a signed device to verify cold-start notification taps, lock-screen authentication, replies and Live Activity delivery. The [TestFlight workflow](../.github/workflows/ios-testflight.yml) prepares the two provisioning profiles with `ios/scripts/testflight.mjs` and uploads an archive after the iOS tests pass for a qualifying push to main. It can also run manually.

The English and Turkish string catalogs are in `ios/OMPCompanion`. New controls use English. Server responses stay in the language sent by the companion. See the [capture guide](screenshots/ios/README.md) for the screenshot list.

[← Back to the README](../README.md)

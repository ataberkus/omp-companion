# Devices and remote access

## Pair a device

1. Open **Settings → Notifications & editor → Manage devices** on a computer or device with full access.
2. Choose a companion address the new device can reach. For Tailscale Serve, use its `https://` address. Enter a device name and choose **Read-only** or **Full access**.
3. Choose **Create device token**. Scan the QR code in OMP Companion on iOS, or open the address in a browser and paste the token at sign-in. The panel shows the token once. Keep the QR code private too.
4. Reopen **Manage devices** to check when the new device last connected. To replace a lost token, revoke that row from a different full-access device and pair again.

| Access | What it permits |
| --- | --- |
| Read-only | Follow sessions, read transcripts and history, search and receive live updates. Conversations can contain private material. |
| Full | Run agents and shell commands, manage devices, and use files and settings. A full device can also use **Screen** when the PC has enabled sharing. |

The companion enforces these permissions on the server. A read-only device cannot open private attachments, request a screen ticket or change the computer. Revoking a paired device closes its active streams and screen connection and removes its push registrations. Other devices keep their own tokens.

**Recent activity** shows the last 100 audit entries. Entries identify the device, operation, time, HTTP status and session when known. The audit trail omits prompts, replies, credentials and command output. Device activity records the last request at most once per 30 seconds.

A copied address contains no credential. Browser sign-in uses tab storage. The iOS app keeps its credential in Keychain. On a 1.x upgrade the old shared connection token still works, including in an existing iOS installation. It appears as **Shared connection token (1.x)**. Pair those devices individually before revoking it. The desktop window keeps a separate credential. The companion retains the original connection-token file for rollback. Changing a configured password also invalidates device tokens created under it. Pair those devices again.

## Choose the network

Keep the companion port private. The desktop app listens on loopback and, when available, the computer's Tailscale address. **Allow phones on my network** also opens the LAN listener. A plain LAN connection uses HTTP and carries credentials without transport encryption.

- On a direct Tailscale connection, the default trusts other members of your tailnet. Set `OMP_WEB_TAILNET_LOGIN=1` to require a login there and use distinct device permissions.
- `OMP_WEB_PASSWORD` sets the computer's sign-in credential. Keep it private. A person who knows it has full access.
- `OMP_WEB_NO_TOKEN=1` puts the computer's token in the dashboard page, giving full access to anyone who can reach it. A configured password overrides this option. Leave automatic sign-in off for devices that need separate permissions.
- Reverse proxies require login by default. Forwarded addresses never qualify for direct tailnet sign-in. Host and Origin checks also apply to WebSocket upgrades.

## Install the web app and turn on push

Browsers require a secure context for service workers and Web Push. A plain HTTP LAN address cannot provide them. Loopback is a browser exception on the computer itself. To use HTTPS on your phone, sign in to Tailscale on both devices and run this on the companion computer. Substitute your companion's port if it differs.

```sh
tailscale serve --bg http://127.0.0.1:4545
```

Use the HTTPS address printed by Tailscale. Leave the trailing path at the site root. The companion recognizes the computer's own MagicDNS name on HTTPS port 443 when Tailscale Serve connects over loopback. Keep `tailscale status` available on the companion computer. Use **Serve** within your tailnet and keep router port forwarding and public Funnel access off.

1. Sign in on the HTTPS page with a full-access token or password.
2. Open **Settings → Notifications & editor → Install app & web push**. Use **Install app** when available or the browser's own install menu. On iPhone or iPad, use **Share → Add to Home Screen** in Safari, then launch the installed app.
3. Choose **Enable web push**, grant notification permission, then choose **Send test**. If the browser blocked the request, allow notifications for this site in the browser's settings first.
4. **Disable web push** removes this browser's subscription. Clear subscriptions before moving a browser to another device identity.

The companion encrypts a session ID and status and sends them through the browser vendor's push service. It uses a local application key pair stored in the workspace database. No shared Control Room push server is needed. The notification leaves conversation text off the lock screen. Open it to return to the session. Delivery depends on the companion running, internet access, browser support and system notification settings.

The service worker provides an offline recovery page. It never stores dashboard HTML, API responses or conversation data in Cache Storage. The live dashboard resumes its state stream after a disconnect and falls back to polling when a proxy cannot upgrade WebSockets.

[Back to the README](../README.md)

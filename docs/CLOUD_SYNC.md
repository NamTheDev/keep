# Cloud synchronization

The only public frontend is https://namthedev.github.io/keep/. The production API is https://homeserver.tailbf4657.ts.net:10000 with persistent SQLite and WebSocket sync. Its root redirects to the Pages site. The Pages build injects the public API base URL. Local development without cloud configuration remains local-only.

## Authentication
The public deployment requires an owner-held workspace creation code. Pairing and recovery use separate credentials. The API has rate limits and a configurable deployment-wide cap (default five workspaces), reusable pairing token, independent device sessions and display-once owner recovery key. Workspace access remains private. Pairing and recovery still require their respective credentials. The cap is a temporary hosting-abuse safeguard, not a limit on notes within a workspace. HTTPS requests use explicit bearer authorization with credentials omitted. WebSockets check the exact Pages origin and authenticate via the first frame, not a URL query string. CORS permits only the configured origin. Session bearer is kept in a separate IndexedDB store and excluded from note exports. GitHub Pages project paths share an origin; scripts from other apps on the same hostname must be trusted. HttpOnly cross-site cookies are not used because third-party cookie restrictions make them unreliable.

## Sync, Disconnect and Takedown

Settings offers three separate activation paths while local-only: Create with a creation code, Join with a sync code, or Recover with an owner recovery key. While a workspace is linked, these options are unavailable. Disconnect and keep a local copy before linking another workspace. Reconnect is separate from owner-only sync-code replacement, which signs out paired devices. Owner-only Delete cloud workspace is under Workspace management. Disconnect revokes the current device session without deleting the workspace; local notes and the detached journal are retained. Deleting the cloud workspace requires the owner recovery key and deletes the cloud workspace for all devices, retaining a local copy on the initiating device. Conflicts and pending edits are retained in the detached journal; export JSON before leaving to retain a portable copy.

## Retention and maintenance

Production defaults to **90 days without authenticated device activity**, including heartbeat. The optional **30-day successful-sync policy** counts a successful snapshot, resume, or accepted note operation (not logins or heartbeat), starting from creation if no sync is recorded. On first activation of the 30-day policy the server grants every existing workspace a full 30 days; restarts do not reset that grace. The selected policy is displayed in Cloud Sync settings, before and after linking.

Cleanup runs at backend startup, hourly, and before workspace creation, pairing or recovery. Cascading foreign keys remove data and credentials for the expired workspace and its open sync connections close. Expiry ends cloud sync; it does not send note deletions or erase browser copies, portable exports, or independently kept backups. Use **Keep a local copy** to detach an expired workspace. The deployment-only KEEP_RESET_ID is unrelated to retention; do not set it in production.

Saved note changes use WebSocket events, revision cursors, acknowledgements, and conflict preservation. The active journal uses localStorage for optimistic notes and pending operations; the separate IndexedDB note/outbox prototype is not yet wired into the live client. Web Locks prevent simultaneous writers across tabs. Keep the original local-only data and export backups before importing important notes. No end-to-end encryption, offline app-shell guarantee, automatic history compaction or automated backup/restore guarantee yet.

## Verification
CI tests the cross-origin Pages-style frontend against a separate Bun backend, pairing two browser contexts, bidirectional saved-note propagation and revocation. Public smoke tests verify the Pages feature configuration, API health, redirect and CORS. Old provider data has not been migrated. If an old session is unreachable, export backup JSON, then use Settings → Keep a local copy to detach without contacting the old server. Review the locally retained notes before explicitly creating a new workspace. Do not clear browser storage. Browser storage cannot cross origins automatically.

### Targeted Undo

A compatible server advertises `targetedUndo` in its ready frame. Undo references the original accepted operation; the server checks device, workspace, note identity, and the affected state history in its transaction before reversing only archive/trash flags. A deleted or changed note is rejected. Undo requests are idempotent and persisted separately from the old mutation queue for rollback compatibility. Older backends do not expose cloud Undo; manual Restore remains available.

## Private workspace administration

Serve the dashboard only via Tailscale Serve, on a separate HTTPS port without Funnel. The Compose service publishes the admin listener at 127.0.0.1:5840 and does not start it unless KEEP_ADMIN_OWNER_LOGIN names the authorized tailnet user. Set KEEP_ADMIN_ORIGIN to the exact private HTTPS origin, including its port (no trailing slash). Never expose this listener directly or proxy it through the public API. It trusts Tailscale Serve’s sanitized identity header, and denies requests without the exact configured login. Treat other processes on the homeserver as trusted.

The overview shows workspace IDs, nonsecret creation references, first created, last successful sync, last authenticated, estimated expiry, and live record counts. A creation reference is assigned only when a single-use creation code allocates a workspace; the code itself is never shown. The session view shows derived references, role, first linked when known, last authenticated and authorization state. It never shows notes, tokens, credential hashes, raw device IDs or IPs. Current dashboard scope is inspection only; deletion remains in the workspace owner’s Cloud Sync settings or the inactivity policy.

## Homeserver operation

Run the API-only Compose service with a protected deployment environment containing `KEEP_CREATE_SIGNING_KEY` (64 hex characters from 32 cryptographically random bytes; shared securely with NamBot’s local signing-key file) and a server-local `KEEP_DATA_DIR` writable by the container user. The listener is loopback-only at `127.0.0.1:5820`; Tailscale Funnel exposes it on HTTPS port 10000. Keep creation codes, session credentials, recovery keys and database files out of Git. Do not set `KEEP_RESET_ID` in production maintenance.

Before changing the public route, verify local health and CORS, guest rejection, authenticated read/write, and the WebSocket path. Pause public traffic with `sudo tailscale funnel --https=10000 off`. This does not delete the database. Re-enable only after a successful local verification.

NamBot’s private guild command `/keep-code` is the only supported issuer. Each signed code expires after 10 minutes. The API validates its signature and expiry and records only its hash in the same SQLite transaction that creates the workspace. Concurrent submissions cannot allocate two workspaces; existing workspaces, pairing codes, and recovery keys are unchanged. The previous reusable code is invalid. Treat the fresh code like a password until it is used or expires. Only share pairing codes when inviting a device to an existing workspace.

Choose **Delete server copy** on the workspace’s row to delete immediately; there is no confirmation screen. If the dashboard has been open more than five minutes, reload it before deleting. The private dashboard deletes only that workspace’s server copy and revokes its sync sessions. Notes already on devices and independent backups are not removed. This is not a secure erase of storage media.

# Cloud synchronization

The only public frontend is https://namthedev.github.io/keep/. Railway is a backend API and WebSocket service, with persistent SQLite. Railway's root redirects to the canonical Pages site. The Pages build injects the public API base URL. Local development without cloud configuration remains local-only.

## Authentication
Credential-free workspace creation with rate limits and a configurable deployment-wide cap (default five workspaces), reusable pairing token, independent device sessions and display-once owner recovery key. Workspace access remains private. Pairing and recovery still require their respective credentials. The cap is a temporary hosting-abuse safeguard, not a limit on notes within a workspace. HTTPS requests use explicit bearer authorization with credentials omitted. WebSockets check the exact Pages origin and authenticate via the first frame, not a URL query string. CORS permits only the configured origin. Session bearer is kept in a separate IndexedDB store and excluded from note exports. GitHub Pages project paths share an origin; scripts from other apps on the same hostname must be trusted. HttpOnly cross-site cookies are not used because third-party cookie restrictions make them unreliable.

## Sync, Disconnect and Takedown

Settings exposes Sync, Disconnect while connected, and owner-only Takedown. Sync creates, joins or reconnects to a private workspace. A recovery key restores owner access. Disconnect revokes the current device session without deleting the workspace; local notes and the detached journal are retained. Takedown requires the owner recovery key and deletes the cloud workspace for all devices, retaining a local copy on the initiating device. Conflicts and pending edits are retained in the detached journal; export JSON before leaving to retain a portable copy.

## Retention and maintenance

A workspace expires after 90 days without authenticated device activity. Cleanup runs at backend startup, hourly and before workspace creation, joining or recovery. Cascading foreign keys remove notes, revisions, tokens, sessions and other workspace records. An authenticated connection (including heartbeat) counts as activity. Expiration does not erase existing browser copies. The deployment-only KEEP_RESET_ID applies a transactional reset once per ID, retaining the database schema and recording the reset ID; restarting with the same ID does not delete new data.

Saved note changes use WebSocket events, revision cursors, acknowledgements, and conflict preservation. The active journal uses localStorage for optimistic notes and pending operations; the separate IndexedDB note/outbox prototype is not yet wired into the live client. Web Locks prevent simultaneous writers across tabs. Keep the original local-only data and export backups before importing important notes. No end-to-end encryption, offline app-shell guarantee, automatic history compaction or automated backup/restore guarantee yet.

## Verification
CI tests the cross-origin Pages-style frontend against a separate Bun backend, pairing two browser contexts, bidirectional saved-note propagation and revocation. Public smoke tests verify the Pages feature configuration, API health, redirect and CORS. Owner recovery or a pairing token is required to move an existing Railway-origin session to Pages; credentials and browser storage cannot cross origins automatically.

### Targeted Undo

A compatible server advertises `targetedUndo` in its ready frame. Undo references the original accepted operation; the server checks device, workspace, note identity, and the affected state history in its transaction before reversing only archive/trash flags. A deleted or changed note is rejected. Undo requests are idempotent and persisted separately from the old mutation queue for rollback compatibility. Older backends do not expose cloud Undo; manual Restore remains available.

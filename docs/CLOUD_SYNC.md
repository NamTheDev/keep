# Cloud synchronization

The only public frontend is https://namthedev.github.io/keep/. Railway is a backend API and WebSocket service, with persistent SQLite. Railway's root redirects to the canonical Pages site. The Pages build injects the public API base URL. Local development without cloud configuration remains local-only.

## Authentication
Credential-free workspace creation with rate limits and a configurable deployment-wide cap (default five workspaces), reusable pairing token, independent device sessions and display-once owner recovery key. Workspace access remains private. Pairing and recovery still require their respective credentials. The cap is a temporary hosting-abuse safeguard, not a limit on notes within a workspace. HTTPS requests use explicit bearer authorization with credentials omitted. WebSockets check the exact Pages origin and authenticate via the first frame, not a URL query string. CORS permits only the configured origin. Session bearer is kept in a separate IndexedDB store and excluded from note exports. GitHub Pages project paths share an origin; scripts from other apps on the same hostname must be trusted. HttpOnly cross-site cookies are not used because third-party cookie restrictions make them unreliable.

## Sync and Takedown

Settings exposes only Sync and (while connected) Takedown. Sync with an empty code creates a private workspace and issues a shareable sync code; a valid sync code joins an existing workspace, and an owner recovery key restores owner access. Sync while connected reconnects and lets owners explicitly rotate the sync code (revoking previous paired devices). Conflicts remain preserved and can be reviewed through Sync. Takedown requires confirmation: owners must also supply their recovery key to delete the workspace for all devices; other devices disconnect only. The existing local-only workspace is restored and the detached cloud cache retained; export a JSON backup before takedown to keep an accessible copy of cloud notes.

Saved note changes use WebSocket events, revision cursors, acknowledgements, and conflict preservation. The active journal uses localStorage for optimistic notes and pending operations; the separate IndexedDB note/outbox prototype is not yet wired into the live client. Web Locks prevent simultaneous writers across tabs. Keep the original local-only data and export backups before importing important notes. No end-to-end encryption, offline app-shell guarantee, automatic history compaction or automated backup/restore guarantee yet.

## Verification
CI tests the cross-origin Pages-style frontend against a separate Bun backend, pairing two browser contexts, bidirectional saved-note propagation and revocation. Public smoke tests verify the Pages feature configuration, API health, redirect and CORS. Owner recovery or a pairing token is required to move an existing Railway-origin session to Pages; credentials and browser storage cannot cross origins automatically.

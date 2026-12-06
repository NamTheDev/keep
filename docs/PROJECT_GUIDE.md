# Project guide

**Website:** https://namthedev.github.io/keep/

A local-first notes app with a compact, Catppuccin, dark-first Bootstrap 6-based interface. It runs in the browser and supports optional cloud synchronization through a separate homeserver API.

## Using keep

Use the quick composer to capture notes; create notes/checklists, switch grid/list view, manage backups and open Settings from the navigation. Search stays next to the current view title. The top navigation includes All Notes, Reminders, Archive, Recycle Bin, Labels, and Data & help. Controls wrap on narrow screens.

Features include editing, pinning, colors, labels, reminders, checklists, duplication, archive/trash, and JSON backup import/export. New workspaces start with no notes or labels; existing stored notes are preserved. Import and export are under Data & help. Note cards provide direct Edit, Color, Reminder, Labels, Archive, Copy and Move to Recycle Bin icons, with no overflow menu. Recycle Bin cards retain Restore and Delete permanently. Undo reverses only the affected note's archive/trash state. Cloud Undo is available with a compatible connected server and is confirmed only after its conditional inverse is accepted; conflicts are rejected without overwriting edits. Duplicate note preserves content, labels, reminders and archive membership, resets pin state, and regenerates note/item IDs and timestamps. The empty-state wording is intentional. Appearance preferences are in **Settings**. Keep uses one sync tab per browser profile; if another Keep tab is handling sync, close it and retry in the current tab. Error popups appear at the top. Keyboard shortcuts include Ctrl+K for search, Ctrl+Enter to save, and N outside text fields to create a note.

## Privacy and compatibility

Notes and settings stay in this browser's `localStorage`; no account is needed; optional Cloud Sync is configured in Settings. The existing storage key and migration path are intentionally retained so existing users do not lose notes. Clearing site data can permanently erase notes; export a JSON backup first. In-app reminders do not issue system notifications.

## Design system

Keep uses the Catppuccin Bootstrap design system: Source Sans 3, Material Symbols Rounded, fixed dark theme, compact spacing, 10px card rounding, hybrid tonal/outlined surfaces, and no UI animations. The theme and layout are maintained locally. The locally vendored Bootstrap 6.0.0-alpha.2 CSS loads before the shared override. Browser support requires Chrome/Edge 138, Firefox 147, or Safari 26. The icon font loads from Google Fonts, with sans-serif fallback; the favicon is a separate graphic.

## Source organization

See [Architecture](ARCHITECTURE.md). The entrypoint `src/main.ts` coordinates state and events. Note model/storage, filtering, cards and backups live in `src/features/notes/`. Layout, icons and composer helpers live in `src/ui/`; reusable escaping/date formatters live in `src/utils/`.

## Development

Requires Bun 1.1+.

```sh
bun install
bun run dev
bun run typecheck
bun run build
```

The production build in `dist/` is published by [GitHub Pages Actions](../.github/workflows/deploy-pages.yml). `server.ts` runs the homeserver backend in API-only mode and also supports local development. The [UI verification](../.github/workflows/ui-verification.yml) workflow exercises the browser on desktop and mobile. Source is MIT-licensed; see [CREDITS.md](../CREDITS.md) and [AI_DISCLAIMER.md](../AI_DISCLAIMER.md).

The canonical frontend is [GitHub Pages](https://namthedev.github.io/keep/). The homeserver serves only the production API; see [cloud synchronization](CLOUD_SYNC.md).

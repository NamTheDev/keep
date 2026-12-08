# keep architecture

## Frontend

- `src/theme.js` — runs before CSS, reads the browser-local theme preference (defaults to Dark), sets Bootstrap and browser color-scheme signals, and adds Dark Reader’s Dynamic-mode opt-out in Dark only. The Settings selector updates those signals immediately.

- `src/main.ts` — stateful application coordinator: data mutations, commands, render updates, and event handlers.
- `src/features/notes/data.ts` — note types, defaults, local storage, and migration compatibility.
- `src/features/notes/selectors.ts` — pure note filtering and sorting.
- `src/features/notes/note-card.ts` — stateless note-card rendering.
- `src/features/notes/backup.ts` — JSON backup download.
- `src/ui/shell.ts` — app layout and contextual controls; no redundant top menu/toolbar.
- `src/ui/icons.ts` — Material Symbols Rounded semantic icon mapping.
- `src/ui/quick-composer.ts` — standalone quick-composer DOM behavior.
- `src/utils/format.ts` — safe HTML escaping and date/time formatting.
- `src/bootstrap.min.css` — vendored Bootstrap 6 stylesheet.
- `src/style.css` — application-specific layout and component styling.
- `scripts/build.ts` — Bun JS bundling and versioned CSS/JS output.

## Boundaries

Do not make pure note helpers depend on the UI coordinator. Keep storage format and keys stable. Treat each UI command as one readable operation, with its related mutation and user feedback together. Remove obsolete desktop window-manager and app-menu handlers rather than keeping dead code. Avoid new application-wide dependencies for one feature.

## Verification

Run `bun run typecheck`, `bun run build`, and the Playwright UI workflow. Existing note editing, search, labels, import/export, checklist, reminders, archive/trash, keyboard shortcuts, stock Bootstrap light styling and mobile navigation must survive.

## Navigation and typography

Keep uses a fixed top navigation instead of a sidebar or mobile drawer. It groups note views with creation, layout and settings actions. Labels and Data & help expand on demand. Controls wrap on narrow screens. The content header contains the view title and search. Material Symbols Rounded and compact layout tokens carry across screen sizes.

## Bootstrap-first styling

Minimize custom CSS. Use native components and existing utilities directly in static and generated markup; the vendored stylesheet supplies the default colors, type, and component appearance. Local styles cover responsive layout, note colors, compact touch targets, and custom dialog geometry. Avoid reintroducing generic layout or appearance rules.

The frontend TypeScript configuration rejects unused local variables and parameters. Keep compatibility storage keys, current theme signals and shared vendored assets intact; the live cloud flow is exercised by dedicated transport and browser tests.

The canonical frontend is [GitHub Pages](https://namthedev.github.io/keep/). The homeserver serves only the production API; see [cloud synchronization](CLOUD_SYNC.md).

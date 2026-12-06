# keep architecture

## Frontend

- `src/main.ts` — stateful application coordinator: data mutations, commands, render updates, and event handlers.
- `src/features/notes/data.ts` — note types, defaults, local storage, and migration compatibility.
- `src/features/notes/selectors.ts` — pure note filtering and sorting.
- `src/features/notes/note-card.ts` — stateless note-card rendering.
- `src/features/notes/backup.ts` — JSON backup download.
- `src/ui/shell.ts` — app layout and contextual controls; no redundant top menu/toolbar.
- `src/ui/icons.ts` — Material Symbols Rounded semantic icon mapping.
- `src/ui/quick-composer.ts` — standalone quick-composer DOM behavior.
- `src/utils/format.ts` — safe HTML escaping and date/time formatting.
- `src/config.css` — locally maintained design configuration.
- `src/bootstrap.min.css` — vendored Bootstrap 6 stylesheet.
- `src/style.css` — application-specific layout and component styling.
- `scripts/build.ts` — Bun JS bundling and versioned CSS/JS output.

## Boundaries

Do not make pure note helpers depend on the UI coordinator. Keep storage format and keys stable. Treat each UI command as one readable operation, with its related mutation and user feedback together. Remove obsolete desktop window-manager and app-menu handlers rather than keeping dead code. Avoid new application-wide dependencies for one feature.

## Verification

Run `bun run typecheck`, `bun run build`, and the Playwright UI workflow. Existing note editing, search, labels, import/export, checklist, reminders, archive/trash, keyboard shortcuts, fixed native dark theme and mobile navigation must survive.

## Sidebar and typography

Both apps use the same navigation group classes, compact layout tokens and Material Symbols Rounded. keep groups Notes, Labels, Actions and Preferences in its sidebar. Only the view title and search remain in the content header; decorative kicker and duplicate creation controls were removed. On mobile, selecting a sidebar action closes the drawer.

## Bootstrap-first styling

Minimize custom CSS. Use native components and existing utilities directly in static and generated markup; shared theme values remain in config.css. Remaining local styles cover application-specific responsive geometry, component token overrides, dynamic colors where applicable, compact touch controls, dialogs, and interaction states that existing utilities cannot directly preserve. Avoid reintroducing generic layout or appearance rules.

The frontend TypeScript configuration rejects unused local variables and parameters. Keep compatibility storage keys, current theme signals and shared vendored assets intact; in-progress cloud modules are exercised by dedicated tests before integration.

The canonical frontend is [GitHub Pages](https://namthedev.github.io/keep/). The homeserver serves only the production API; see [cloud synchronization](CLOUD_SYNC.md).

The fullscreen workspace uses local shell.css and a stationary repository description. Stationary top navigation replaces the sidebar and its mobile drawer. Label and data actions use disclosures. Storage and cloud contracts are unchanged.

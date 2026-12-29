## 1. Tests

- [x] 1.1 Update `factory/scripts/monitor-server.test.ts` (`GET /` dashboard HTML test) to assert raw `canKill`/`hasTokens`/`hasLiveActivity` `.cap` chips are absent, `#view-cards` and `#view-timeline` live inside `#panel-sessions` and not `<header class="topbar">`, and `#provider-strip` renders clickable `provider-chip` toggle controls with `aria-pressed`.
- [x] 1.2 Add DOM tests in `factory/scripts/monitor-ui.test.ts` covering:
  - `#view-cards` / `#view-timeline` located inside `#panel-sessions`, absent from `<header class="topbar">`, hidden when switching to Runs/Digest tabs, and still toggling Cards vs Timeline.
  - Session cards omitting `.cap` elements and raw `canKill`, `hasTokens`, `hasLiveActivity` text while preserving `Kill` (disabled + `killReason`), `Peek`, `Open`, delivery metadata, and token/`Unavailable` tags.
  - `.provider-chip` buttons in `#provider-strip` rendering `<button type="button">` with `aria-pressed`, `.active` class, plain-text `title` tooltips across `available` (`ok`), `degraded`, `failed`, and `absent` modes (with and without status messages), toggle-on/toggle-off click filtering (including when the option must be added to `#filter-provider`), dropdown-to-pill synchronization, and hostile-string plain-text safety without HTML-injecting APIs.

## 2. Implementation

- [x] 2.1 Move `#view-cards` and `#view-timeline` (`.view-toggle`) out of `<header class="topbar">` and inside `#panel-sessions` toolbar in `factory/scripts/monitor-ui.ts`.
- [x] 2.2 Remove raw camelCase `.cap` chips (`canKill`, `hasTokens`, `hasLiveActivity`) from `renderCard(s)` and remove unused `.cap` CSS rules from `factory/scripts/monitor-ui.ts`.
- [x] 2.3 Upgrade `renderProviderStrip`, `setProviderFilter`, `formatProviderTooltip`, `onFilterChange`, and `.provider-chip.active` CSS in `factory/scripts/monitor-ui.ts` so every provider pill is a `<button type="button">` with `aria-pressed`, contrast-safe `.active` style, plain-text `title` tooltip, bidirectional `#filter-provider` sync, and strict `textContent`-only DOM construction.
- [x] 2.4 Verify `bun run check` and `bun test --timeout 30000 scripts/monitor-ui.test.ts scripts/monitor-server.test.ts` pass inside `factory/` and mark all tasks complete.

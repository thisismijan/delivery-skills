# Design: Compact Header, Clean Session Cards, and Clickable Provider Filter Pills

## Context

`factory/scripts/monitor-ui.ts` renders the single-file localhost Mission Control dashboard (`renderMonitorHtml`). Three layout and interaction improvements are scoped to MUX-7 without modifying `#kpi-tokens`, `#kpi-monthly-usd`, or `renderRunCard`:

1. Header compactness: `#view-cards` and `#view-timeline` apply only to the Sessions tab (`#panel-sessions`), yet currently live in `<header class="topbar">`.
2. Clean session cards: `renderCard(s)` currently appends three raw `.cap` spans (`canKill`, `hasTokens`, `hasLiveActivity`), duplicating information already represented by the `Kill` button disabled state / `killReason` tooltip and the token / `Unavailable` pill.
3. Interactive provider pills: `#provider-strip` renders `.provider-chip` elements without `aria-pressed`, without an active contrast-safe `.active` style, without always-present plain-text mode tooltips, and without resetting the notification transition baseline or ensuring a matching `<option>` exists on `#filter-provider`.

## Decisions

### 1. Relocate `Cards | Timeline` Toggle into `#panel-sessions`

- Remove `<div class="view-toggle" ...>` containing `#view-cards` and `#view-timeline` from `<header class="topbar">`.
- Place `<div class="view-toggle" role="tablist" aria-label="Sessions view">` containing `#view-cards` and `#view-timeline` inside `#panel-sessions` at the start of the second `.toolbar-row` inside `<section class="toolbar">`.
- Switching to `tab-runs` or `tab-digest` hides `#panel-sessions` (`panel.hidden = true`), hiding the `Cards | Timeline` toggle automatically while keeping `setView("cards" | "timeline")` and all existing IDs/classes unchanged.

### 2. Remove Raw `.cap` Chips from Session Cards

- Remove the `["canKill", "hasTokens", "hasLiveActivity"].forEach(...)` chip loop from `renderCard(s)` in `factory/scripts/monitor-ui.ts`.
- Only append `<div class="card-sub">` when `s.delivery` is present, avoiding empty wrapper divs on non-delivery cards.
- Remove the unused `.cap`, `.cap.on`, and `.cap.off` CSS rules from `STYLE`.
- Keep all capability-driven behaviors unchanged: `Kill` button disabled + `killReason` tooltip when `!s.capabilities.canKill`, token count vs `Unavailable` tag with reason tooltip, `Kill All` filtering, `Killable only` filter, and `canReply` cloud follow-up checks.
- Update `openspec/specs/agent-session-monitor/spec.md` and `factory/scripts/monitor-server.test.ts` to assert the cleaner card contract (no raw `canKill`/`hasTokens`/`hasLiveActivity` `.cap` chips).

### 3. Interactive `.provider-chip` Toggle Buttons in `#provider-strip`

- Render each provider pill in `renderProviderStrip(providers)` as `<button type="button">` with class `"provider-chip " + safeMode + (selected ? " active" : "")` where `safeMode` is constrained to `"available" | "degraded" | "failed" | "absent"`.
- Set `aria-pressed="true"` when `#filter-provider.value === p.provider` and `aria-pressed="false"` otherwise.
- Style `button.provider-chip.active` (including `:hover:not(:disabled)`) with high-contrast dark background and white text so the pressed state remains clearly legible even on hover.
- Build a plain-text tooltip via `formatProviderTooltip(p)` summarizing provider name, mode (`ok` for `available`, otherwise `degraded` / `failed` / `absent`), session count, and optional `p.message`, applied via `setNodeTitle(btn, ...)` (`btn.title` + `btn.setAttribute("title", ...)`).
- On click, call `setProviderFilter(p.provider)`:
  - Compute `next = select.value === provider ? "" : provider`.
  - If `next` is non-empty and not yet an `<option>` on `#filter-provider`, create and append a plain-text `<option>` so real browser `<select>` elements never drop the value.
  - Set `select.value = next` and call `onFilterChange()`.
- Inside `onFilterChange()`, re-sync `renderProviderStrip(state.snapshot.providers)` immediately before calling `refresh()`, so clicking a pill, changing `#filter-provider`, or clicking `Reset filters` updates `aria-pressed` and `.active` both immediately and after the refreshed snapshot renders, while resetting `state.prevStatuses` so newly revealed sessions do not trigger false alerts.
- Construct all DOM elements strictly via `document.createElement`, `textContent`, and `setAttribute` — zero HTML-injecting APIs.

## Risks / Trade-offs

- Replacing `.provider-chip.selected` with `.provider-chip.active` is internal to `monitor-ui.ts`; no other script or test depends on `.selected`.
- Removing `hasTokens` and `hasLiveActivity` from `monitor-ui.ts` requires updating the legacy `GET /` assertion in `factory/scripts/monitor-server.test.ts` and the canonical requirement text in `openspec/specs/agent-session-monitor/spec.md`, both explicitly included in MUX-7.

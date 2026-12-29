# Proposal: Compact Header, Clean Session Cards, and Clickable Provider Filter Pills

## Why

The Mission Control dashboard top bar (`factory/scripts/monitor-ui.ts`) currently places the `Cards | Timeline` view switch alongside global navigation controls even though it applies exclusively to the Sessions tab. Session cards also render three raw camelCase capability chips (`canKill`, `hasTokens`, `hasLiveActivity`) that add visual clutter when their meaning is already conveyed by the `Kill` button state and token display. Finally, provider status pills in `#provider-strip` lack semantic toggle semantics (`aria-pressed`), active visual styling synced cleanly with `#filter-provider`, and plain-text status tooltips when providers have no error message.

## What Changes

- Move the `Cards | Timeline` view switch (`#view-cards`, `#view-timeline`) out of `<header class="topbar">` and inside `#panel-sessions` (inside the sessions toolbar) so it appears only on the Sessions tab while keeping Cards/Timeline toggling behavior identical.
- Remove the raw camelCase `.cap` capability chips (`canKill`, `hasTokens`, `hasLiveActivity`) and unused `.cap` CSS from rendered session cards in `factory/scripts/monitor-ui.ts`, while keeping all `Kill` / `Peek` / `Open` and capability behavior intact.
- Update the canonical monitor spec (`openspec/specs/agent-session-monitor/spec.md`) and `factory/scripts/monitor-server.test.ts` to match the cleaner session card contract.
- Upgrade each `.provider-chip` in `#provider-strip` into an interactive `<button type="button">` toggle with `aria-pressed="true" | "false"`, an active visual class (`.provider-chip.active`) synced bidirectionally with `#filter-provider`, and a plain-text `title` tooltip summarizing provider mode (`ok` / `degraded` / `failed` / `absent`), session count, and optional status message.
- Preserve strict `textContent`-only DOM construction across all updated controls with zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Relocate the `Cards | Timeline` view switch into `#panel-sessions`, remove raw camelCase `.cap` capability chips from rendered session cards, and provide accessible clickable `.provider-chip` filter pills with `aria-pressed` state and plain-text status tooltips.

## Impact

- Scoped strictly to `factory/scripts/monitor-ui.ts` (header/panel-sessions layout, session card `.cap` removal, and `#provider-strip` rendering/styles), `factory/scripts/monitor-ui.test.ts`, `factory/scripts/monitor-server.test.ts`, and `openspec/specs/agent-session-monitor/spec.md`.
- Does not touch `#kpi-tokens`, `#kpi-monthly-usd`, `renderRunCard`, server API schemas, or backend provider behavior.

## Out of Scope

- Dark mode color tokens or theme toggle controls.
- Compact token formatting or Monthly USD provider breakdown popovers.
- Keyboard shortcuts for provider selection or search focus.

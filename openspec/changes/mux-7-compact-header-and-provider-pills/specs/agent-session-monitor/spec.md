# Spec Delta

## Purpose

Streamline the Mission Control dashboard header by moving the `Cards | Timeline` view switch inside `#panel-sessions`, remove raw camelCase `.cap` capability chips (`canKill`, `hasTokens`, `hasLiveActivity`) from session cards, and make `#provider-strip` pills accessible interactive toggle filters with `aria-pressed` state and plain-text status tooltips.

## MODIFIED Requirements

### Requirement: Localhost-only HTTP server and compact dashboard UI
The monitor SHALL serve a JSON snapshot API (`GET /api/sessions`) and a compact HTML dashboard (`GET /`) bound strictly to `127.0.0.1`, enforcing loopback `Host` header validation to block DNS rebinding, supporting filtering by provider, runtime, and delivery run, placing the `Cards | Timeline` view switch (`#view-cards`, `#view-timeline`) inside `#panel-sessions` rather than the top header bar, rendering clean session cards without raw camelCase `.cap` capability badges (`canKill`, `hasTokens`, `hasLiveActivity`) while surfacing killability via the `Kill` button state/tooltip and token usage or `Unavailable` via the token tag, and displaying non-blocking provider status notices alongside clickable `.provider-chip` filter pills in `#provider-strip`.

#### Scenario: Operator loads dashboard and JSON snapshot on 127.0.0.1
- **GIVEN** the monitor server is started on `127.0.0.1` against a repository state root with delivery workers
- **WHEN** an HTTP client requests `GET /` and `GET /api/sessions` with a loopback `Host` header
- **THEN** `GET /` returns HTML containing the dashboard layout, filter controls, `#panel-sessions`-scoped `Cards | Timeline` controls, clickable `#provider-strip` pills, no raw `.cap` capability chips (`canKill`, `hasTokens`, `hasLiveActivity`), and strict CSP headers, and `GET /api/sessions` returns valid JSON matching the normalized snapshot schema

#### Scenario: Query filtering narrows API session rows without dropping provider status
- **GIVEN** normalized sessions exist across multiple providers or delivery runs
- **WHEN** an HTTP client requests `GET /api/sessions?provider=delivery&runId=<run-id>`
- **THEN** the JSON response returns only sessions matching the requested filters while preserving the top-level provider status list

#### Scenario: Non-loopback host binding and DNS-rebinding Host headers are refused
- **GIVEN** a caller attempts to bind the server to a non-`127.0.0.1` host (including `localhost` or `0.0.0.0`), or sends an HTTP request whose `Host` header is not `127.0.0.1` or `127.0.0.1:<port>`
- **WHEN** startup validates the bind host or the server handles the request
- **THEN** non-`127.0.0.1` startup throws an error failing closed, and requests with a non-`127.0.0.1` `Host` header receive HTTP `403`

## ADDED Requirements

### Requirement: Sessions-scoped view switch and clean session cards
The `Cards | Timeline` view switch (`#view-cards` and `#view-timeline`) SHALL be rendered inside `#panel-sessions` and SHALL NOT appear in `<header class="topbar">`. Switching to non-Sessions tabs (`Runs & Inbox`, `Digest`) SHALL hide `#panel-sessions` and its view switch, while `#view-cards` and `#view-timeline` SHALL continue toggling `#cards` and `#timeline-panel` identically. Rendered session cards SHALL omit raw camelCase `.cap` chips (`canKill`, `hasTokens`, `hasLiveActivity`) while preserving all `Kill`, `Peek`, `Open`, and token/unavailable controls and tooltips.

#### Scenario: Cards | Timeline switch lives inside #panel-sessions and hides on non-Sessions tabs
- **GIVEN** the rendered dashboard HTML with Sessions, Runs & Inbox, and Digest tabs
- **WHEN** the user inspects `<header class="topbar">` and `#panel-sessions` and switches between `tab-sessions`, `tab-runs`, and `tab-digest`
- **THEN** `#view-cards` and `#view-timeline` exist inside `#panel-sessions`, are absent from `<header class="topbar">`, hide when `#panel-sessions` is hidden on Runs or Digest tabs, and toggle Cards vs Timeline when clicked on Sessions

#### Scenario: Session cards omit raw camelCase capability chips while preserving action controls
- **GIVEN** killable and read-only sessions with available and unavailable tokens rendered in Cards view
- **WHEN** session cards render in `#cards`
- **THEN** zero `.cap` elements and no raw `canKill`, `hasTokens`, or `hasLiveActivity` chip text appear on any card, while `Kill` disabled state / `killReason` tooltip, `Peek`, `Open`, and token / `Unavailable` tags render accurately

### Requirement: Clickable provider filter pills with pressed state and plain-text tooltips
Each provider entry in `#provider-strip` SHALL render as a `<button type="button" class="provider-chip ...">` with `aria-pressed="true"` when `#filter-provider` matches that provider (and `"false"` otherwise), a visual `.active` class synced with `#filter-provider`, and a plain-text `title` tooltip summarizing provider mode (`ok` for `available`, or `degraded` / `failed` / `absent`), session count, and any status message. Clicking an inactive chip SHALL select that provider in `#filter-provider` and refresh the session list; clicking the active chip SHALL clear `#filter-provider` to `""` and refresh. Changing `#filter-provider` directly SHALL keep `.provider-chip` pressed state synchronized. All DOM text and tooltip attributes SHALL use `textContent` and `setAttribute("title", ...)` without HTML-injecting APIs.

#### Scenario: Provider chip hover tooltip and toggle-on / toggle-off filtering
- **GIVEN** multiple providers in `#provider-strip` across `available`, `degraded`, `failed`, and `absent` modes (including status messages)
- **WHEN** the operator inspects each chip's `title`, clicks an inactive provider chip, clicks the same chip again, and later changes `#filter-provider` via the dropdown
- **THEN** each chip is a `<button type="button">` whose plain-text `title` names its mode and status message, the first click sets `#filter-provider` to that provider with `aria-pressed="true"` and `.active` and fetches `/api/sessions?provider=<id>`, the second click clears `#filter-provider` to `""` with `aria-pressed="false"` and fetches `/api/sessions`, and dropdown changes keep `aria-pressed` and `.active` synchronized

#### Scenario: Hostile strings in provider names or status messages remain inert plain text
- **GIVEN** a provider status containing HTML/script-like markup in its `provider` name or `message`
- **WHEN** `#provider-strip` renders
- **THEN** the chip label and `title` attribute contain the literal plain-text strings and the rendered dashboard script uses no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`

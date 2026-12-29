# Spec Delta

## Purpose

Add semantic light and dark theme CSS custom properties, automatic `prefers-color-scheme: dark` detection, and a persisted header theme toggle (`localStorage["monitor.theme"]`) to the Agent Session Monitor dashboard in `factory/scripts/monitor-ui.ts`.

## ADDED Requirements

### Requirement: Semantic light and dark CSS custom property tokens across dashboard and DAG SVG
`factory/scripts/monitor-ui.ts` SHALL define semantic CSS custom properties on `:root` for light mode and override them for dark mode under both `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ... } }` and `:root[data-theme="dark"] { color-scheme: dark; ... }`, alongside `:root[data-theme="light"] { color-scheme: light; }`. All UI component rules in `STYLE` and SVG node/edge/text colors in `buildDagSvg` SHALL use semantic custom properties rather than hardcoded light surface or text hex colors, maintaining readable contrast across tabs, KPI cards, USD popover, provider filter pills, session cards, timeline segments, collision radar, modals/dialogs, Runs & Inbox wave grids, DAG SVG nodes, and Digest cards.

#### Scenario: Stylesheet and DAG SVG use semantic theme tokens for both media query and explicit dark theme
- **GIVEN** the rendered HTML produced by `renderMonitorHtml()` and a rendered Runs & Inbox dependency DAG from `buildDagSvg`
- **WHEN** inspecting `STYLE` and the rendered SVG `<line>`, `<rect>`, and `<text>` attributes
- **THEN** `STYLE` defines dark theme custom property overrides under both `@media (prefers-color-scheme: dark)` (`:root:not([data-theme="light"])`) and `:root[data-theme="dark"]`, and DAG SVG elements use `var(--...)` custom properties with zero hardcoded light hex fills or text colors

### Requirement: System preference default with persisted explicit theme override
On page load, `factory/scripts/monitor-ui.ts` SHALL resolve the initial theme by reading `localStorage["monitor.theme"]` inside a `try/catch` guard. When the stored value is strictly `"light"` or `"dark"`, it SHALL apply that explicit theme (overriding system `prefers-color-scheme`). When the stored value is absent, corrupt, invalid, or storage throws, it SHALL fall back to `window.matchMedia("(prefers-color-scheme: dark)").matches` (`"dark"` if matching, otherwise `"light"`). Applying a theme SHALL set `document.documentElement.setAttribute("data-theme", theme)` and `document.documentElement.style.colorScheme = theme`. When no explicit override is stored in `localStorage["monitor.theme"]`, changes to `matchMedia("(prefers-color-scheme: dark)")` SHALL update the active theme live; when an explicit override is stored, system preference changes SHALL be ignored.

#### Scenario: Automatic dark mode when system prefers dark and no preference is stored
- **GIVEN** a browser session with no stored `"monitor.theme"` value in `localStorage` and `prefers-color-scheme: dark` active
- **WHEN** the dashboard loads
- **THEN** `document.documentElement` receives `data-theme="dark"` and `style.colorScheme = "dark"` automatically and `#theme-toggle` reflects dark mode via `textContent` and `aria-pressed="true"`

#### Scenario: Default light mode when system does not prefer dark and no preference is stored
- **GIVEN** a browser session with no stored `"monitor.theme"` value in `localStorage` and `prefers-color-scheme: dark` inactive
- **WHEN** the dashboard loads
- **THEN** `document.documentElement` receives `data-theme="light"` and `style.colorScheme = "light"` and `#theme-toggle` reflects light mode via `textContent` and `aria-pressed="false"`

#### Scenario: Corrupt or inaccessible storage falls back cleanly to system preference
- **GIVEN** a browser session where `localStorage["monitor.theme"]` contains an invalid value (such as `"sepia"` or `""`) or `localStorage` throws a security error
- **WHEN** the dashboard loads
- **THEN** initialization does not throw and falls back to the active `prefers-color-scheme` system theme

### Requirement: Persisted header theme toggle button
`<header class="topbar">` in `factory/scripts/monitor-ui.ts` SHALL include a `#theme-toggle` button (`type="button"`). Clicking `#theme-toggle` SHALL immediately switch between `"light"` and `"dark"`, update `document.documentElement`'s `data-theme` attribute and `style.colorScheme`, write `"light"` or `"dark"` to `localStorage["monitor.theme"]`, and update the toggle button label (`textContent`) and accessibility attributes (`aria-pressed`, `aria-label`, `title`) using strictly `textContent`-only DOM construction. Reloading with a saved `"monitor.theme"` value SHALL restore that theme regardless of system `prefers-color-scheme` and update the toggle button label accordingly.

#### Scenario: Clicking the header theme toggle switches immediately and persists selection
- **GIVEN** a loaded dashboard in either light or dark theme
- **WHEN** the user clicks `#theme-toggle`
- **THEN** `document.documentElement` switches immediately to the opposite `data-theme` and `style.colorScheme`, `localStorage["monitor.theme"]` is updated to `"light"` or `"dark"`, and `#theme-toggle` updates its `textContent` and `aria-pressed` state

#### Scenario: Saved theme overrides system preference across reloads
- **GIVEN** a saved `"light"` value in `localStorage["monitor.theme"]` while `prefers-color-scheme: dark` is active (or saved `"dark"` while system prefers light)
- **WHEN** the page reloads
- **THEN** the saved preference overrides the system `prefers-color-scheme` default, updates `data-theme` and `style.colorScheme`, updates `#theme-toggle` label and `aria-pressed`, and ignores subsequent `matchMedia` change events

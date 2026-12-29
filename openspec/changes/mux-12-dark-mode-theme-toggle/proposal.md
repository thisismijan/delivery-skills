# Proposal: Dark Mode with System Preference and Persisted Theme Toggle

## Why

The Agent Session Monitor dashboard in `factory/scripts/monitor-ui.ts` currently hardcodes a light-only palette (`color-scheme: light`) along with dozens of hardcoded light hex/rgba colors across CSS rules and inline DAG SVG attributes. Developers routinely leave the monitor open on a secondary display alongside dark-themed editors and terminals, where a bright light-only dashboard creates glare and eye strain. Operators need automatic dark-mode detection via `prefers-color-scheme: dark` as well as an explicit manual theme toggle persisted across page reloads.

## What Changes

- Audit and replace all hardcoded light surface, text, border, badge, hover, shadow, backdrop, and DAG SVG colors in `factory/scripts/monitor-ui.ts` with semantic CSS custom properties on `:root` (light defaults) and dark overrides applied via both `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ... } }` and `:root[data-theme="dark"] { ... }`, plus explicit `:root[data-theme="light"] { color-scheme: light; }`.
- Replace hardcoded hex `fill` and `stroke` values in `buildDagSvg` with semantic `var(--...)` CSS custom properties so DAG edges, nodes, and text render with crisp contrast in both light and dark themes.
- Add system preference resolution (`getSystemTheme()` via `window.matchMedia("(prefers-color-scheme: dark)")`) and persisted override handling under `localStorage["monitor.theme"]` (accepting only `"light"` or `"dark"`, safely falling back to system preference on missing, corrupt, or restricted storage, and listening to live `prefers-color-scheme` changes only when no explicit override is stored).
- Add a header `#theme-toggle` button (`<button id="theme-toggle" type="button" class="ghost">Dark mode</button>`) inside `<header class="topbar">` that immediately switches between light and dark themes, updates `document.documentElement`'s `data-theme` attribute and `style.colorScheme`, persists `"light"` or `"dark"` to `localStorage["monitor.theme"]`, and updates button `textContent` and accessibility attributes (`aria-pressed`, `aria-label`, `title`) using strictly `textContent`-only DOM operations.

## Capabilities

### New Capabilities

- `monitor-dark-mode`: Semantic light and dark CSS custom property tokens, automatic `prefers-color-scheme: dark` detection, live system-preference updates when un-overridden, and a persisted header `#theme-toggle` control (`localStorage["monitor.theme"]`) in `factory/scripts/monitor-ui.ts`.

### Modified Capabilities

- None.

## Impact

- Scoped exclusively to `STYLE`, `<header class="topbar">`, theme helpers + bootstrap wiring, and `buildDagSvg` in `factory/scripts/monitor-ui.ts`, plus unit/DOM tests appended to `factory/scripts/monitor-ui.test.ts`.
- Does not touch `numberField`, `renderGuardrailsDialog`, `renderDigest`, `AgentMonitorBar.swift`, SwiftBar, header navigation layout, or provider filter chips.

## Out of Scope

- Custom user-authored color palettes or high-contrast theme variants beyond light and dark.
- Theming for native macOS menu-bar items in `AgentMonitorBar.swift` or SwiftBar.
- Header navigation reorganization or provider filter chip changes.

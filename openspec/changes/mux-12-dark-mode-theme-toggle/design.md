# Design: Dark Mode with System Preference and Persisted Theme Toggle

## Context

`factory/scripts/monitor-ui.ts` renders a self-contained HTML dashboard with an embedded `<style>` block (`STYLE`) and inline script (`SCRIPT_BODY`). Although `:root` defines core palette custom properties (`--paper`, `--surface`, `--well`, `--line`, `--ink`, `--slate`, `--muted`, `--signal-*`, `--accent`), over 40 CSS declarations and 6 SVG attribute assignments in `buildDagSvg` hardcode light-mode hex or `rgba(...)` values (such as `#FFFFFF`, `#F8FAFC`, `#F1F5F9`, `#FAFBFC`, `#FEF3C7`, `#EEF2FF`, `#FFF8F8`, `#FFFBEB`, `#131922`, `#526071`, `#94A3B8`).

## Decisions

### 1. Semantic CSS Custom Properties for Light and Dark Themes (`STYLE`)

- Keep existing `:root` light-mode defaults visually consistent while introducing semantic tokens for every previously hardcoded color:
  - Surfaces & borders: `--surface-subtle`, `--surface-hover`, `--line-hover`, `--on-ink`, `--spinning-surface`, `--inbox-bg`, `--dag-edge`, `--dag-node-bg`, `--dag-node-border`.
  - Interactive accents & buttons: `--primary-bg`, `--primary-hover`, `--on-accent`, `--accent-border`, `--estop-bg`, `--estop-hover`, `--on-stop`, `--focus-ring`.
  - Signal & attention borders/rails: `--signal-live-border`, `--signal-idle-border`, `--signal-stop-border`, `--attention`, `--attention-bg`, `--attention-border`, `--attention-rail`, `--unviewed`, `--unviewed-bg`, `--unviewed-border`, `--unviewed-hover-bg`, `--unviewed-hover-border`, `--unviewed-rail`.
  - Overlays & elevation: `--tab-hover`, `--seg-hover`, `--backdrop`, `--shadow-sm`, `--shadow-md`, `--shadow-lg`.
- Define dark-theme overrides in two complementary CSS blocks so system dark mode works immediately before JS executes and explicit `data-theme` overrides always win:
  1. `:root[data-theme="light"] { color-scheme: light; }`
  2. `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { color-scheme: dark; ... } }`
  3. `:root[data-theme="dark"] { color-scheme: dark; ... }`
- Replace all hardcoded hex/rgba colors in `STYLE` outside the token declarations with `var(--...)` references, ensuring comfortable contrast across tabs, KPI cards, USD popover, provider filter pills (including active pill contrast via `--on-ink`), session cards, timeline segments, collision radar, modals/dialogs, Runs & Inbox `.wave-ticket-grid` cards, DAG wrap, and Digest cards.

### 2. Themeable DAG SVG Attributes (`buildDagSvg`)

- Replace hardcoded hex `stroke` and `fill` attributes on `<line>`, `<rect>`, and `<text>` elements in `buildDagSvg` with semantic `var(--...)` tokens (`var(--dag-edge)`, `var(--dag-node-bg)`, `var(--dag-node-border)`, `var(--signal-stop-bg)`, `var(--signal-stop)`, `var(--attention-bg)`, `var(--attention-rail)`, `var(--signal-live-bg)`, `var(--signal-live)`, `var(--ink)`, `var(--slate)`).

### 3. System Preference Detection, Persistence, and Header Toggle (`SCRIPT_BODY` & `<header>`)

- Storage key constant: `PREF_THEME = "monitor.theme"`.
- `readStoredTheme()`: wrapped in `try/catch`; returns `"light"` or `"dark"` only when `localStorage.getItem("monitor.theme")` strictly matches one of those two values, otherwise returns `null` (falling back cleanly on corrupt/unknown values or restricted storage).
- `writeStoredTheme(theme)`: wrapped in `try/catch`; writes `"light"` or `"dark"` to `localStorage.setItem("monitor.theme", theme)`.
- `getSystemTheme()`: safely checks `typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches` -> `"dark"` else `"light"`.
- `applyTheme(theme)`: sets `state.theme`, updates `document.documentElement.setAttribute("data-theme", resolved)` and `document.documentElement.style.colorScheme = resolved` (guarded when `document.documentElement` is absent in minimal test harnesses), and updates `#theme-toggle` via `textContent` (`"Light mode"` when dark, `"Dark mode"` when light) plus `aria-pressed` (`"true"` when dark, `"false"` when light), `aria-label`, and `title`.
- `initTheme()` (called during bootstrap):
  - Applies `readStoredTheme() || getSystemTheme()`.
  - Wires `#theme-toggle` click handler to flip between `"light"` and `"dark"`, persist to `localStorage["monitor.theme"]`, and call `applyTheme(next)`.
  - Subscribes to `window.matchMedia("(prefers-color-scheme: dark)")` `"change"` events via `addEventListener` (when available) so system theme changes update live when `readStoredTheme() === null` and are ignored when an explicit override is persisted.
- Header control: add `<button id="theme-toggle" type="button" class="ghost" aria-pressed="false" aria-label="Switch to dark mode" title="Switch to dark mode">Dark mode</button>` inside `<header class="topbar"> .controls` without altering navigation tabs or provider pills.

## Risks / Trade-offs

- Duplicating dark token values between `@media (prefers-color-scheme: dark)` and `:root[data-theme="dark"]` adds ~45 lines to `STYLE` but guarantees zero flash of light theme before JS executes while allowing `:root[data-theme="light"]` to override OS dark mode cleanly.
- Guarding `document.documentElement` and `window.matchMedia` ensures existing minimal DOM tests in `monitor-ui.test.ts` that omit `documentElement` or `window` continue passing unchanged.

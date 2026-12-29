## 1. Tests

- [x] 1.1 Add DOM and CSS token tests at the bottom of `factory/scripts/monitor-ui.test.ts` covering:
  - Automatic dark mode on load when `prefers-color-scheme: dark` matches and `localStorage["monitor.theme"]` is unset (`data-theme="dark"`, `style.colorScheme="dark"`, button label and `aria-pressed="true"`, and CSS rules for both `@media (prefers-color-scheme: dark)` and `:root[data-theme="dark"]`).
  - Default light mode on load when `prefers-color-scheme: dark` does not match and no stored theme exists (`data-theme="light"`, `style.colorScheme="light"`, button label and `aria-pressed="false"`).
  - Clicking `#theme-toggle` immediately switches between light and dark, updates `data-theme`, `style.colorScheme`, button `textContent` / `aria-pressed` / `aria-label`, and persists `"light"` or `"dark"` to `localStorage["monitor.theme"]`.
  - Reloading with saved `"light"` overrides `prefers-color-scheme: dark`, and reloading with saved `"dark"` overrides light system preference, updating the toggle button label accordingly.
  - Live `matchMedia` `"change"` updates theme when no override is stored and is ignored once an explicit override is stored.
  - Corrupt/unknown `localStorage["monitor.theme"]` values and throwing `localStorage` fall back cleanly to system preference without throwing.
  - Semantic CSS custom properties in `STYLE` and zero un-themed hardcoded light hex fills in `buildDagSvg`, with strictly `textContent`-only DOM construction.

## 2. Implementation

- [x] 2.1 Audit and refactor `STYLE` in `factory/scripts/monitor-ui.ts` to replace all hardcoded light hex/rgba colors with semantic CSS custom properties on `:root` and dark-mode overrides for both `@media (prefers-color-scheme: dark)` and `:root[data-theme="dark"]`.
- [x] 2.2 Update `buildDagSvg` in `factory/scripts/monitor-ui.ts` to use semantic `var(--...)` CSS custom properties for SVG edge strokes, node fills/strokes, and text fills.
- [x] 2.3 Add `#theme-toggle` button to `<header class="topbar">` and implement `readStoredTheme`, `writeStoredTheme`, `getSystemTheme`, `applyTheme`, and `initTheme` (including `matchMedia` change listener and `bootstrap` wiring) in `factory/scripts/monitor-ui.ts` using strictly `textContent`-only DOM operations.
- [x] 2.4 Run `bun run check` and `bun test --timeout 30000 scripts/monitor-ui.test.ts scripts/monitor-server.test.ts` in `factory/` and mark all tasks complete.

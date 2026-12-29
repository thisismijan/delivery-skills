# Design: Extended Keyboard Triage Shortcuts and Cheatsheet Modal

## Context

In `factory/scripts/monitor-ui.ts`, `onKeyDown` currently returns early on `isModalDialogOpen()` before checking `e.key === "Escape"`, and only handles `j`, `k`, `v`, `o` when `visibleSessions().length > 0`. Existing modals (`#confirm-dialog`, `#guardrails-dialog`) reuse `.dialog-backdrop` and `.dialog` with semantic CSS custom properties already themed for both light and dark modes. Peek toggling is centralized in `togglePeek(s)`, which manages `state.peekId`, `state.peekLoading`, `state.peekData`, `state.peekError`, and `state.peekReqId` and re-renders cards via `renderView()`.

## Decisions

### 1. Cheatsheet Modal (`#shortcuts-dialog`)

- Add `<div class="dialog-backdrop" id="shortcuts-dialog" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" hidden></div>` immediately after `#guardrails-dialog` in `renderMonitorHtml()`, and initialize `shortcutsDialogInit.hidden = true` at script boot (matching `#verdict-drawer`) so minimal DOM test harnesses start with it hidden.
- Define `KEYBOARD_SHORTCUTS` containing all 8 supported shortcuts (`j`, `k`, `v`, `o`, `/`, `p`, `Escape`, `?`) with concise descriptions.
- Implement `isShortcutsDialogOpen()`, `closeShortcutsDialog()`, and `openShortcutsDialog()` using strictly `textContent`-only DOM construction (`el(...)`, `replaceChildren(...)`) and existing semantic classes (`.dialog`, `.field`, `.tag.mono`, `.buttons`) with zero hardcoded colors and zero `innerHTML`/`outerHTML`/`insertAdjacentHTML`.
- Wire the Close button click and a guarded single-attach backdrop click (`ev.target === dlg`) to `closeShortcutsDialog()`.
- Include `isShortcutsDialogOpen()` inside `isModalDialogOpen()` so `j`, `k`, `v`, `o`, `/`, and `p` are ignored while the cheatsheet modal is open.

### 2. Layered `Escape` Dismissal Priority

- Move `if (e.key === "Escape")` above both `isModalDialogOpen()` and `isEditableTarget(e.target)` (while remaining below the modifier key guard `e.ctrlKey || e.metaKey || e.altKey`).
- Dismiss at most one overlay per keypress in strict priority order, calling `e.preventDefault()` whenever an action is taken:
  1. `#shortcuts-dialog` -> `closeShortcutsDialog()`
  2. `#confirm-dialog` -> `closeDialog()`
  3. `#guardrails-dialog` -> `closeGuardrailsDialog()`
  4. `#verdict-drawer` -> hide and `replaceChildren()`
  5. `#monthly-usd-popover` (`state.usdPopoverOpen`) -> `setUsdPopoverOpen(false)` and refocus `#kpi-monthly-usd`
  6. Visible Peek panel on the Sessions tab (`isVisiblePeekOpen()`) -> `togglePeek({ id: state.peekId })`
  7. `#filter-search` on the Sessions tab when it has non-empty text (`filterSearch.value` or `state.searchText`) or is focused (`document.activeElement === filterSearch` or `e.target === filterSearch`) -> clear `state.searchText` and `filterSearch.value`, call `renderView()` if text changed, and call `filterSearch.blur()`.
- Checking `isVisiblePeekOpen()` ensures that a Peek panel hidden by an active filter does not silently swallow an `Escape` meant to clear `#filter-search`.

### 3. Non-`Escape` Shortcut Routing and Input Protection

- After the `Escape` branch, immediately return if `isEditableTarget(e.target)` is true (`<input>`, `<textarea>`, `<select>`, or `isContentEditable`), guaranteeing that typing `/`, `p`, `j`, `k`, `v`, `o`, or `?` inside `#filter-search`, `.followup-input`, or Guardrails numeric inputs is never hijacked.
- Handle `?` next:
  - If `isShortcutsDialogOpen()`, prevent default and call `closeShortcutsDialog()`.
  - Else if `isModalDialogOpen()` (i.e., `#confirm-dialog` or `#guardrails-dialog` is open), return without opening the cheatsheet.
  - Else prevent default and call `openShortcutsDialog()`.
- Return early if `isModalDialogOpen()` or `state.activeTab !== "sessions"`.
- Handle `/` before the `visibleSessions().length === 0` guard so operators can jump to `#filter-search` even when current filters hide all sessions; prevent default and call `searchEl.focus()`.
- After resolving the focused session `focused` (`idx !== -1`), handle `p` by preventing default and calling `togglePeek(focused)`.

## Risks / Trade-offs

- Updating `Escape` to close `#confirm-dialog` supersedes the pre-MUX-13 assertion in the MUX-8 popover test (`factory/scripts/monitor-ui.test.ts`), which previously asserted `Escape` was ignored during `#confirm-dialog`. Updating that step to verify layered dismissal (first `Escape` closes `#confirm-dialog` without dismissing an underlying `#monthly-usd-popover` or altering filters) preserves the original invariant while validating the new behavior.
- Keeping all `monitor-ui.ts` edits outside `formatDuration` and `renderCard` guarantees clean parallel integration with concurrent work.

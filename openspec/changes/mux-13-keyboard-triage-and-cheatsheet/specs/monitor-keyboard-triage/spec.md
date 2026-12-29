# Spec Delta

## Purpose

Extend the Agent Session Monitor keyboard handler (`onKeyDown`) in `factory/scripts/monitor-ui.ts` with search focus (`/`), Peek toggle (`p`), a `textContent`-only keyboard shortcuts cheatsheet modal (`?`), and layered `Escape` dismissal while protecting editable inputs from shortcut hijacking.

## ADDED Requirements

### Requirement: Extended keyboard triage shortcuts (`/`, `p`, `?`)
When focus is outside editable elements (`<input>`, `<textarea>`, `<select>`, or `contentEditable`) and no modifier key (`ctrlKey`, `metaKey`, `altKey`) is active, `onKeyDown` in `factory/scripts/monitor-ui.ts` SHALL support:
- `/` on the Sessions tab: call `preventDefault()` and focus `#filter-search`, including when the current filter results in zero visible sessions.
- `p` on the Sessions tab when a visible session card is focused (`state.focusedId`): call `preventDefault()` and toggle the Peek panel on that card via `togglePeek(focused)` so state and card DOM match `.peek-btn`.
- `?`: when `#shortcuts-dialog` is closed and no other modal (`#confirm-dialog`, `#guardrails-dialog`) is open, call `preventDefault()` and open `#shortcuts-dialog` (`role="dialog"`, `aria-modal="true"`) built strictly with `textContent`-only DOM operations and semantic CSS classes, listing all 8 supported shortcuts (`j`, `k`, `v`, `o`, `/`, `p`, `Escape`, and `?`) with descriptions, a Close button, and backdrop-click dismissal; pressing `?` while `#shortcuts-dialog` is open SHALL close it. While `#shortcuts-dialog` is open, `isModalDialogOpen()` SHALL return `true` so `j`, `k`, `v`, `o`, `/`, and `p` are ignored.

#### Scenario: `/` focuses search even when no sessions are visible
- **GIVEN** the user is on the Sessions tab with focus outside editable targets and an active filter that hides all sessions (`visibleSessions().length === 0`)
- **WHEN** the user presses `/`
- **THEN** `preventDefault()` is called and `#filter-search` receives focus

#### Scenario: `p` toggles Peek on the focused session card
- **GIVEN** the user is on the Sessions tab and has focused a session card via `j`/`k`
- **WHEN** the user presses `p` once and then presses `p` a second time
- **THEN** the first `p` opens the Peek drawer on the focused card (fetching `/api/sessions/<id>/peek` and updating `.peek-btn` to `"Hide Peek"`), and the second `p` closes the Peek drawer and restores `.peek-btn` to `"Peek"`

#### Scenario: `?` opens and toggles closed the `textContent`-only cheatsheet modal
- **GIVEN** no modal dialog is open and focus is outside editable targets
- **WHEN** the user presses `?`
- **THEN** `#shortcuts-dialog` becomes visible with `role="dialog"` and `aria-modal="true"`, displays all 8 shortcuts (`j`, `k`, `v`, `o`, `/`, `p`, `Escape`, `?`) constructed without `innerHTML`/`outerHTML`/`insertAdjacentHTML`, ignores `j`/`k`/`v`/`o`/`/`/`p` while open, and closes when the user presses `?` again, clicks Close, clicks the backdrop, or presses `Escape`

### Requirement: Layered `Escape` dismissal for overlays and search
When no modifier key (`ctrlKey`, `metaKey`, `altKey`) is active and the user presses `Escape` (including when focus is inside `#filter-search` or inside an open modal), `onKeyDown` SHALL dismiss only the topmost open overlay in priority order:
1. `#shortcuts-dialog`
2. `#confirm-dialog`
3. `#guardrails-dialog`
4. `#verdict-drawer`
5. `#monthly-usd-popover` (restoring focus to `#kpi-monthly-usd`)
6. Visible open Peek panel on the Sessions tab

When none of those overlays is open on the Sessions tab and `#filter-search` has non-empty text or focus, `Escape` SHALL clear `#filter-search` (resetting `state.searchText` and re-rendering visible sessions when text changed) and blur `#filter-search`.

#### Scenario: `Escape` closes the topmost open overlay without clearing search
- **GIVEN** `#filter-search` contains a non-empty query and an overlay (`#shortcuts-dialog`, `#confirm-dialog`, `#guardrails-dialog`, `#verdict-drawer`, `#monthly-usd-popover`, or a visible Peek panel) is open
- **WHEN** the user presses `Escape`
- **THEN** `preventDefault()` is called, only the topmost open overlay closes, and `#filter-search` keeps its query until a subsequent `Escape` when no overlay remains open

#### Scenario: `Escape` clears and blurs `#filter-search` when no overlay is open
- **GIVEN** no modal, drawer, popover, or visible Peek panel is open on the Sessions tab and `#filter-search` has a query or focus
- **WHEN** the user presses `Escape`
- **THEN** `preventDefault()` is called, `#filter-search` is cleared, all matching sessions are re-rendered, and `#filter-search` is blurred

### Requirement: Editable-target, modal, and modifier-key shortcut protection
When `isEditableTarget(e.target)` is true (`<input>`, `<textarea>`, `<select>`, or `contentEditable`), `onKeyDown` SHALL ignore all non-`Escape` shortcuts (`/`, `p`, `j`, `k`, `v`, `o`, `?`) while continuing to allow `Escape`. When `#confirm-dialog` or `#guardrails-dialog` is open, `onKeyDown` SHALL ignore all non-`Escape` shortcuts including `?`. When `e.ctrlKey || e.metaKey || e.altKey` is true, `onKeyDown` SHALL ignore all shortcuts including `Escape`.

#### Scenario: Typing shortcut characters inside editable fields never triggers triage shortcuts
- **GIVEN** focus is inside `#filter-search`, a card `.followup-input`, or a Guardrails numeric `<input>`
- **WHEN** the user types `/`, `p`, `j`, `k`, `v`, `o`, or `?`
- **THEN** `onKeyDown` ignores those keystrokes without calling `preventDefault()`, moving card focus, toggling Peek, or opening `#shortcuts-dialog`, while pressing `Escape` still dismisses the active modal or clears and blurs `#filter-search`

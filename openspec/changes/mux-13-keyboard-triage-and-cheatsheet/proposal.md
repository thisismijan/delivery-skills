# Proposal: Extended Keyboard Triage Shortcuts and Cheatsheet Modal

## Why

The Agent Session Monitor dashboard keyboard handler (`onKeyDown` in `factory/scripts/monitor-ui.ts`) currently binds only `j`, `k`, `v`, and `o`, plus an `Escape` handler for `#monthly-usd-popover` that runs after `isModalDialogOpen()` and therefore cannot dismiss open modals. Developers triaging many sessions from the keyboard still must reach for the mouse to focus `#filter-search`, toggle the Peek panel on the focused card, dismiss open modals, drawers, popovers, or Peek panels, clear an active search query, or discover the supported keyboard shortcuts.

## What Changes

- Extend `onKeyDown` in `factory/scripts/monitor-ui.ts` with three new keyboard shortcuts:
  - `/`: Focus `#filter-search` (calling `preventDefault()` so `/` is not inserted into the input) on the Sessions tab, even when `visibleSessions().length === 0`.
  - `p`: Toggle the Peek panel on the currently focused session card (`state.focusedId`) on the Sessions tab by reusing `togglePeek(focused)` so `state.peekId` and card DOM stay consistent with `.peek-btn`.
  - `?`: Toggle a `textContent`-only keyboard shortcuts cheatsheet modal (`#shortcuts-dialog`, `role="dialog"`, `aria-modal="true"`) listing all 8 supported shortcuts (`j`, `k`, `v`, `o`, `/`, `p`, `Escape`, and `?`) with clear descriptions, a Close button, and backdrop click dismissal.
- Reorder `Escape` handling in `onKeyDown` so `Escape` runs before `isModalDialogOpen()` and `isEditableTarget(e.target)` and dismisses only the topmost open overlay in strict priority order:
  1. `#shortcuts-dialog`
  2. `#confirm-dialog`
  3. `#guardrails-dialog`
  4. `#verdict-drawer`
  5. `#monthly-usd-popover` (restoring focus to `#kpi-monthly-usd`)
  6. Visible open Peek panel on the Sessions tab
  7. Otherwise (when no overlay is open on the Sessions tab), if `#filter-search` has non-empty text or focus, clear `state.searchText` and `searchInput.value` (calling `renderView()` when text changed) and blur `#filter-search`.
- Keep all non-`Escape` shortcuts (`/`, `p`, `j`, `k`, `v`, `o`, `?`) ignored whenever `isEditableTarget(e.target)` is true (`<input>`, `<textarea>`, `<select>`, `contentEditable`), when any modifier key (`ctrlKey`, `metaKey`, `altKey`) is held, or when `#confirm-dialog` or `#guardrails-dialog` is open; include `#shortcuts-dialog` in `isModalDialogOpen()` so non-`Escape` triage shortcuts (`j`, `k`, `v`, `o`, `/`, `p`) are ignored while the cheatsheet is open while `?` and `Escape` close it.
- Construct `#shortcuts-dialog` strictly with `textContent`-only DOM operations and existing semantic dark-mode classes (`.dialog-backdrop`, `.dialog`, `.field`, `.buttons`, `.tag`, `.mono`) without any hardcoded colors or HTML string injection.

## Capabilities

### New Capabilities

- `monitor-keyboard-triage`: Extended keyboard triage shortcuts (`/`, `p`, `?`), layered `Escape` overlay and search dismissal, editable-target protection, and a `textContent`-only keyboard shortcuts cheatsheet modal (`#shortcuts-dialog`) in `factory/scripts/monitor-ui.ts`.

### Modified Capabilities

- None.

## Impact

- Scoped to the keyboard/modal helper region (`isModalDialogOpen`, shortcuts dialog helpers, `onKeyDown`), bootstrap hidden initialization for `#shortcuts-dialog`, and adding `<div class="dialog-backdrop" id="shortcuts-dialog" ... hidden></div>` in `factory/scripts/monitor-ui.ts`.
- Adds focused unit/DOM tests in `factory/scripts/monitor-ui.test.ts` right after the existing keyboard triage guard test, and updates the legacy MUX-8 modal-Escape assertion in `factory/scripts/monitor-ui.test.ts` to reflect layered modal dismissal.
- Does not touch `formatDuration`, `renderCard`, `monitor-types.ts`, or provider modules.

## Out of Scope

- User-customizable key bindings or chorded multi-key shortcuts.
- Keyboard shortcuts for destructive actions such as Kill, Kill All, or Emergency Stop.
- Global OS-level hotkeys outside the browser dashboard tab.

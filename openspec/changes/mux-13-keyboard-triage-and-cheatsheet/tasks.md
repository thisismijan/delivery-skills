## 1. Tests

- [x] 1.1 Add keyboard triage and cheatsheet modal tests in `factory/scripts/monitor-ui.test.ts` (immediately after `"keyboard triage ignores keystrokes while confirm dialog is open, on contentEditable targets, and with modifier keys"`) covering:
  - `/` focuses `#filter-search` with `preventDefault()` on the Sessions tab even when `visibleSessions().length === 0`, and is ignored on non-Sessions tabs.
  - `p` toggles Peek on the currently focused session card via the same Peek path as `.peek-btn` (updating `state.peekId`, `.peek-drawer`, and `.peek-btn` label) and closes it on a second `p`.
  - `?` opens `#shortcuts-dialog` (`role="dialog"`, `aria-modal="true"`) with `textContent`-only content listing all 8 shortcuts (`j`, `k`, `v`, `o`, `/`, `p`, `Escape`, `?`), blocks `j`/`k`/`v`/`o`/`/`/`p` while open, and closes on pressing `?` again, clicking Close, clicking the backdrop, or pressing `Escape`.
  - Layered `Escape` dismissal closes the topmost open overlay first (`#shortcuts-dialog`, `#confirm-dialog`, `#guardrails-dialog`, `#verdict-drawer`, `#monthly-usd-popover`, visible Peek panel) without clearing `#filter-search`, and when no overlay is open clears `#filter-search` (updating visible sessions) and blurs `#filter-search`.
  - Typing `/`, `p`, `j`, `k`, `v`, `o`, or `?` inside `#filter-search`, `.followup-input`, or Guardrails numeric inputs is ignored while `Escape` still works, and modifier keys (`ctrlKey`, `metaKey`, `altKey`) and open `#confirm-dialog` / `#guardrails-dialog` ignore all non-`Escape` shortcuts.
- [x] 1.2 Update step 4 of the MUX-8 Monthly USD popover test in `factory/scripts/monitor-ui.test.ts` to verify layered `Escape` dismissal when `#confirm-dialog` is open alongside `#monthly-usd-popover`.

## 2. Implementation

- [x] 2.1 Add `<div class="dialog-backdrop" id="shortcuts-dialog" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" hidden></div>` after `#guardrails-dialog` and initialize its hidden state at script boot in `factory/scripts/monitor-ui.ts`.
- [x] 2.2 Implement `KEYBOARD_SHORTCUTS`, `isConfirmDialogOpen`, `isGuardrailsDialogOpen`, `isShortcutsDialogOpen`, `isVerdictDrawerOpen`, `isVisiblePeekOpen`, `closeShortcutsDialog`, and `openShortcutsDialog`, update `isModalDialogOpen()`, and extend `onKeyDown` with `/`, `p`, `?`, and layered `Escape` dismissal in `factory/scripts/monitor-ui.ts`.
- [x] 2.3 Run `bun run check` and `bun test --timeout 30000 scripts/monitor-ui.test.ts scripts/monitor-server.test.ts` in `factory/` and mark all tasks complete.

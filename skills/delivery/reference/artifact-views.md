# Visual artifact views

Read this when a host offers a visual artifact surface and the operator wants run status, a code review, or a readiness brief shown there instead of as a long chat message. A surface that only prints text skips this file.

## Build the view from the exporter

Every view is built from one read-only command. It prints a JSON snapshot that is checked against a schema, and it writes no file:

```
bun "${FACTORY_ROOT}/scripts/view-export.ts" status <repo-root> [--run <id>]
bun "${FACTORY_ROOT}/scripts/view-export.ts" review <repo-root> --mr <iid> [--head <sha>]
bun "${FACTORY_ROOT}/scripts/view-export.ts" readiness <repo-root> --mr <iid> [--head <sha>]
```

- `status` lists the run, each key with its stage, change, blockers, and status, the recorded verdict rows, and the stops.
- `review` reports the pinned max-pass and approach-pass for the head, and the same ready or stay-draft decision that the Stage 3 readiness helper gives.
- `readiness` reports the GO or NO-GO brief for the head, with its sections. No workflow saves the brief to disk. To use this view, save the brief text at `.review/mr-<iid>/<full-head-sha>/readiness.md` first. Without that file the view reports the brief as missing.

Add `--format tsv` to any view for a spreadsheet safe `path` and `value` table of the same snapshot. Cells that could run as a formula are prefixed with an apostrophe. The default format and the exit codes do not change.

Without `--head`, the expected head is the head of the repository at `<repo-root>`. Pass `--head` when the live change head is known from the forge, because that head is the one that counts.

## Rules for the view

1. **Disk files stay the only source of truth.** The `.delivery/` and `.review/` files hold the run. The view is a derived copy. Never store state in the view, never write back from it, and never treat it as a record. After a change on disk, rebuild the view from the command; do not patch the view by hand.
2. **Show evidence that is not current as it is.** Each evidence item is `current`, `missing`, `stale`, or `malformed`. Show the state and its detail text. Do not hide the item, do not round it up to a pass, and do not fill the gap from chat memory.
3. **Never invent or upgrade a verdict.** A null verdict or decision stays empty and is labelled as unknown. A view must not infer a verdict from a ledger row, a status label, or an older head. A BLOCK, stay-draft, or NO-GO that the files state is shown as stated.
4. **Read the exit code.** Exit 0 means every evidence item is current. Exit 3 means a snapshot was printed and at least one item is not current, so show it as incomplete. Exit 1 means no snapshot exists, so say what the command reported and show nothing.
5. **Keep the text the command printed.** Lines the command withheld because they may carry a secret stay withheld. Do not look them up in the file and show them.
6. **Keep the human decision in the conversation.** A view may show the options for a decision, but the choice follows the decision brief, including its two-turn rule. A button or control in a view never records an approval, merges, or moves a work item.

## Scope

This view does not replace the session monitor and does not read or change its sessions or controls. Use no host-specific framework or template here: a plain table, list, and badge for each state is enough, and each surface can render the snapshot its own way.

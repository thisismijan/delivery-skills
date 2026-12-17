---
name: openspec-archive
description: Archive a completed OpenSpec change. Use when the user asks to archive a change after merge.
license: MIT
compatibility: Uses built-in spec-archive.ts (no external openspec CLI required).
metadata:
  author: openspec
  version: "2.0"
---

Archive a completed change using the built-in pure-TypeScript archiver
(`scripts/spec-archive.ts`). No external `openspec` binary is required, and the
archived layout remains 100% compatible with existing `openspec/` trees.

Resolve this SKILL.md to its real path and load the first existing runtime:
`../_factory/RUNTIME.md`, `../../factory/RUNTIME.md`, or
`$DELIVERY_FACTORY_ROOT/RUNTIME.md`; export `FACTORY_ROOT` as it describes.
Resolve `<repoRoot>` with `git rev-parse --show-toplevel`.

**Input**: Optionally specify a change name. If omitted or ambiguous, prompt the
user to select from active changes.

**Steps**

1. **If no change name provided, prompt for selection**

   Run:
   ```
   bun "${FACTORY_ROOT}/scripts/spec-archive.ts" list "<repoRoot>"
   ```
   Show only active changes returned by `list` (never `archive/`) and ask the
   user in ordinary chat to choose one. Do **not** guess or auto-select.

2. **Require the merged MR and explicit approval**

   Resolve the change's MR and verify it is merged. If it is not merged, stop.
   Archiving proceeds only when the user invoked this skill with the exact
   change name or answers yes to the exact archive checkpoint.

3. **Validate artifacts, tasks, and planned delta folds (`--dry-run`)**

   Run:
   ```
   bun "${FACTORY_ROOT}/scripts/spec-archive.ts" archive "<repoRoot>" "<name>" --dry-run
   ```
   This validates required artifacts (`proposal.md`, `design.md`, `tasks.md`,
   `specs/`), counts checked vs unchecked tasks, checks for symlinks and archive
   collisions, and computes exact `ADDED`, `MODIFIED`, and `REMOVED` requirement
   folds into `openspec/specs/<cap>/spec.md` without writing anything.

   - If it fails on missing or duplicate requirement headings, symlinks, missing
     artifacts, or an existing archive collision, **stop** and report the exact
     error. Never fuzzy-match or silently edit around a collision.
   - If it fails only because `tasks.md` has unchecked tasks (`- [ ]`), show the
     unchecked count and ask the user to confirm before passing
     `--allow-unchecked`.
   - Show the planned spec folds (`added`, `modified`, `removed` per capability)
     and target archive path before executing.

4. **Perform the archive**

   Run:
   ```
   bun "${FACTORY_ROOT}/scripts/spec-archive.ts" archive "<repoRoot>" "<name>" [--allow-unchecked] [--date YYYY-MM-DD]
   ```
   `spec-archive.ts` folds every capability's deltas into
   `openspec/specs/<cap>/spec.md` (failing closed with zero partial writes on
   any mismatch) and moves `openspec/changes/<name>` (preserving
   `.openspec.yaml`) to `openspec/changes/archive/<YYYY-MM-DD>-<name>`.

5. **Display summary**

   Show:
   - Change name
   - Archive path (`openspec/changes/archive/<YYYY-MM-DD>-<name>`)
   - Folded specs summary (capabilities created/updated, requirements added,
     modified, or removed)
   - Task completion counts and any `--allow-unchecked` override

**Guardrails**
- Never run before the change is merged.
- Always prompt for change selection if not provided.
- Always preview with `--dry-run` before mutating `openspec/`.
- Preserve `.openspec.yaml` when moving the change directory.
- Fail closed on missing or ambiguous requirement headings, symlinks, or archive
  destination collisions.

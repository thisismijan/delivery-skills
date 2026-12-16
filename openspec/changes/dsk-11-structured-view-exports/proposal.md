# Proposal: Deterministic structured view exports and desktop artifact presentation

## Why

Desktop hosts can render an interactive visual artifact for run status, dual-pass code reviews, and release-readiness briefs instead of a long chat transcript. Nothing in the repository exports those facts in a structured form. A visual view built by hand from chat memory can drift from the files on disk, and it can invent a verdict when the review or readiness evidence is absent, malformed, or pinned to an older head. The disk files under `.delivery/` and `.review/` must stay the only source of truth.

## What Changes

- Add `factory/scripts/view-export.ts`, a read-only command with three views (`status`, `review`, `readiness`). Each prints one schema-validated JSON snapshot built from the run ledger under `.delivery/runs/` and the pinned artifacts under `.review/mr-<iid>/<full-head-sha>/`. It writes no file.
- Define the snapshot shapes with Zod in the same script and validate every snapshot before it is printed.
- Mark each piece of evidence as `current`, `missing`, `stale`, or `malformed`. A verdict field is filled only from current evidence. Otherwise it is `null`, and the command exits 3 so a caller cannot read a partial snapshot as a pass. Unusable input (no ledger, two ledgers, a bad head) fails closed with exit 1 and prints no snapshot.
- Add `skills/delivery/reference/artifact-views.md`, vendor-neutral guidance for any visual artifact surface: disk files stay authoritative, the view is a derived copy that is rebuilt from the command, missing and stale evidence is shown as such, and the view never invents or upgrades a verdict.
- Document the command in `docs/reference.md` and point operators to it from `docs/workflow.md`.
- Pin the behaviour in `factory/scripts/view-export.test.ts` and in the delivery reference checks.

## Capabilities

### New Capabilities

- `structured-view-exports`: a deterministic, read-only structured export of run status, pinned review summaries, and release-readiness briefs, and the vendor-neutral guidance for presenting them.

## Impact

- New `factory/scripts/view-export.ts` and `factory/scripts/view-export.test.ts`. Two one-word exports of existing helpers in `factory/scripts/stage3-readiness.ts` and `factory/scripts/ledger-store.ts`.
- New `skills/delivery/reference/artifact-views.md`, linked from `skills/delivery/reference/help.md`. No ceilinged file grows, so `factory/skill-size-ceilings.json` is unchanged.
- Updates `docs/reference.md` and `docs/workflow.md`.
- The generic boundary holds: the guidance names no host, vendor, forge, or tracker.
- Out of scope: replacing or modifying the localhost session monitor, storing authoritative run state inside an interactive artifact, and shipping host-specific UI frameworks or vendor-branded templates in generic skills.

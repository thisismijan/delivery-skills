# Design: Deterministic structured view exports and desktop artifact presentation

## Context

The run ledger (`.delivery/runs/<id>.md`) holds the Keys table, verdict rows, and stops. The code review passes are pinned at `.review/mr-<iid>/<full-head-sha>/max.md` and `summary.md`, each ending with a marker that names its head. `scripts/stage3-readiness.ts` already decides whether two such passes are ready. The release readiness workflow writes a GO or NO-GO brief that begins `**GO**. Checked at commit <short head>.`, but no workflow writes it to disk, because the workflow shows the brief in the conversation. The operator or the host can save that text at `.review/mr-<iid>/<full-head-sha>/readiness.md`. The release readiness workflow is at its byte ceiling, so this change adds no writer. Nothing turns these files into one structured shape a visual surface can render.

## Goals / Non-Goals

**Goals:**
- One read-only command that prints a schema-validated JSON snapshot for status, review, and readiness.
- Byte-identical output for identical files: no clock, no random id, stable ordering.
- Evidence that is absent, unreadable, or pinned to another head is marked, and no verdict is filled from it.
- Vendor-neutral presentation guidance with no ceiling growth and no host name.

**Non-Goals:**
- Writing any state, replacing the session monitor, rendering a UI, or deciding readiness. The existing helpers and workflows still decide; the export reports what the files say.

## Decisions

### Decision 1: One script with three views, not three scripts

`view-export.ts <status|review|readiness> <repo-root> [--run <id>] [--mr <iid>] [--head <sha>]`. The views share the evidence record, the file reader, and the output rules, so one file keeps them from drifting. The state root comes from `resolveStateRoot` (the `DELIVERY_STATE_ROOT` override, else `<repo-root>/.delivery`) and the review root is `<repo-root>/.review`.

### Decision 2: Evidence states, and a verdict only from current evidence

Each evidence item carries `state`: `current`, `missing`, `stale`, or `malformed`, with a short plain `detail`. A review or readiness verdict is `null` unless every item it depends on is `current`, and the schema itself rejects a snapshot that breaks this. The review decision reuses `decideStage3Readiness` so the view cannot disagree with the conductor. The readiness verdict is the GO or NO-GO the brief itself states, taken only when the brief's directory and its own "Checked at commit" stamp both match the expected head. A conductor-written ledger row is never used as review evidence, as the readiness workflow already says.

### Decision 3: Exit codes fail closed

Exit 0 means a snapshot was printed and all its evidence is current. Exit 3 means a snapshot was printed with at least one item that is not current. Exit 1 means unusable input; stdout is empty and stderr says why. A caller that only checks the exit code never reads partial evidence as a pass.

### Decision 4: The expected head is explicit, or the repository head

`--head <40 hex>` wins. Otherwise the head comes from `git rev-parse HEAD` run through the repository's hardened git helper. If neither works, the command exits 1 rather than guess. Pinned folders for other heads are listed under `pinnedHeads` so a surface can say "reviewed at an older head".

### Decision 5: Read safely, cap, and withhold

Artifact reads accept only regular, non-symlink files of at most 1 MiB, and path parts are validated (`iid` digits, head 40 hex, run id letters, digits, and hyphens) so no argument escapes the review root or the runs folder. Free text copied from a ledger or brief is dropped when it looks like it carries a secret (reusing the resume packet's structural check); the line becomes a fixed withheld marker. Ledger verdict rows carry only the fields the snapshot names.

### Decision 6: Guidance goes in a new reference, linked from help

`skills/delivery/reference/artifact-views.md` has no size ceiling and is loaded only when a surface renders a view. A one-line pointer in `reference/help.md` makes it reachable without growing a ceilinged file. The text says "visual artifact surface" and names no host.

## Test seams

- **Seam A, the exporter's pure functions and its CLI run against a temporary repository fixture, in `factory/scripts/view-export.test.ts`.** This is the highest stable public seam: the same command an operator runs. It catches shape drift, evidence classification, fail-closed exits, determinism, secret withholding, and any file write (the test snapshots the whole fixture tree before and after). It misses how a real host renders the JSON.
- **Seam B, the generic references read by `skills/delivery/checks/delivery-specs.test.ts`, plus the existing generic boundary and skill-size suites.** It catches the guidance losing a rule, a host name entering a generic file, or a ceiling growing. It does not prove a surface follows the guidance.

No fake is needed: both seams read files in a temporary directory or in the repository.

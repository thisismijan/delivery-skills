# Proposal: Digest Stage Hotspots and Deduplicated Summary

## Why

In the Agent Session Monitor's `Digest` tab (`factory/scripts/monitor-ui.ts`), `/api/digest` already returns `stageHotspots` computed by `factory/scripts/improvement-digest.ts` (including per-stage dispatch, review-round, failure, and stop counts), yet `renderDigest` ignores `data.stageHotspots` completely. At the same time, `renderDigest` prints every line of `data.summary` (which includes a `"Measured token runs: X of Y..."` line) and then appends a second `"Measured runs: X | Unmeasured runs: Y | Avg tokens: ..."` line from `data.costTrends`, duplicating measured-runs counts in the summary card.

## What Changes

- Deduplicate measured-runs and unmeasured-runs summary lines inside `renderDigest` in `factory/scripts/monitor-ui.ts` so that when `data.costTrends` is present, redundant measured/unmeasured run summary lines from `data.summary` are skipped while non-redundant summary lines (such as run counts, top friction cluster, or no-history messages) are preserved; when `data.costTrends` is absent, retain `data.summary` lines intact; also deduplicate identical repeated lines within `data.summary`.
- Render a dedicated `Stage hotspots` section (`<section class="digest-card stage-hotspots-card">` with `<h2>Stage hotspots</h2>`) inside `renderDigest` displaying each `data.stageHotspots` entry's stage name, dispatch count, review-round count, failure count, and stop count using strictly `document.createElement` and `textContent`.
- Render an explicit empty-state element (`<div class="empty">No stage hotspots recorded yet.</div>`) inside the `Stage hotspots` section when `data.stageHotspots` is empty or omitted, without runtime errors.
- Preserve existing Digest sections (`Top recurring papercut clusters (read-only)` and `Recorded spend summaries`) unchanged and strictly `textContent`-only.

## Capabilities

### New Capabilities

- `monitor-digest-hotspots`: Deduplicated measured-runs summary rendering and dedicated `Stage hotspots` section with explicit empty-state handling in the Digest tab of the Agent Session Monitor.

### Modified Capabilities

- None.

## Impact

- Confined strictly to `renderDigest` (and its local helpers) in `factory/scripts/monitor-ui.ts` and new unit/DOM tests in `factory/scripts/monitor-ui.test.ts`.
- Reuses existing `.digest-card`, `.cluster-card`, `.card-top`, `.task`, `.activity`, `.empty`, and `tag(...)` styling without modifying `STYLE`, `<header>`, or `renderGuardrailsDialog`.

## Out of Scope

- Changes to `buildImprovementDigest` hotspot aggregation math or papercut clustering logic in `factory/scripts/improvement-digest.ts`.
- Interactive charts, sorting controls, or CSV export on the Digest tab.
- Automated remediation or seed-command execution from the browser UI.

# Spec Delta

## Purpose

Deduplicate measured-runs and unmeasured-runs summary lines in the Agent Session Monitor `Digest` tab and render a dedicated `Stage hotspots` section with explicit empty-state handling using `textContent`-only DOM construction.

## ADDED Requirements

### Requirement: Deduplicated Digest summary measured-runs lines
When `renderDigest(data)` in `factory/scripts/monitor-ui.ts` renders the Digest summary card, it SHALL avoid repeating measured-runs or unmeasured-runs counts when both `data.summary` and `data.costTrends` are present: redundant measured/unmeasured run summary lines from `data.summary` SHALL be omitted in favor of the single consolidated `costTrends` summary line, while non-redundant `data.summary` lines SHALL be preserved. When `data.costTrends` is absent, `data.summary` lines SHALL be rendered intact. Exact duplicate lines within `data.summary` SHALL be rendered once.

#### Scenario: Summary and costTrends both report measured-runs counts
- **GIVEN** a digest payload where `data.summary` contains a `"Measured token runs: 2 of 5 (missing token counts are never fabricated)."` line alongside non-redundant lines (`"Analyzed 5 run(s)..."`, `"Top friction cluster: ..."`) and `data.costTrends` is present with `measuredRuns: 2`, `unmeasuredRuns: 3`
- **WHEN** `renderDigest` renders the Digest tab
- **THEN** the summary card displays the consolidated `costTrends` measured/unmeasured runs line once, omits the redundant `"Measured token runs: ..."` line from `data.summary`, and preserves all non-redundant `data.summary` lines

#### Scenario: costTrends absent retains summary lines and deduplicates exact repeats
- **GIVEN** a digest payload where `data.costTrends` is omitted or `null` and `data.summary` includes a measured-runs line plus an identical repeated summary line
- **WHEN** `renderDigest` renders the Digest tab
- **THEN** the measured-runs line from `data.summary` is rendered and identical duplicate lines appear only once

### Requirement: Dedicated Stage hotspots section with safe textContent rendering and empty state
`renderDigest(data)` in `factory/scripts/monitor-ui.ts` SHALL render a dedicated `<section class="digest-card stage-hotspots-card">` with heading `<h2>Stage hotspots</h2>` using strictly `document.createElement` and `textContent` (zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`). When `data.stageHotspots` contains one or more entries, each entry SHALL display its stage name, dispatch count, review-round count, failure count, and stop count safely (coercing missing or non-numeric counts to `0` and rendering hostile stage names as inert text). When `data.stageHotspots` is empty or omitted, the section SHALL render an explicit empty-state element (`<div class="empty">No stage hotspots recorded yet.</div>`) without runtime errors. Existing `Top recurring papercut clusters (read-only)` and `Recorded spend summaries` sections SHALL remain intact.

#### Scenario: Non-empty stageHotspots render all required metrics safely via textContent
- **GIVEN** a digest payload with one or more `stageHotspots` entries including a stage with non-zero dispatches, review rounds, failures, and stops, a stage with a hostile HTML-like name, and an entry with missing/non-numeric counts
- **WHEN** `renderDigest` renders the Digest tab
- **THEN** the `Stage hotspots` section renders each stage name alongside its dispatch, review-round, failure, and stop counts using `textContent` only, hostile strings appear as inert text with zero injected elements, existing papercut clusters and spend summaries remain rendered, and the rendered dashboard script contains no HTML-injecting APIs

#### Scenario: Empty or omitted stageHotspots renders explicit empty-state message
- **GIVEN** a digest payload where `data.stageHotspots` is `[]` or omitted (`undefined`)
- **WHEN** `renderDigest` renders the Digest tab
- **THEN** the `Stage hotspots` section renders `<div class="empty">No stage hotspots recorded yet.</div>` without throwing runtime errors

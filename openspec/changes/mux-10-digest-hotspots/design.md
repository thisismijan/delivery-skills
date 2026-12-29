# Design: Digest Stage Hotspots and Deduplicated Summary

## Context

`factory/scripts/improvement-digest.ts` builds an `ImprovementDigest` payload served by `GET /api/digest`. The payload includes:

- `summary: string[]` (containing run count, optional top friction cluster, and `"Measured token runs: <m> of <n> (missing token counts are never fabricated)."`).
- `costTrends: { measuredRuns, unmeasuredRuns, averages, trends }`.
- `stageHotspots: DigestStageHotspot[]` where each entry carries `{ stage, dispatches, failed, stopped, greenGateAttempts, reviewRounds, voidedVerdicts }`.
- `clusters: DigestPapercutCluster[]` and `spendSummaries: DigestSpendSummary[]`.

`renderDigest(data)` in `factory/scripts/monitor-ui.ts` renders this payload into `#digest-view` using `el(...)` and `tag(...)` (`document.createElement` + `textContent`).

## Decisions

### 1. Summary Line Deduplication (`renderDigest` in `monitor-ui.ts`)

Add a small local predicate `isRedundantMeasuredRunsLine(line)` right above `renderDigest` inside `SCRIPT_BODY`:

- Matches trimmed summary lines that report measured/unmeasured run counts:
  - `/^measured\s+(?:token\s+)?runs\s*:/i`
  - `/^unmeasured\s+(?:token\s+)?runs\s*:/i`
  - lines containing both `/\bmeasured\s+(?:token\s+)?runs\b/i` and `/\bunmeasured\s+(?:token\s+)?runs\b/i`
- Maintain a `seenSummary = Object.create(null)` set while iterating `data.summary`:
  - Ignore empty/whitespace-only lines and skip any exact duplicate trimmed line already emitted.
  - When `data.costTrends` is present (`Boolean(data.costTrends && typeof data.costTrends === "object")`), skip lines matching `isRedundantMeasuredRunsLine(text)` so the single consolidated `costTrends` line (`Measured runs: <m> | Unmeasured runs: <u> | Avg tokens: <tokenLabel>`) is the sole measured/unmeasured runs line in the summary card.
  - When `data.costTrends` is absent (`null`/`undefined`), keep all non-duplicate `data.summary` lines intact.
  - Always preserve non-redundant summary lines (`Analyzed N run(s)...`, `Top friction cluster...`, `No run history found...`).

### 2. Dedicated `Stage hotspots` Section (`renderDigest` in `monitor-ui.ts`)

Add a local `safeCount(value)` helper (`var n = Number(value); return Number.isFinite(n) && n >= 0 ? n : 0;`) and render a `<section class="digest-card stage-hotspots-card">` immediately after `summaryCard` and before `clustersCard`:

- Always append `<h2>Stage hotspots</h2>`.
- Normalize `data.stageHotspots`: filter to valid non-null objects when `Array.isArray(data.stageHotspots)`, else `[]`.
- When the normalized array is empty, append `<div class="empty">No stage hotspots recorded yet.</div>`.
- Otherwise, for each hotspot entry `h`, render a `<div class="cluster-card stage-hotspot-row">` containing a `<div class="card-top">` with:
  - `<div class="task">` showing `stageName` (`h.stage` stringified, defaulting to `"unknown"` if null/blank) via `textContent`.
  - `tag("dispatches: " + safeCount(h.dispatches), "mono")`
  - `tag("review rounds: " + safeCount(h.reviewRounds), reviewRounds > 0 ? "needs-input" : "mono")`
  - `tag("failed: " + safeCount(h.failed), failed > 0 ? "stop" : "mono")`
  - `tag("stopped: " + safeCount(h.stopped), stopped > 0 ? "idle" : "mono")`
- All nodes are built solely through `el(...)` and `tag(...)` (`document.createElement` + `textContent`), ensuring hostile strings (e.g. `<img src=x onerror=alert(1)>`) render as inert text with zero HTML-injecting APIs.

### 3. Existing Digest Sections & Disjoint Edit Scope

- Keep `Top recurring papercut clusters (read-only)` and `Recorded spend summaries` unchanged.
- Do not modify `factory/scripts/improvement-digest.ts`, `STYLE`, `<header>`, or `renderGuardrailsDialog` so changes remain completely conflict-free with concurrent UI work.

## Risks / Trade-offs

- Reusing existing CSS classes (`.digest-card`, `.cluster-card`, `.card-top`, `.task`, `.tag.mono`, `.tag.needs-input`, `.tag.stop`, `.tag.idle`, `.empty`) keeps visual styling consistent with the rest of the Digest tab while avoiding any edits to `STYLE`.
- Non-standard custom phrasing for measured-runs lines in `data.summary` that does not match the measured/unmeasured run count patterns will conservatively be preserved rather than accidentally suppressing useful summary context.

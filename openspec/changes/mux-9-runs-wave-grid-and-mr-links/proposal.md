# Proposal: Runs and Inbox Parallel Wave Grid and Clickable MR Links

## Why

In the `Runs & Inbox` tab of the Agent Session Monitor (`factory/scripts/monitor-ui.ts`), `renderRunCard` currently displays wave summaries as flat badges and then repeats every ticket in a single flat vertical list below the dependency DAG. For multi-ticket parallel waves, this produces a tall narrow column with duplicated wave context, making wave progress harder to scan. In addition, merge request references (`ticket.mr` and `inboxItem.mr`) render as static non-clickable tags even when the run ledger records an `https://` GitLab or GitHub target repository, and `monitor-runs.ts` does not yet surface the ledger's `Target repo:` header field in `MonitorRun`.

## What Changes

- Surface the run ledger's optional `Target repo:` header line as `targetRepo: string | null` on `MonitorRun` in `factory/scripts/monitor-runs.ts` (scrubbed via `scrubCommandOutput`) without modifying DAG calculation, run discovery, or CAS approval behavior.
- Replace the flat wave badges and duplicate vertical `.ticket-list` inside `renderRunCard` in `factory/scripts/monitor-ui.ts` with wave-grouped sections (`.wave-groups` / `.wave-section`) containing a wave heading (`Wave 0`, `Wave 1`, etc., plus a fallback group for any ungrouped tickets so no ticket is ever dropped) and a responsive multi-column CSS grid (`.wave-ticket-grid`) of ticket cards (`.wave-ticket-card`).
- Preserve the existing dependency DAG SVG, budget gauge, inbox CAS approval forms, and all per-ticket metadata (`key`, `title`, `stage`, `status`, `mr`, `blockedBy`, and the `Inspect verdict / diff` button) while ensuring each ticket renders once inside its wave grid.
- Add a strict `resolveMrHttpsUrl(targetRepo, mrRef)` validator in `factory/scripts/monitor-ui.ts` and render `ticket.mr` and `inboxItem.mr` as clickable `<a href="..." target="_blank" rel="noopener noreferrer">` elements only for validated `https://` GitLab or GitHub URLs, falling back to plain `textContent` `<span>` tags for local paths, non-HTTPS schemes (`http:`, `ssh:`, `javascript:`, `data:`), embedded credentials, query/hash injection, unknown hosts, or malformed MR references.
- Keep all DOM construction strictly `textContent`-based with zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Arrange `Runs & Inbox` run card tickets into a deduplicated responsive multi-column parallel wave grid and render validated `https://` GitLab/GitHub MR references as safe external links with plain-text fallback.

## Impact

- Scoped to the Runs & Inbox CSS and rendering helpers of `factory/scripts/monitor-ui.ts`, header parsing in `factory/scripts/monitor-runs.ts`, `factory/scripts/monitor-ui.test.ts`, and `factory/scripts/monitor-runs.test.ts`.
- Does not touch header controls, session cards, `#provider-strip`, `#kpi-tokens`, `#kpi-monthly-usd`, DAG calculation, run discovery, or CAS approval endpoints.

## Out of Scope

- Changes to `monitor-runs.ts` DAG calculation, run discovery, or CAS approval endpoint behavior.
- Interactive drag-and-drop wave re-ordering or inline MR approval from the monitor UI.
- Support for custom self-hosted non-HTTPS git forge URL schemes.

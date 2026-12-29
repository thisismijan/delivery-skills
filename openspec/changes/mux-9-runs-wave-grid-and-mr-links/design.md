# Design: Runs and Inbox Parallel Wave Grid and Clickable MR Links

## Context

`factory/scripts/monitor-runs.ts` aggregates `.delivery/runs/*.md` ledgers into `MonitorRun` snapshots consumed by `GET /api/runs`. `factory/scripts/monitor-ui.ts` renders each `MonitorRun` inside the `Runs & Inbox` tab via `renderRunCard(run)`. Currently, `renderRunCard` renders wave summaries as flat badges, renders the inline DAG SVG, and then renders every ticket again in a flat `.ticket-list`. Merge request references (`ticket.mr` and `inboxItem.mr`) are rendered as static `<span class="tag mono">` tags.

## Decisions

### 1. Expose `targetRepo` from Run Ledger Header (`monitor-runs.ts`)

Delivery run ledgers follow the documented header format in `skills/delivery/workflows/delivery-ledger.md`:

```markdown
Target repo: <path or remote URL>
```

Update `parseHeader(markdown)` in `factory/scripts/monitor-runs.ts` to capture the optional `Target repo:` header line (scrubbed via `scrubCommandOutput`) before the first `## ` heading and expose `targetRepo: string | null` on `MonitorRun`. Leave DAG computation (`computeWaves`, `summarizeWaves`), run discovery, `detectInboxItems`, and `applyInboxApproval` completely unchanged.

### 2. Deduplicated Parallel Wave Grid (`monitor-ui.ts`)

Confine all UI edits strictly to the Runs & Inbox CSS block and `renderRunCard` helper functions in `factory/scripts/monitor-ui.ts`:

- Add `groupTicketsByWave(run)`:
  - When `run.waves` is non-empty, iterate each wave summary in order, collecting its matching tickets (from `w.keys` and any unplaced ticket whose `t.wave === w.wave`) while tracking placed ticket keys/instances so no ticket can appear twice.
  - Any remaining tickets in `run.tickets` not covered by `run.waves` are grouped by their numeric `t.wave` (ascending) or placed in a fallback `"Other tickets"` section so no ticket is ever dropped.
  - When `run.waves` is empty or absent, group `run.tickets` by numeric `t.wave` (defaulting to `0`) sorted ascending.
- Render `.wave-groups` after `.dag-wrap`, with one `.wave-section` per wave:
  - `.wave-head` displays `<h3>` (`Wave 0`, `Wave 1`, or fallback heading), ticket count tag, and wave status badge (`done`, `active`, `waiting`, `paused`, `pending`).
  - `.wave-ticket-grid` uses CSS Grid (`display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px;`) containing one `.wave-ticket-card` per ticket in that wave.
  - Each `.wave-ticket-card` preserves `key`, `stage`, `mr` (via `renderMrBadge`), `title`, `status`, `blockedBy`, and the `Inspect verdict / diff` button wired to `openVerdictDrawer(run.runId, t)`.
- Remove the old flat `waveRow` badges and redundant flat `.ticket-list` so each ticket appears once in the wave grid while keeping the DAG SVG, budget gauge, verdict drawer, and typed CAS inbox forms intact.

### 3. Strict HTTPS GitLab/GitHub MR URL Resolution (`monitor-ui.ts`)

Add pure helpers `forgeKindFromHost`, `parseValidatedForgeUrl`, `resolveMrHttpsUrl(targetRepo, mrRef)`, `formatMrLabel(mrRef, targetRepo)`, and `renderMrBadge(mrRef, targetRepo)`:

- **Allowed forge hosts:** `gitlab.com`, `github.com`, or self-hosted DNS hostnames starting with `gitlab.` or `github.` (`/^gitlab(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i` and `/^github(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i`). Unknown hosts fail closed.
- **Strict URL checks:** Parse via `new URL(...)`; require `protocol === "https:"`, empty `username` and `password`, no `@`, no `?` or `#` (empty `search` and `hash`), no backslashes, no empty path segments (`//`), and safe path segments (`/^[A-Za-z0-9._-]+$/`, rejecting `.` and `..`).
- **Direct MR/PR URLs:** If `mrRef` is an `https://` URL, validate it directly against the same forge rules and require `/-/merge_requests/<positive-int>` (with `>= 2` repo segments) for GitLab or `/pull/<positive-int>` (with exactly 2 repo segments) for GitHub. Any other scheme (`http:`, `javascript:`, `data:`, `ssh:`) returns `null`.
- **Relative MR refs:** Match positive integer refs in `!123`, `#123`, `PR #123`, or bare `123` form (`[1-9]\d*`; rejecting `0`, negative, or trailing garbage). Strip trailing `/` and trailing `.git` from the validated `targetRepo` path, verify segment counts (`>= 2` without `-` for GitLab; `=== 2` for GitHub), and emit `<origin>/<repo>/-/merge_requests/<id>` for GitLab or `<origin>/<repo>/pull/<id>` for GitHub.
- **Safe rendering:** When `resolveMrHttpsUrl` returns a validated `https://` URL, render `<a class="tag mono mr-link">` with `href`, `target="_blank"`, `rel="noopener noreferrer"`, and `textContent`. Otherwise render a plain `<span class="tag mono">` with `textContent` and zero `href`. Apply `renderMrBadge` to both `ticket.mr` and `inboxItem.mr`.
- **DOM safety:** Strictly `document.createElement` + `textContent` + `setAttribute`, zero `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write`.

## Risks / Trade-offs

- Self-hosted GitLab or GitHub instances whose hostnames do not start with `gitlab.` or `github.` will intentionally fall back to plain-text MR tags rather than risking open links to unverified hosts; this matches the fail-closed requirement in the ticket.
- Existing Mission Control tests continue passing because `.dag-wrap` (`svg`), `.budget-box`, `.inspect-btn`, `.approval-words`, and `.approval-submit` remain intact inside `renderRunCard`.

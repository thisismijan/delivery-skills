## 1. Tests

- [x] 1.1 Add unit tests in `factory/scripts/monitor-runs.test.ts` verifying `aggregateRuns` parses the optional `Target repo:` ledger header into `run.targetRepo` (and returns `null` when absent) without changing DAG waves, run discovery, or CAS approval behavior.
- [x] 1.2 Add DOM tests in `factory/scripts/monitor-ui.test.ts` covering multi-wave parallel `.wave-ticket-grid` rendering with zero duplicate ticket entries, fallback grouping for ungrouped tickets, preserved DAG SVG + per-ticket metadata + `Inspect verdict / diff` drawer, valid `https://` GitLab (`!123`, subgroup `.git`, self-hosted `gitlab.*`) and GitHub (`#45`, `PR #45`, self-hosted `github.*`) clickable MR links (`target="_blank"`, `rel="noopener noreferrer"`) on both tickets and inbox items, direct `https://` MR/PR URLs, and plain-text `<span>` fallback (zero `href`, zero HTML-injecting APIs) for local paths, `http://`, `ssh://`, `git@`, `javascript:`, `data:`, embedded credentials, query/hash injection, unknown hosts, and malformed MR references.

## 2. Implementation

- [x] 2.1 Expose optional `Target repo:` ledger header as scrubbed `targetRepo: string | null` on `MonitorRun` in `factory/scripts/monitor-runs.ts`.
- [x] 2.2 Implement `resolveMrHttpsUrl`, `formatMrLabel`, `renderMrBadge`, `groupTicketsByWave`, wave-grid CSS (`.wave-groups`, `.wave-section`, `.wave-head`, `.wave-ticket-grid`, `.wave-ticket-card`, `a.mr-link`), and upgraded `renderRunCard` strictly within the Runs & Inbox section of `factory/scripts/monitor-ui.ts` using `textContent`-only DOM construction.
- [x] 2.3 Run `bun run check` and `bun test --timeout 30000 scripts/monitor-ui.test.ts scripts/monitor-runs.test.ts scripts/monitor-server.test.ts` in `factory/` and mark all tasks complete.

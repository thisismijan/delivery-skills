## 1. Tests

- [x] 1.1 Update existing `monitor-ui.test.ts` unviewed fixtures to include `attention.state === "finished_unviewed"` and add tests proving `"finished"` and `"idle"` sessions >24h old, without `finished_unviewed` attention, or with invalid/missing timestamps fail closed while recent `finished_unviewed` sessions (including `"idle"` `claude-code` / `cursor-ide` sessions and valid `attention.updatedAt` precedence) count as unviewed and clear on `Mark viewed`.
- [x] 1.2 Add `monitor-menubar.test.ts` tests proving `groups.unviewed` sorts newest-first with deterministic ascending `id` tie-breaking across `pollMonitor`, `formatSwiftBar`, `formatJson`, and `text` CLI output, proving `sessionCompletionMs` honors valid `attention.updatedAt` precedence and fails closed on invalid/empty `updatedAt`, verifying `AgentMonitorBar.swift` newest-first sort helpers, and verifying `emergencyStopSessions` requests `/api/sessions?refresh=1`.

## 2. Implementation

- [x] 2.1 Update `isUnviewedFinished`, `effectiveAttention`, and recency helpers in `factory/scripts/monitor-ui.ts`.
- [x] 2.2 Sort `groups.unviewed` newest-first with ascending `id` tie-breaking and pass `?refresh=1` from `emergencyStopSessions` in `factory/scripts/monitor-menubar.ts`.
- [x] 2.3 Sort unviewed completions newest-first with ascending `id` tie-breaking in `factory/scripts/menubar/AgentMonitorBar.swift`.
- [x] 2.4 Run `bun run check`, `bun test --timeout 30000 scripts/monitor-ui.test.ts scripts/monitor-menubar.test.ts scripts/monitor-server.test.ts`, and `swiftc -parse scripts/menubar/AgentMonitorBar.swift`.

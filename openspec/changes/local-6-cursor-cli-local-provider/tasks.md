## 1. Tests

- [x] 1.1 Prove live Cursor CLI sessions with read-only `store.db` and transcript data render normalized metrics without modifying `~/.cursor/`.
- [x] 1.2 Prove utility subcommands and unrelated `*-agent` binaries are excluded from live session discovery.
- [x] 1.3 Prove whole-token chat ID matching, newest-first concurrent same-cwd matching, and the `mtimeMs >= startedAtMs - 2000` skew guard prevent misattribution.
- [x] 1.4 Prove read-only `.delivery/` linkage attaches `runId`, `key`, `mr`, and `runTokens` without mutating `.delivery/`.
- [x] 1.5 Prove corrupt `store.db` and malformed JSONL transcripts degrade safely with sanitized single-line warnings.
- [x] 1.6 Prove bounded `(path, mtimeMs, size)` caching reuses parsed metadata on unchanged files and invalidates on updates.
- [x] 1.7 Prove missing installation reports `mode: "absent"` and zero active sessions reports `mode: "available"` with an empty list cleanly.
- [x] 1.8 Prove `stopSession` and `defaultKillProcessTree` terminate a real parent plus backgrounded grandchild process tree and refuse unsafe IDs, `pid <= 1`, `pid === process.pid`, monitor ancestors, and shared `pgid === pid` without signalling.
- [x] 1.9 Prove `defaultProviders()` in `monitor-server.ts` wires `createCursorCliProvider` alongside `createDeliveryWorkerProvider`.

## 2. Implementation

- [x] 2.1 Implement `factory/scripts/cursor-cli-provider.ts` and wire `createCursorCliProvider` into `defaultProviders()` in `factory/scripts/monitor-server.ts` so every scenario above holds.

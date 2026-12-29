## 1. Tests

- [x] 1.1 Add unit tests in `factory/scripts/monitor-peek.test.ts` covering `cursor-ide` transcript Peek (`<composerId>.jsonl`, `<composerId>/<composerId>.jsonl`, `<parent>/subagents/<composerId>.jsonl`, real Cursor IDE `message.content` `text` + `tool_use` blocks, bounded >256KB tail reads, `maxEvents` cap at 5, symlinked project/`agent-transcripts`/file refusal, and path-traversal composer IDs) plus `openSessionTarget` for `cursor-ide` workspace sessions and workspace-less `task-*` subagents on macOS and Linux without falling back to `repoRoot`.
- [x] 1.2 Extend `factory/scripts/cursor-ide-provider.test.ts` to verify `workspacePath` extraction from `workspaceUris`, `.code-workspace` normalization, symlinked `workspace.json` refusal, and zero-write preservation.
- [x] 1.3 Add UI tests in `factory/scripts/monitor-ui.test.ts` verifying that HTTP 403 responses on Open and other POST actions (both CSRF-specific and generic/non-JSON 403s) display a plain-text reload instruction without HTML injection, and add an end-to-end `cursor-ide` Peek test in `factory/scripts/monitor-server.test.ts`.

## 2. Implementation

- [x] 2.1 Implement `readCursorIdePeek` and shared Cursor transcript parsing in `factory/scripts/monitor-peek.ts` with strict `isSafeId`, `verifyPathWithinRoot` symlink/realpath confinement, bounded tail reads, and up to 5 sanitized `user`/`assistant`/`tool` events, and verify `openSessionTarget` `cursor-workspace` and `cursor-app` behavior.
- [x] 2.2 Verify and harden `workspacePath` extraction and propagation in `factory/scripts/cursor-ide-provider.ts` and confine `factory/scripts/monitor-ui.ts` changes to `postJson` HTTP 403 reload guidance.
- [x] 2.3 Run `verify-change.ts`, `cd factory && bun run check`, and `bun test --timeout 30000 scripts/cursor-ide-provider.test.ts scripts/monitor-peek.test.ts scripts/monitor-ui.test.ts scripts/monitor-server.test.ts`, then commit, push, and open a non-Draft GitLab MR.

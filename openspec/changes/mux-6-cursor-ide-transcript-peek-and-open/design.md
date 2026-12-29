# Design: Cursor IDE Transcript Peek and Workspace or App Open Support

## Context

`factory/scripts/monitor-peek.ts` already implements bounded, symlink-safe transcript peeking for `claude-code`, `codex-cli`, `delivery`, and `cursor-cli`, and `factory/scripts/monitor-server.ts` already forwards `cursorHome` via `discoveryOptions` into `readSessionPeek` and `openSessionTarget`. Meanwhile, `factory/scripts/monitor-types.ts` already defines `workspacePath?: string` on `AgentSession`.

## Decisions

### 1. Safe `workspacePath` extraction and propagation in `cursor-ide-provider.ts`

- Parse local workspace paths via `extractLocalWorkspacePath(raw)`:
  - Convert `file://` URLs with `fileURLToPath`; reject all other URI schemes.
  - Reject relative paths, dash-prefixed values (option injection), NUL bytes, and ASCII control characters (`< 32` or `127`).
  - Normalize with `path.resolve` and strip trailing `.code-workspace` filenames to their parent directory.
- Extract from `trackedGitRepos[].repoPath`, `workspaceIdentifier.uri.{fsPath,path,external}`, and `workspaceUris[]` in `state.vscdb`, plus `workspace.json` (`folder` or `workspace`, read only when `statRegularNonSymlink` succeeds).
- Propagate parent `repo` and `workspacePath` to child subagents via both `subagentComposerIds` and `parentComposerId` / `subagentInfo.parentComposerId` / `subagentInfo.rootParentConversationId` without modifying any SQLite read-only snapshot semantics.

### 2. Cursor IDE transcript Peek in `monitor-peek.ts`

- For `session.provider === "cursor-ide"`, extract `composerId` from `session.id` (`cursor-ide:<composerId>`) and validate strictly with `isSafeId(composerId)` (`SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/`, no `..`, `/`, `\`, or control chars).
- Resolve candidate transcript files under `<cursorHome>/projects/*/agent-transcripts/`:
  1. `<txDir>/<composerId>.jsonl`
  2. `<txDir>/<composerId>/<composerId>.jsonl`
  3. `<txDir>/<composerId>/transcript.jsonl`
  4. `<txDir>/<parentDir>/subagents/<composerId>.jsonl` (bounded one level deep, skipping symlinks)
- Every directory and candidate file passes `verifyPathWithinRoot(cursorHome, candidate, kind)` (walking every path segment with `lstat` to reject symlinks and confirming `realpath` stays strictly inside `realpath(cursorHome)`).
- Read bounded tails with `readTailBounded(candidate, cursorHome)` (`MAX_TAIL_BYTES = 256 KB`), discarding any truncated leading line.
- Parse both Cursor IDE nested `message.content` block arrays (`{ type: "text", text }`, `{ type: "tool_use" | "tool_call", name }`, `{ type: "tool_result", ... }`, unwrapping `<user_query>...</user_query>` when present in user turns) and flat Cursor JSONL rows (`{ role, content, tool_name }`), emitting sanitized `user`, `assistant`, and `tool` `PeekEvent` entries and slicing to the last `maxEvents` (default 5, capped at 5).
- Never fall back to `options.repoRoot` when `workspacePath` is absent.

### 3. Workspace or App Open targeting in `monitor-peek.ts`

- Extend `OpenTargetKind` with `"cursor-app"`.
- For `cursor-ide`:
  - If `workspacePath` (or `cwd`) resolves to an existing safe local directory via `validateLocalDirectory`, open `cursor-workspace` (`["cursor", safeWorkspace]`).
  - If a valid HTTPS `mrUrl`/`prUrl`/`url` is present and no workspace exists, open the URL.
  - If `candidateWorkspace === undefined` (for example a `task-*` subagent with no bound workspace), focus `cursor-app` (`["open", "-a", "Cursor"]` on `darwin`, `["cursor"]` on Linux/other platforms) without falling back to `repoRoot`.
  - If an explicit `workspacePath` was provided but fails validation (relative, dash-prefixed, or nonexistent), refuse cleanly with `ok: false` so invalid paths are never silently masked.

### 4. Plain-text HTTP 403 CSRF reload hint in `monitor-ui.ts`

- Confine edits in `factory/scripts/monitor-ui.ts` strictly to `postJson(url, body)`:
  - Tolerate non-JSON 403 response bodies via `res.json().catch(() => null)`.
  - Whenever `!res.ok` and `res.status === 403`, append a clear plain-text reload hint instructing the user to reload the page to refresh the CSRF token (avoiding duplicate text if the server message already mentions reloading).
  - Existing callers (`openSession`, `reportOutcome`, `sendFollowup`, `saveGuardrails`, `submitApproval`) already render `err.message` via `textContent`.

## Risks / Trade-offs

- Subagent transcripts stored under `<parent>/subagents/<composerId>.jsonl` add one bounded `readdir` pass over `agent-transcripts` only when the direct `<composerId>.jsonl` and `<composerId>/<composerId>.jsonl` paths do not exist, keeping common lookups fast while supporting Cursor IDE's nested subagent layout.
- Keeping `discoverSessionCwd` silent for `cursor-ide` ensures workspace-less `task-*` subagents deterministically focus `cursor-app` instead of inheriting an unrelated path.

# Design: OpenAI Codex CLI local session provider

## Architecture

One module, `factory/scripts/codex-cli-provider.ts`, exports `createCodexCliProvider(options)` returning a `SessionProvider` with id `codex-cli`. Every side-effecting seam is injectable: `listProcesses`, `killProcessTree`, `env`, `codexDir`.

## Discovery

`codexDir` defaults to `env.CODEX_HOME` or `~/.codex`. A missing directory yields `absent`. Rollout logs are found by walking `sessions/` recursively, skipping symlinks. Only the first line of each log is read for matching (`session_meta` id and `cwd`).

## Live matching

Processes come from `listProcesses()`. The default runs a read-only `ps` scan, keeps `codex` CLI processes, drops children of another codex process (the node wrapper and its native child count once), and reads `/proc/<pid>/cwd`. A process matches a log first by a session id in its arguments, then by `cwd`: the most recently updated unclaimed log for that cwd goes to each process. Unmatched logs are not listed at all, so history can never look active or killable.

## Tokens

`event_msg` `token_count` events carry cumulative `total_token_usage`. When the total falls below the previous raw total (a compaction reset), the previous raw values are added to a carried offset. Reported values are offset plus current raw values, per field, so they never decrease.

## Task and activity

Task is the first real user prompt (`event_msg` `user_message`, else a `response_item` user message that is not injected context). Activity is the latest tool call, assistant message, or turn status event, truncated and sanitized.

## Stop

`stopSession("codex-cli:<id>")` re-resolves live matches, refuses when none exists, and calls `killProcessTree(pid)`. The default sends SIGTERM to the descendants and root, then SIGKILL to survivors.

## Delivery linkage

When `repoRoot` is known, `<stateRoot>/workers/*/dispatch.json` is read; a worker key that appears as a word in the cwd path links the session (`delivery` metadata). Nothing is written.

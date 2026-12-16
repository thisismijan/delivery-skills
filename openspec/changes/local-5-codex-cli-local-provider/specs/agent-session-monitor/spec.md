# Spec Delta

## Purpose

Show local OpenAI Codex CLI sessions in the provider-agnostic monitor, with metrics and a stop control, without touching Codex logs or `.delivery/` data.

## ADDED Requirements

### Requirement: Codex CLI live session reporting
The `codex-cli` provider SHALL list a rollout log under `<codexDir>/sessions` as a local session only when a live `codex` process matches it. It SHALL report duration, assigned task, live activity, and token totals that never decrease across context compactions.

#### Scenario: Live codex process shows task, activity, and monotonic tokens across compaction
- **GIVEN** a live `codex` process whose working directory matches a rollout log whose token counter drops after a compaction
- **WHEN** the provider lists sessions
- **THEN** the session shows duration, first user prompt, latest activity, and totals that never fall below the pre-compaction total

#### Scenario: Process matched by session id in its arguments
- **GIVEN** two rollout logs in one directory and a live `codex resume <session-id>` process naming the older log
- **WHEN** the provider lists sessions
- **THEN** only the named log is listed

### Requirement: Unlinked rollout logs are never active
A rollout log with no matching live `codex` process SHALL NOT appear as an active or killable session. A `cwd` match SHALL NOT claim a log last updated before the process started (2 s skew allowed), and utility subcommands such as `login` and `mcp-server` are not sessions.

#### Scenario: Process started after an old rollout does not claim it
- **GIVEN** a finished rollout log and a live `codex` process in the same directory that started after the log was last updated
- **WHEN** the provider lists sessions
- **THEN** the old log is not listed and cannot be stopped

#### Scenario: Older rollout without a live process is excluded
- **GIVEN** a rollout log and no live `codex` process matching it
- **WHEN** the provider lists sessions
- **THEN** the log is not listed and no session has `canKill` true

### Requirement: Codex CLI session stop
`stopSession` SHALL accept `codex-cli:<sessionId>`, require a live matched process, stop its process tree, and return `{ ok, message }`. It SHALL refuse unknown or dead sessions. The HTTP stop routes and the `Kill` and `Kill All` UI controls belong to LOCAL-2, which calls `stopSession`.

#### Scenario: Stopping a live session stops its process tree
- **GIVEN** a live matched Codex session
- **WHEN** the operator stops `codex-cli:<sessionId>`
- **THEN** the process tree of the matched pid is stopped and the result is returned

#### Scenario: Unknown or dead session is refused
- **GIVEN** an id that is malformed, unknown, or whose process has exited
- **WHEN** the operator stops it
- **THEN** the result is not ok and no process is killed

### Requirement: Cheap repeated refreshes
Across refreshes the provider SHALL NOT re-read unchanged rollout logs. It SHALL cache log heads by path, mtime, and size, and parse only appended bytes of matched logs, keeping token totals monotonic.

#### Scenario: Unchanged logs are not re-read and appended bytes are parsed incrementally
- **GIVEN** a matched rollout log already listed once
- **WHEN** it is listed again unchanged, and then after new events are appended
- **THEN** the unchanged refresh reuses cached state and the later refresh reflects only the appended events

### Requirement: Degraded and read-only operation
The provider SHALL report `absent` when the Codex directory is missing, skip malformed log lines, and only read `.delivery/` data. It SHALL link a session to a delivery worker when the working directory names that worker key.

#### Scenario: Missing codex directory is absent
- **GIVEN** a Codex directory that does not exist
- **WHEN** the provider lists sessions
- **THEN** it reports `absent` with no sessions

#### Scenario: Malformed log lines degrade safely
- **GIVEN** a rollout log with malformed JSON lines among valid events
- **WHEN** the provider lists sessions
- **THEN** valid events still produce the session and the malformed lines are skipped

#### Scenario: Delivery linkage is read-only
- **GIVEN** a live session whose working directory names a delivery worker key
- **WHEN** the provider lists sessions
- **THEN** the session carries delivery run and key metadata and no file under the state root changes

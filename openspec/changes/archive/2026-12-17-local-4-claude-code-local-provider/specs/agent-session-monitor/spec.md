# Spec Delta

## Purpose

Show local Claude Code sessions in the agent session monitor with duration, task, activity, deduplicated tokens, and a safe `stopSession`. LOCAL-4 implements `stopSession` (process-tree termination and a structured result); LOCAL-2 owns the HTTP stop routes and the UI `Kill` / `Kill All` controls that call it and show the result banner.

## ADDED Requirements

### Requirement: Claude Code live session listing
The Claude Code provider SHALL read `<claudeDir>/sessions/*.json`, list only sessions whose PID is alive, and report duration, assigned task, live activity, and token usage parsed from the project transcript. It SHALL report `absent` when the Claude directory does not exist.

#### Scenario: Live session shows duration, task, activity, and tokens
- **GIVEN** a session file with a live PID and a project transcript with a user prompt and assistant tool use
- **WHEN** the provider lists sessions
- **THEN** one active local `claude-code` session shows its duration, task, latest activity, and token usage

#### Scenario: Stale session file with a dead PID stays hidden
- **GIVEN** a session file whose PID is not alive
- **WHEN** the provider lists sessions
- **THEN** that session is absent from the list

#### Scenario: Missing Claude directory reports absent
- **GIVEN** the Claude directory does not exist
- **WHEN** the provider lists sessions
- **THEN** it returns mode `absent` with no sessions

### Requirement: Deduplicated transcript token usage
The provider SHALL count assistant token usage once per `message.id`, keeping the highest usage entry, across the main transcript and subagent transcripts, and SHALL tolerate malformed or partial JSONL lines and malformed session files without failing.

#### Scenario: Streaming duplicates and subagents are counted once
- **GIVEN** a transcript repeating one `message.id` with growing usage plus a subagent transcript
- **WHEN** the provider lists sessions
- **THEN** totals use the final usage per unique `message.id` summed with the subagent usage, with no double counting

#### Scenario: Malformed files are isolated
- **GIVEN** a malformed session file and a transcript with a malformed trailing line
- **WHEN** the provider lists sessions
- **THEN** healthy sessions still list and the status message carries a sanitized warning

### Requirement: Read-only delivery linkage
The provider SHALL attach `.delivery/` run and key metadata to a session when its working directory matches a delivery worker in `<stateRoot>/workers/`, without creating, modifying, or deleting any file under the state root.

#### Scenario: Delivery worktree session links to its run
- **GIVEN** a session whose cwd is a worktree named for a worker key in a dispatched run
- **WHEN** the provider lists sessions
- **THEN** the session carries the run id and key and state-root files are unchanged

### Requirement: Stop a local Claude Code session
The provider SHALL stop a session by id `claude-code:<sessionId>` only when its recorded PID is a positive integer and alive, by stopping the local process tree, and SHALL refuse dead, invalid, or unknown sessions without signalling anything.

#### Scenario: Stopping a live session stops its process tree
- **GIVEN** a listed live session
- **WHEN** the operator stops it
- **THEN** the process tree killer is called with the session PID and the result is reported

#### Scenario: Dead or unknown sessions are refused
- **GIVEN** a stale session, an invalid PID, or an unknown session id
- **WHEN** the operator stops it
- **THEN** the result is not ok, and no process is signalled

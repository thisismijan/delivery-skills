# Spec Delta

## Purpose

Provide a bounded, strictly read-only Cursor IDE session provider for the agent session monitor that displays active Cursor IDE composer chats without modifying `state.vscdb` or enabling stop actions on the IDE.

## ADDED Requirements

### Requirement: Cursor IDE composer session discovery across platforms
The monitor SHALL discover Cursor IDE `state.vscdb` files across `globalStorage` and `workspaceStorage` using macOS, Linux, and Windows defaults or explicit path and environment overrides. It SHALL parse recently updated, non-archived composer sessions with duration, task title, latest activity, `provider: "cursor-ide"`, and `runtime: "ide"`.

#### Scenario: Recently updated composer sessions appear with accurate fields
- **GIVEN** `state.vscdb` holds recently updated composer sessions across global and workspace storage alongside an archived or stale composer
- **WHEN** the Cursor IDE provider lists sessions
- **THEN** each active or idle IDE session reports `provider: "cursor-ide"`, `runtime: "ide"`, elapsed duration, task title, and latest activity, while archived and stale composers are excluded

#### Scenario: Cross-platform storage paths and explicit overrides resolve cleanly
- **GIVEN** macOS, Linux, or Windows platform environment inputs, or explicit `CURSOR_IDE_USER_DIR` and `dbPaths` overrides
- **WHEN** the Cursor IDE provider resolves candidate `state.vscdb` files
- **THEN** it resolves the expected `globalStorage` and `workspaceStorage` paths for that platform or override and skips symlinks

### Requirement: Honest read-only capabilities and unavailable token reporting
Every Cursor IDE session SHALL report `tokens: { available: false, reason }` with a plain explanation instead of zero, `hasTokens: false`, `canKill: false`, and `killReason: "Cursor IDE sessions are read-only"`. The monitor SHALL accept `runtime: "ide"` in snapshots and API runtime filtering.

#### Scenario: Cursor IDE sessions report unavailable tokens and non-killable capabilities
- **GIVEN** `state.vscdb` holds an active Cursor IDE composer session
- **WHEN** the monitor aggregates a snapshot and serves `GET /api/sessions?runtime=ide`
- **THEN** the session reports `tokens.available: false` with a non-empty reason, `capabilities.hasTokens: false`, `capabilities.canKill: false`, and `capabilities.killReason: "Cursor IDE sessions are read-only"`

### Requirement: Safe stop boundary with Kill and Kill All controls
The Cursor IDE provider SHALL omit `stopSession`, and any refusal helper SHALL return `{ ok: false, message: "Cursor IDE sessions are read-only and cannot be stopped" }`. At the `LOCAL-2` stop boundary, per-agent `Kill` MUST stay disabled and `Kill All` MUST skip `canKill: false` Cursor IDE rows without touching the IDE process.

#### Scenario: Cursor IDE sessions stay non-killable at the LOCAL-2 Kill and Kill All boundary
- **GIVEN** a Cursor IDE session appears in a monitor snapshot alongside killable sessions
- **WHEN** an operator or `LOCAL-2` stop flow inspects capabilities and selects `Kill All` targets
- **THEN** the Cursor IDE provider omits `stopSession`, per-agent `Kill` stays disabled because `canKill` is `false`, `Kill All` skips the Cursor IDE row without touching the IDE process, and the refusal helper returns `{ ok: false, message: "Cursor IDE sessions are read-only and cannot be stopped" }`

### Requirement: Bounded zero-write read-only SQLite access and clean degradation
The Cursor IDE provider SHALL read `state.vscdb` with strict read-only bounds and a short `PRAGMA busy_timeout`, copying WAL-mode or locked databases to an ephemeral temp snapshot so zero bytes or WAL/SHM files write to Cursor's directory. Missing files SHALL report `absent`; locked or corrupt databases SHALL report `degraded` or `failed` with a sanitized single-line warning.

#### Scenario: Missing state.vscdb reports absent cleanly
- **GIVEN** the resolved Cursor storage directory or `state.vscdb` files do not exist
- **WHEN** the Cursor IDE provider lists sessions
- **THEN** the provider returns `mode: "absent"` with an empty session list without throwing or creating files

#### Scenario: Locked or corrupt database degrades cleanly without writing to state.vscdb
- **GIVEN** one `state.vscdb` file is corrupt or locked while another is readable, or every discovered `state.vscdb` file is corrupt or locked
- **WHEN** the Cursor IDE provider lists sessions
- **THEN** partial failure returns `mode: "degraded"` with healthy sessions and a sanitized single-line warning, total failure returns `mode: "failed"` with a sanitized single-line warning, and zero bytes or `-wal` or `-shm` files write to Cursor's directory

#### Scenario: Active WAL-mode state.vscdb reads safely without creating sidecar files
- **GIVEN** a WAL-mode `state.vscdb` with recently updated composer rows sits in a Cursor storage directory
- **WHEN** the Cursor IDE provider lists sessions
- **THEN** the provider reads composer rows through a bounded ephemeral temp snapshot, removes the temp directory after reading, and leaves zero modifications or new `-wal` or `-shm` files next to `state.vscdb`

# Spec Delta

## Purpose

Provide pure-TypeScript OpenSpec archiving with zero external CLI dependency and deterministic read-only toolchain detection for generating `test-gate.ts` argv commands.

## ADDED Requirements

### Requirement: Built-in deterministic OpenSpec spec-delta folding and archiving
`factory/scripts/spec-archive.ts` SHALL fold `ADDED`, `MODIFIED`, and `REMOVED` requirement blocks from `openspec/changes/<changeName>/specs/<cap>/spec.md` into `openspec/specs/<cap>/spec.md` and move the change directory to `openspec/changes/archive/<YYYY-MM-DD>-<changeName>`, failing closed on missing or duplicate requirement headings, existing archive collisions, or symlinks.

#### Scenario: Archiving a valid change folds deltas and moves the folder cleanly
- **GIVEN** a repository with an existing `openspec/specs/sample/spec.md` and a completed change containing `ADDED`, `MODIFIED`, and `REMOVED` requirement blocks
- **WHEN** `spec-archive.ts archive <repoRoot> <changeName> --date 2026-12-16` runs
- **THEN** `openspec/specs/sample/spec.md` reflects the exact folded requirements and the change directory is moved to `openspec/changes/archive/2026-12-16-<changeName>`

#### Scenario: Missing MODIFIED target heading fails closed without partial writes
- **GIVEN** a change whose `MODIFIED Requirements` names a requirement heading that does not exist in `openspec/specs/sample/spec.md`
- **WHEN** `spec-archive.ts archive` runs
- **THEN** it exits non-zero, names the missing heading, and leaves both `openspec/specs/` and `openspec/changes/<changeName>` untouched

### Requirement: Read-only repository toolchain detection and `GateCommand` synthesis
`factory/scripts/toolchain-profile.ts` SHALL inspect repository manifest files without executing repository code to detect test, lint, format, and typecheck commands (including nested package roots) and synthesize schema-valid `GateCommand` argv arrays for `test-gate.ts`.

#### Scenario: Multi-ecosystem manifest detection produces valid `GateCommand` argv arrays
- **GIVEN** fixture repositories for Bun (`package.json` + `bun.lock`), Python (`pyproject.toml` with pytest), Go (`go.mod`), and Java Maven (`pom.xml`)
- **WHEN** `toolchain-profile.ts detect` and `gate-command` run on each fixture with target test paths
- **THEN** each emits an argv array (never a shell string) that passes `GateCommand.parse` in `factory/scripts/test-gate.ts` with accurate `cwd` and targeted test flags

#### Scenario: Unknown repository layout fails closed cleanly
- **GIVEN** a repository with no recognized build or test manifest files
- **WHEN** `toolchain-profile.ts detect` runs
- **THEN** it returns `detected: false` without inventing a command or executing anything in the repository

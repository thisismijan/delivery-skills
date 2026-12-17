# Proposal: Built-in OpenSpec archive folding and deterministic repo toolchain auto-detection

## Why

Two subtle pieces of friction still interrupt otherwise seamless runs:
1. Archiving a completed change (`/openspec-archive`) requires installing a separate external `openspec` CLI binary even though folding `ADDED`/`MODIFIED`/`REMOVED` spec deltas into `openspec/specs/` and moving the change folder to `openspec/changes/archive/<YYYY-MM-DD>-<name>` is deterministic file work.
2. During `/execute`, the LLM currently authors `<reviewDir>/red-command.json` and `green-command.json` argv arrays from scratch on every ticket, occasionally getting framework flags wrong (e.g., pytest vs. vitest vs. bun test vs. Maven `-Dtest=` targeted runs) and wasting repair attempts.

Bundling pure-TypeScript spec archiving and a deterministic `.delivery/toolchain.json` profile makes the full lifecycle zero-external-CLI and gives `/execute` reliable, repo-verified test/lint/typecheck commands on every ticket.

## What Changes

- Add `factory/scripts/spec-archive.ts`: pure-TypeScript spec-delta folder and archive mover that validates `proposal.md`/`design.md`/`tasks.md`/`specs/`, folds `ADDED`/`MODIFIED`/`REMOVED` requirement blocks into `openspec/specs/<cap>/spec.md` (failing closed on ambiguous headings or missing targets), and moves the change directory to `openspec/changes/archive/<YYYY-MM-DD>-<changeName>`. Update `skills/openspec-archive/SKILL.md` to use `spec-archive.ts` natively without requiring an external `openspec` binary (while staying compatible with existing `openspec/` layouts).
- Add `factory/scripts/toolchain-profile.ts`: detects repository test, lint, format, and typecheck commands from standard manifests (`package.json`, `bun.lock`, `pyproject.toml`, `pytest.ini`, `go.mod`, `Cargo.toml`, `pom.xml`, `build.gradle`, `*.csproj`) and produces deterministic `red-command.json` / `green-command.json` argv arrays for targeted test paths (using argv arrays only, never shell strings).
- Wire optional toolchain detection into `delivery-init.ts` (persisting `.delivery/toolchain.json` after operator confirmation or `--quick` detection) and into `/execute` Steps 5 and 8 as the primary argv builder.

## Capabilities

### New Capabilities

- `repo-toolchain-profile`: Deterministic detection and targeted argv generation for repository test, lint, format, and typecheck commands stored in `.delivery/toolchain.json`.
- `builtin-spec-archive`: Pure-TypeScript OpenSpec change archiving and spec-delta folding with zero external CLI dependency.

### Modified Capabilities

- `test-gate`: Consume `.delivery/toolchain.json` to synthesize deterministic `GateCommand` argv arrays for red and green gates.

## Impact

- Adds `factory/scripts/spec-archive.ts` and `factory/scripts/toolchain-profile.ts` + colocated tests; updates `skills/openspec-archive/SKILL.md`, `skills/execute/SKILL.md`, `factory/scripts/delivery-init.ts`, and `providers/openspec/README.md`.
- Eliminates the external `openspec` CLI prerequisite for full lifecycle completion.
- Reduces red-gate/green-gate invocation errors across Polyglot repos (TypeScript/Bun/Vitest/Jest, Python/Pytest, Go, Rust, Java/Maven/Gradle, C#/.NET).

## Out of Scope

- Replacing the `openspec/` markdown format itself (100% compatible with existing specs and archives).
- Executing arbitrary unverified shell scripts found in untrusted `package.json` lifecycle hooks during detection (detection is strictly read-only file inspection).

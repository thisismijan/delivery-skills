# Design: Built-in OpenSpec archive folding and deterministic repo toolchain auto-detection

## Architecture

1. **Built-in spec archiver (`factory/scripts/spec-archive.ts`, new):**
   - CLI: `bun "$FACTORY_ROOT/scripts/spec-archive.ts" archive <repoRoot> <changeName> [--dry-run] [--date YYYY-MM-DD]`.
   - Validates the change with `verifyChangeArtifacts` (`verify-change.ts`) and verifies all tasks are checked (or refuses unless `--allow-unchecked` is explicitly passed for documentation-only archives).
   - Parses each `specs/<cap>/spec.md` under `openspec/changes/<changeName>/`:
     - Extracts `## ADDED Requirements`, `## MODIFIED Requirements`, and `## REMOVED Requirements` sections by `### Requirement: <name>` headings.
     - Merges into `openspec/specs/<cap>/spec.md` (creating the file if new): `ADDED` appends new requirements (failing closed if the exact heading already exists), `MODIFIED` replaces the exact matching requirement block (failing closed if missing or duplicated), and `REMOVED` deletes the exact matching requirement block (failing closed if missing).
   - Atomically moves `openspec/changes/<changeName>` to `openspec/changes/archive/<date>-<changeName>` (refusing to overwrite an existing archive folder or traverse symlinks).
   - `--dry-run` prints the planned diff summary and target archive path without writing anything.
2. **Deterministic toolchain profile (`factory/scripts/toolchain-profile.ts`, new):**
   - CLI:
     - `toolchain-profile.ts detect <repoRoot>` -> strictly read-only manifest inspection (never executes repo code); emits a Zod-validated `ToolchainProfile` JSON containing detected ecosystems (`bun`, `vitest`, `jest`, `pytest`, `go`, `cargo`, `maven`, `gradle`, `dotnet`), `testAllArgv`, `testFileArgvTemplate` (with exact `{path}` or `{jvmClass}` placeholder), `lintArgv`, `formatArgv`, and `typecheckArgv`.
     - `toolchain-profile.ts gate-command <profile.json> <red|green> --paths <p1> [p2...]` -> emits a valid `GateCommand` JSON (`factory/scripts/test-gate.ts`) ready for `test-gate.ts`.
   - Fails closed if no known runner is detected (reporting `detected: false` so `/execute` falls back to explicit argv authoring instead of guessing).
   - Monorepo support: detects sub-package roots (such as `factory/package.json` in this repo!) and records `cwd` per detected package.

## Dependencies & Ordering

- Builds cleanly after `ROAD-2` (`delivery-init.ts --quick`); independent of `ROAD-5`..`ROAD-7`.
- `ROAD-6` (`/delivery quick`) and `ROAD-11` (`delivery-mcp`) immediately benefit from deterministic `GateCommand` generation.

## Test Seams

1. **Spec archive seam (`archiveChange` in `factory/scripts/spec-archive.ts`) on temporary repo fixtures:**
   - *Catches:* Folding `ADDED`, `MODIFIED`, and `REMOVED` requirements into new and existing `openspec/specs/<cap>/spec.md`, fail-closed errors on missing/duplicate target headings, `--dry-run` zero writes, symlink refusal, and archive destination collision refusal.
   - *Misses:* Remote git branch/PR creation after archive (already owned by `forge-provider.ts`).
2. **Toolchain detection & GateCommand seam (`detectToolchain` and `buildGateCommand` in `factory/scripts/toolchain-profile.ts`):**
   - *Catches:* Read-only detection for Bun, Vitest, Jest, Pytest, Go, Cargo, Maven, Gradle, .NET, nested package `cwd` resolution, strict argv array output (never shell strings), and valid parsing by `GateCommand` from `test-gate.ts`.

## Rejected Alternatives

- **Running `npm test` / probing binaries during `detect`:** Rejected because running repository code during `init` violates read-only discovery safety and can trigger untrusted scripts.
- **Fuzzy-matching `MODIFIED` requirement headings during spec archiving:** Rejected because fuzzy matching silently corrupts specs; exact heading match with fail-closed errors is far safer.

## ADDED Requirements

### Requirement: Forge provider CLI defaults repository root and runtime manifest when omitted

`factory/scripts/forge-provider.ts` SHALL accept both the short CLI form (`<operation> <input.json>` and `plan <operation> <input.json>`) and the explicit positional CLI form (`<operation> <repository-root> <runtime-manifest> <input.json>` and `plan <operation> <repository-root> <runtime-manifest> <input.json>`). When `<repository-root>` and `<runtime-manifest>` are omitted, the CLI SHALL resolve `<repository-root>` from the current git repository via `safeGit(cwd, ["rev-parse", "--show-toplevel"])` and SHALL resolve `<runtime-manifest>` from `<FACTORY_ROOT>/runtime-manifest.json`, falling back to `<DELIVERY_FACTORY_ROOT>/runtime-manifest.json` only when `FACTORY_ROOT` is unset or blank, and to `<script-root>/runtime-manifest.json` only when both environment variables are unset or blank. It SHALL fail closed outside a git repository, when the resolved manifest is missing or invalid, or when an ambiguous partial argument count is passed.

#### Scenario: Short forge command resolves repository root and manifest automatically

- **GIVEN** a caller is inside a target git repository (at its root or a subdirectory) with `FACTORY_ROOT` pointing at a directory containing a valid `runtime-manifest.json`
- **WHEN** `forge-provider.ts <operation> <input.json>` or `forge-provider.ts plan <operation> <input.json>` runs
- **THEN** it resolves both paths automatically and returns the same validated JSON result as the explicit four-argument or five-argument call

#### Scenario: Explicit positional arguments remain backwards-compatible

- **GIVEN** a caller supplies `<repository-root>` and `<runtime-manifest>` explicitly on `forge-provider.ts`
- **WHEN** `forge-provider.ts <operation> <repository-root> <runtime-manifest> <input.json>` or `forge-provider.ts plan <operation> <repository-root> <runtime-manifest> <input.json>` runs (even outside a git repository or with `FACTORY_ROOT` unset)
- **THEN** it uses the explicit paths unchanged and preserves all existing provider behavior

#### Scenario: Missing git repository, missing manifest, or partial argument count fails closed

- **WHEN** a caller invokes `forge-provider.ts` in short form outside a git repository, with `FACTORY_ROOT` pointing at a directory lacking `runtime-manifest.json`, or with an ambiguous partial argument count such as `<operation> <repository-root> <input.json>`
- **THEN** the command exits non-zero without invoking any adapter (exit 2 on invalid argument count, exit 1 on missing git repository or manifest)

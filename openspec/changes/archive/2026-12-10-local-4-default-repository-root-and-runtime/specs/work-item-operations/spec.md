## ADDED Requirements

### Requirement: Work-item provider CLI defaults repository root and runtime manifest when omitted

`factory/scripts/work-item-provider.ts` SHALL accept both the short CLI form (`<operation> [input.json]` and `plan <operation> [input.json]`) and the explicit positional CLI form (`<operation> <repository-root> <runtime-manifest> [input.json]` and `plan <operation> <repository-root> <runtime-manifest> [input.json]`). For `list`, `input.json` SHALL remain optional in both forms (0 or 1 trailing argument for short form; 2 or 3 trailing arguments for explicit form). For all other operations (`read`, `create`, `link`, `note`, `statuses`, `transition`), direct calls SHALL require `input.json` (1 trailing argument for short form; 3 trailing arguments for explicit form). When `<repository-root>` and `<runtime-manifest>` are omitted, the CLI SHALL resolve `<repository-root>` from the current git repository and `<runtime-manifest>` from `FACTORY_ROOT`, then `DELIVERY_FACTORY_ROOT`, then the script root, failing closed outside a git repository, when the resolved manifest is missing or invalid, or on invalid argument counts.

#### Scenario: Short work-item command resolves repository root and manifest automatically

- **GIVEN** a caller is inside a target git repository with a confirmed `local-files` provider and `FACTORY_ROOT` pointing at a valid `runtime-manifest.json`
- **WHEN** `work-item-provider.ts list`, `work-item-provider.ts read <input.json>`, or `work-item-provider.ts plan read <input.json>` runs
- **THEN** it resolves both paths automatically and returns the same validated JSON result as the explicit positional call

#### Scenario: Explicit positional arguments remain backwards-compatible

- **GIVEN** a caller supplies `<repository-root>` and `<runtime-manifest>` explicitly on `work-item-provider.ts`
- **WHEN** `work-item-provider.ts list <repository-root> <runtime-manifest>` or `work-item-provider.ts <operation> <repository-root> <runtime-manifest> <input.json>` runs
- **THEN** it uses the explicit paths unchanged and preserves all existing work-item provider behavior

#### Scenario: Missing git repository, missing manifest, or partial argument count fails closed

- **WHEN** a caller invokes `work-item-provider.ts` in short form outside a git repository, with `FACTORY_ROOT` pointing at a missing manifest, or with a partial two-argument direct call such as `read <repository-root> <input.json>`
- **THEN** the command exits non-zero without mutating work items or invoking an adapter (exit 2 on invalid argument count, exit 1 on missing git repository or manifest)

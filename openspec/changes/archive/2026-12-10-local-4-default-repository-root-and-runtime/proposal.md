# Proposal

## Why

Every `forge-provider.ts` and `work-item-provider.ts` command in the stage skills and delivery workflows repeats `<repoRoot>` and `"${FACTORY_ROOT}/runtime-manifest.json"` as positional arguments. Several skills and workflows also repeat inline JSON payload schemas that `forge-provider.ts --help` and `work-item-provider.ts --help` already print from the authoritative Zod schemas. Those repeats inflate every stage skill load, add no behavioral rule, and risk drifting from the validated schemas.

## What Changes

- Add shared default-resolution helpers: `resolveGitRepositoryRoot` in `factory/scripts/safe-git.ts` (running `git rev-parse --show-toplevel` via `safeGit`) and `defaultRuntimeManifestPath` in `factory/scripts/runtime-manifest.ts` (resolving `FACTORY_ROOT`, then `DELIVERY_FACTORY_ROOT`, then the script root `join(scriptDir, "..")`, to `<root>/runtime-manifest.json`).
- Update `factory/scripts/forge-provider.ts` and `factory/scripts/work-item-provider.ts` CLIs (including `plan`) to accept the short form omitting `<repository-root>` and `<runtime-manifest>` while preserving 100% backwards-compatible explicit positional arguments, rejecting ambiguous partial argument counts, failing closed outside a git repository or when the resolved manifest is missing, and documenting both forms in `--help`.
- Update stage skills and delivery workflows (`skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/execute/reference/re-entry.md`, `skills/address-comments/SKILL.md`, `skills/code-review-max/SKILL.md`, `skills/mr-review/SKILL.md`, `skills/delivery/SKILL.md`, and `skills/delivery/workflows/{auto,epic-to-backlog,mr-review-to-ready,pipeline-monitoring,post-merge-verify,release-readiness,walkthrough}.md`) to use the short provider command form and point to `--help` instead of repeating inline JSON payload schemas, while preserving every behavioral rule.
- Update `factory/RUNTIME.md`, `factory/WORK-ITEMS.md`, `docs/reference.md`, provider CLI tests (`factory/scripts/forge-provider.test.ts`, `factory/scripts/work-item-provider.test.ts`, `factory/scripts/cli-help.test.ts`), workflow contract tests (`factory/scripts/workflow-contracts.test.ts`), and lower affected byte ceilings in `factory/skill-size-ceilings.json`.

## Capabilities

### New Capabilities

### Modified Capabilities

- `forge-operations`: allow `forge-provider.ts` direct operations and `plan` to default `<repository-root>` and `<runtime-manifest>` when omitted, while preserving explicit positional arguments.
- `work-item-operations`: allow `work-item-provider.ts` direct operations and `plan` to default `<repository-root>` and `<runtime-manifest>` when omitted, while preserving explicit positional arguments.
- `portable-runtime-contract`: document the short provider invocation form and `--help` payload discovery across stage skills, workflows, runtime notes, and operator reference docs, and lock lowered skill ceilings.

## Impact

- Modified scripts: `factory/scripts/safe-git.ts`, `factory/scripts/runtime-manifest.ts`, `factory/scripts/forge-provider.ts`, `factory/scripts/work-item-provider.ts`.
- Modified tests: `factory/scripts/forge-provider.test.ts`, `factory/scripts/work-item-provider.test.ts`, `factory/scripts/cli-help.test.ts`, `factory/scripts/workflow-contracts.test.ts`.
- Modified skills, workflows, docs, and ceilings: `skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/execute/reference/re-entry.md`, `skills/address-comments/SKILL.md`, `skills/code-review-max/SKILL.md`, `skills/mr-review/SKILL.md`, `skills/delivery/SKILL.md`, `skills/delivery/workflows/auto.md`, `skills/delivery/workflows/epic-to-backlog.md`, `skills/delivery/workflows/mr-review-to-ready.md`, `skills/delivery/workflows/pipeline-monitoring.md`, `skills/delivery/workflows/post-merge-verify.md`, `skills/delivery/workflows/release-readiness.md`, `skills/delivery/workflows/walkthrough.md`, `factory/RUNTIME.md`, `factory/WORK-ITEMS.md`, `docs/reference.md`, `factory/skill-size-ceilings.json`.
- Out of scope: new forge or tracker operations, changes to provider network adapters, or changes to accepted payload fields.

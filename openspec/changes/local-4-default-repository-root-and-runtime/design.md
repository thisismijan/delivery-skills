# Design

## Context

See `proposal.md`. Both `factory/scripts/forge-provider.ts` and `factory/scripts/work-item-provider.ts` currently require callers to pass `<repository-root>` and `<runtime-manifest>` on every CLI invocation (for both direct operations and `plan`). Stage skills and delivery workflows repeat those two positional arguments on every call and inline JSON payload objects whose exact shapes `--help` already prints from the Zod schemas via `factory/scripts/cli-help.ts`.

Existing modules already define the safe primitives needed:
- `factory/scripts/safe-git.ts` runs git with `-c core.fsmonitor=false -c core.hooksPath=/dev/null`.
- `factory/scripts/runtime-manifest.ts` owns manifest loading (`loadRuntimeManifest`) and schema validation.
- `factory/scripts/cli-help.ts` prints compact `--help` output directly from each operation's Zod schema.
- `factory/scripts/skill-size.ts` tracks byte ceilings for `skills/*/SKILL.md` files only (`factory/skill-size-ceilings.json`), and `bun scripts/skill-size.ts raise <skill-path>` records a skill's current byte size as its new ceiling.

## Goals / Non-Goals

**Goals:**
- Default `<repository-root>` from the current git repository and `<runtime-manifest>` from `FACTORY_ROOT` (falling back to `DELIVERY_FACTORY_ROOT`, then the script parent directory) when omitted on `forge-provider.ts` and `work-item-provider.ts` direct operations and `plan`.
- Keep explicit positional `<repository-root> <runtime-manifest>` calls 100% backwards-compatible without invoking git or reading `FACTORY_ROOT`.
- Fail closed on ambiguous partial argument counts (exit `2`), outside a git repository (exit `1`), or when the resolved manifest file does not exist or fails validation (exit `1`).
- Update stage skills, delivery workflows, runtime docs, reference docs, and contract tests to use the short provider command form and `--help` pointers instead of repeated inline JSON schemas, and lower affected `SKILL.md` ceilings in `factory/skill-size-ceilings.json` to their exact post-edit byte sizes.

**Non-Goals:**
- Adding new forge or work-item operations, flags (`--repo` / `--manifest`), or modifying network adapters.
- Changing any Zod input or output payload schema fields.
- Changing `normalize` CLI arguments (which do not accept `<repository-root>` or `<runtime-manifest>`).
- Changing arguments or defaults for non-provider scripts (`stage-preflight.ts`, `board-status.ts`, `stage-gating.ts`, `comprehension-memo.ts`); those invocations keep their existing arguments unchanged.
- Modifying `skills/groom/SKILL.md` (which forbids forge and work-item provider calls) or adding size ceilings for workflow/reference Markdown files (handled separately by `LOCAL-8`).

## Decisions

- **Default path resolution helpers:**
  - `resolveGitRepositoryRoot(cwd = process.cwd()): string` in `factory/scripts/safe-git.ts`:
    - Runs `safeGit(cwd, ["rev-parse", "--show-toplevel"])`.
    - Returns `run.stdout.trim()` when `run.code === 0` and stdout is non-empty.
    - Otherwise throws an Error explaining that the caller must run inside a git repository or pass `<repository-root>` explicitly.
  - `defaultRuntimeManifestPath(env: Record<string, string | undefined> = process.env, scriptDir = import.meta.dir): string` in `factory/scripts/runtime-manifest.ts`:
    - Checks `env.FACTORY_ROOT?.trim()`, then `env.DELIVERY_FACTORY_ROOT?.trim()`, then `join(scriptDir, "..")`.
    - Returns `join(root, "runtime-manifest.json")`.
    - Fail-closed precedence: if `FACTORY_ROOT` is set and non-empty, it does NOT silently fall back to `DELIVERY_FACTORY_ROOT` or `scriptDir` when that manifest is missing; `loadRuntimeManifest` fails closed on the missing file. Likewise, if `FACTORY_ROOT` is unset/empty and `DELIVERY_FACTORY_ROOT` is set, it uses `DELIVERY_FACTORY_ROOT` without falling back to `scriptDir`.
    - In an installed pack (`_factory/scripts/`), `join(scriptDir, "..", "runtime-manifest.json")` points to `_factory/runtime-manifest.json` created by `install.sh`; in a source checkout (`factory/` only commits `default-runtime-manifest.json`), unit tests exercise the script-root fallback by passing a temporary `scriptDir` argument to `defaultRuntimeManifestPath({}, tempScriptsDir)` without mutating the checkout.
  - **Working directory and linked worktrees:** `resolveGitRepositoryRoot()` uses `process.cwd()`, which returns the active repository or linked worktree root when stage commands run inside the target repository or worktree. Callers whose `cwd` differs from the target repository (for example, an isolated worktree reading shared work-item state stored in the parent repository) pass the explicit `<repository-root> <runtime-manifest>` positional arguments instead of the short form.

- **Unambiguous positional CLI parsing and exit codes in `factory/scripts/forge-provider.ts`:**
  - Export `ForgeCliCommand` (union of `{ kind: "help"; operation?: string }`, `{ kind: "usage"; message: string }`, `{ kind: "plan"; operation: string; repositoryRoot?: string; manifestPath?: string; inputPath: string }`, `{ kind: "normalize"; operation: string; provider: string; rawPath: string; inputPath?: string }`, `{ kind: "run"; operation: string; repositoryRoot?: string; manifestPath?: string; inputPath: string }`) and `parseForgeCliArgs(argv: readonly string[]): ForgeCliCommand`.
  - Returning `{ kind: "usage"; message: string }` for ALL malformed CLI invocations (`plan`, `normalize`, and direct operations) lets `import.meta.main` print `command.message` to stderr and exit `2` consistently, while runtime errors (missing git repository, missing/invalid manifest, schema validation failure, adapter error, human-owned operation) are caught and exit `1`.
  - Help: `isHelpRequest(argv)` returns `{ kind: "help", operation: argv[1] }`.
  - `plan`:
    - `plan <operation> <input.json>` (2 non-empty args after `plan`): defaults `repositoryRoot` and `manifestPath`.
    - `plan <operation> <repository-root> <runtime-manifest> <input.json>` (4 non-empty args after `plan`): explicit.
    - Any other argument count or empty argument returns `{ kind: "usage", message: "usage: forge-provider.ts plan <operation> [<repository-root> <runtime-manifest>] <input.json>" }`.
  - `normalize`: unchanged (`normalize <operation> <provider> <raw.json> [input.json]`, 3 or 4 non-empty args after `normalize`; invalid returns `{ kind: "usage", ... }`).
  - Direct operation:
    - `<operation> <input.json>` (1 non-empty arg after `<operation>`): defaults `repositoryRoot` and `manifestPath`.
    - `<operation> <repository-root> <runtime-manifest> <input.json>` (3 non-empty args after `<operation>`): explicit.
    - Any other argument count (including partial 2-arg form `<operation> <arg1> <arg2>`) or empty argument returns `{ kind: "usage", message: "usage: forge-provider.ts <...> [<repository-root> <runtime-manifest>] <input.json>" }`.
  - When `repositoryRoot` is undefined, CLI resolves `resolveGitRepositoryRoot()`. When `manifestPath` is undefined, CLI resolves `defaultRuntimeManifestPath()`.
  - `forgeProviderHelp` updates usage lines to `[<repository-root> <runtime-manifest>]` and adds a note explaining default resolution.

- **Unambiguous positional CLI parsing and exit codes in `factory/scripts/work-item-provider.ts`:**
  - Export `WorkItemCliCommand` (union of `{ kind: "help"; operation?: string }`, `{ kind: "usage"; message: string }`, `{ kind: "plan"; operation: WorkItemOperation; repositoryRoot?: string; manifestPath?: string; inputPath?: string }`, `{ kind: "normalize"; operation: WorkItemOperation; provider: string; rawPath: string; inputPath?: string }`, `{ kind: "run"; operation: WorkItemOperation; repositoryRoot?: string; manifestPath?: string; inputPath?: string }`) and `parseWorkItemCliArgs(argv: readonly string[]): WorkItemCliCommand`.
  - All `{ kind: "usage" }` results print `command.message` to stderr and exit `2`; all runtime/validation/provider errors exit `1`.
  - Help: `isHelpRequest(argv)` returns `{ kind: "help", operation: argv[1] }`.
  - Direct operation (`operation` must be in `WORK_ITEM_OPERATIONS`, no empty args):
    - For `list` (where `input.json` is optional):
      - `list` (0 args): defaults `repositoryRoot` and `manifestPath`, `input = {}`.
      - `list <input.json>` (1 arg): defaults `repositoryRoot` and `manifestPath`, reads `input.json`.
      - `list <repository-root> <runtime-manifest>` (2 args): explicit, `input = {}`.
      - `list <repository-root> <runtime-manifest> <input.json>` (3 args): explicit, reads `input.json`.
    - For `read`, `create`, `link`, `note`, `statuses`, `transition` (`input.json` required):
      - `<operation> <input.json>` (1 arg): defaults `repositoryRoot` and `manifestPath`, reads `input.json`.
      - `<operation> <repository-root> <runtime-manifest> <input.json>` (3 args): explicit, reads `input.json`.
    - Any other argument count (including partial 2-arg form for non-list operations) or unknown operation returns `{ kind: "usage", message: "usage: work-item-provider.ts <list|read|create|link|note|statuses|transition> [<repository-root> <runtime-manifest>] [input.json]" }`.
  - `plan` (`plannedOp` must be in `WORK_ITEM_OPERATIONS`, no empty args):
    - For `list`: same 0, 1, 2, 3 arg forms as direct `list`.
    - For non-list operations:
      - `plan <operation> <input.json>` (1 arg): defaults `repositoryRoot` and `manifestPath`, reads `input.json`.
      - `plan <operation> <repository-root> <runtime-manifest>` (2 args): explicit, `input = {}` (preserves backwards compatibility with earlier `plan` calls where `input.json` was optional and validated by Zod).
      - `plan <operation> <repository-root> <runtime-manifest> <input.json>` (3 args): explicit, reads `input.json`.
    - Any other argument count or unknown operation returns `{ kind: "usage", message: "usage: work-item-provider.ts plan <operation> [<repository-root> <runtime-manifest>] [input.json]" }`.
  - `normalize`: unchanged (`normalize <operation> <provider> <raw.json> [input.json]`; invalid returns `{ kind: "usage", ... }`).
  - `workItemProviderHelp` updates usage lines to `[<repository-root> <runtime-manifest>]` and adds a note explaining default resolution.

- **Stage skill, workflow, doc, contract-test, and ceiling updates:**
  - Replace explicit `"<repoRoot>" "${FACTORY_ROOT}/runtime-manifest.json"` positional arguments on `forge-provider.ts` and `work-item-provider.ts` calls with the short form across:
    - `skills/draft/SKILL.md`
    - `skills/execute/SKILL.md` and `skills/execute/reference/re-entry.md`
    - `skills/address-comments/SKILL.md`
    - `skills/code-review-max/SKILL.md`
    - `skills/mr-review/SKILL.md`
    - `skills/delivery/SKILL.md` and `skills/delivery/workflows/{auto,epic-to-backlog,mr-review-to-ready,pipeline-monitoring,post-merge-verify,release-readiness,walkthrough}.md`
  - **Criterion for dropping inline JSON payload schemas vs keeping behavioral rules:**
    - Drop every inline JSON object literal (`{ "ref": ... }`, `{ "sourceBranch": ... }`, `{ "approved": true, "draft": true, ... }`, `{ "approved": true, "ref": ..., "discussionId": ..., "bodyPath": ... }`, `{ "ref": ..., "headRevision": ... }`, `{ "revision": ... }`, `{ref, auditId, body}`, `{ "ref": ..., "headRevision": ..., "ticketKey": ..., "runContractPath": ..., "approved": true }`) on provider inputs and replace with a pointer to `forge-provider.ts --help [op]` or `work-item-provider.ts --help [op]`.
    - Keep every behavioral requirement that `--help` alone does not dictate: binding evidence calls to the full `headRevision` from `read` (`code-review-max`, `mr-review`, `address-comments`, `release-readiness`); setting `"dryRun": true` and never `"approved": true` on dry runs and setting `"approved": true` on live publish with `summary.md` first (`mr-review`); marking draft (`draft: true`) before edits (`address-comments`); draft-only squash creation (`execute`); and gating semantics for `land` (`auto.md`) and `retry` (`pipeline-monitoring.md`).
  - Update `factory/RUNTIME.md`, `factory/WORK-ITEMS.md`, and `docs/reference.md` to document the short form alongside optional explicit `[<repoRoot> "$FACTORY_ROOT/runtime-manifest.json"]` and the default resolution order.
  - Update `factory/scripts/workflow-contracts.test.ts` to assert:
    - Stage skills and workflows invoke `forge-provider.ts` and `work-item-provider.ts` in the short form without repeating `"<repoRoot>" "${FACTORY_ROOT}/runtime-manifest.json"` on provider calls or repeating inline JSON payload objects.
    - `factory/RUNTIME.md`, `factory/WORK-ITEMS.md`, and `docs/reference.md` document optional `[<repoRoot> "$FACTORY_ROOT/runtime-manifest.json"]` and default resolution.
    - `pipeline-monitoring.md` invokes `forge-provider.ts retry <retry-input.json>` and points to `--help retry` while keeping the `RetryForgePipelineInput` schema check and retry gate rules intact.
  - Lower ceilings for all six modified `SKILL.md` files (`skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/address-comments/SKILL.md`, `skills/code-review-max/SKILL.md`, `skills/mr-review/SKILL.md`, and `skills/delivery/SKILL.md`) in `factory/skill-size-ceilings.json` to their exact post-edit byte sizes via `bun scripts/skill-size.ts raise <skill-path>` (each strictly below its pre-change ceiling). Non-`SKILL.md` files (`re-entry.md`, `skills/delivery/workflows/*.md`) are verified by `workflow-contracts.test.ts`.

## Test Seams

Standing authorization from `continuous-delivery: yes` in the frozen run contract covers this seam selection.

1. **CLI and parser seam for `factory/scripts/forge-provider.ts` (`factory/scripts/forge-provider.test.ts`):**
   - Exercises both `parseForgeCliArgs` directly and the Bun subprocess CLI (`bun factory/scripts/forge-provider.ts ...`) inside a temporary git repository (from root and subdirectory) with `FACTORY_ROOT`, `DELIVERY_FACTORY_ROOT`, and fallback script-root manifests, plus outside a git repository and with explicit positional args and partial/invalid arg counts (verifying exit `2` on invalid args across direct, `plan`, and `normalize`, and exit `1` on missing git repo or missing manifest).
   - *Catches:* arity misparsing, default resolution precedence bugs, silent fallback when `FACTORY_ROOT` points to a missing manifest, regressions in explicit 4-arg and `plan` 5-arg invocations, and wrong exit codes.
   - *Misses:* live remote forge network behavior (covered by adapter tests).
2. **CLI and parser seam for `factory/scripts/work-item-provider.ts` (`factory/scripts/work-item-provider.test.ts`):**
   - Exercises `parseWorkItemCliArgs` and the Bun subprocess CLI for `list` (0/1/2/3 args), `read`/`create`/`note` (short and explicit forms), `plan`, `FACTORY_ROOT` / `DELIVERY_FACTORY_ROOT` / script-root precedence, non-git fail-closed behavior (exit `1`), and invalid arg counts (exit `2`).
   - *Catches:* `list` vs non-list arity collisions, parity drift between short and explicit outputs, and backwards-compatibility breaks.
   - *Misses:* live remote tracker network behavior (covered by tracker adapter tests).
3. **Help, pack contract, and skill-ceiling seam (`factory/scripts/cli-help.test.ts`, `factory/scripts/workflow-contracts.test.ts`, `factory/scripts/skill-size.test.ts`):**
   - Verifies `--help` documents optional `[<repository-root> <runtime-manifest>]` and default resolution, stage skills and workflows use the short provider command form without repeated inline JSON schemas, docs stay aligned, and `skill-size.ts check` passes with lowered ceilings matching post-edit `SKILL.md` byte sizes.
   - *Catches:* stale skill invocations, broken `delivery-specs.test.ts` or `workflow-contracts.test.ts` expectations, or unlowered skill ceilings.
   - *Misses:* runtime LLM compliance with `--help` instructions.

These three seams are the smallest complete proof because every changed behavior lives in the provider CLI entrypoints, `--help`, or pack markdown/contract tests already run by `bun run test` in `factory/`.

## Rejected alternatives

- **Add `--repo` and `--manifest` flags instead of omitting positional arguments:** Rejected because the acceptance criteria specifically require omitting repository root and manifest paths on the existing positional CLI while keeping explicit positional arguments backwards-compatible, and adding flags would introduce a third CLI shape to document and maintain.
- **Accept partial 3-arg form `<operation> <repoRoot> <input.json>`:** Rejected because omitting only one of the two optional arguments is ambiguous between `<repoRoot>` and `<runtime-manifest>`; requiring either both omitted (short form) or both explicit (long form) keeps argument parsing deterministic and fail-closed.
- **Fall back from a missing `FACTORY_ROOT/runtime-manifest.json` to `import.meta.dir/..`:** Rejected because silent fallback could read a different installation's runtime manifest when `FACTORY_ROOT` is misconfigured; failing closed matches the factory's capability-verification principle.

## Risks / Trade-offs

- [Overlap with parallel worker branches] -> `skills/delivery/workflows/auto.md`, `skills/delivery/SKILL.md`, `skills/*/SKILL.md`, and `factory/skill-size-ceilings.json` may also be touched by sibling slices (`LOCAL-1`, `LOCAL-7`); keeping edits tightly localized to provider calls and lowered ceilings minimizes merge friction.
- [Tests executed from a git subdirectory or symlinked temp directory] -> `git rev-parse --show-toplevel` returns the real repository root path, matching `safeGit` behavior used across the pack.

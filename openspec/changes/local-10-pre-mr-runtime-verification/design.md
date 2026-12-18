# Design: Pre-MR runtime app verification across init, execute, and ship

## Context

Today `/execute` proves unit tests, lint, typecheck, plan drift, risk zones, and bar-guard before handing the branch to holdout review. None of those checks verifies that a user-facing or contract-bearing application boots, executes a happy-path user flow, and handles an expected failure cleanly. Meanwhile, target repositories often already have a verify recipe in `.agents/skills/verify/SKILL.md`, a host-local verify skill, or `scripts/check.sh`.

## Goals

1. **Host-neutral canonical contract**: `.delivery/verify.md` documents Boot/Start, Happy-Path Check, Expected-Failure Check, and Cleanup without referencing any specific agent host, LLM vendor, forge, or tracker.
2. **Zero-coupling auto-discovery**: `runtime-verify.ts discover <repoRoot>` discovers existing recipes in strict priority order:
   1. `.delivery/verify.md` (`delivery-verify`, `hostNeutral: true`)
   2. `.agents/skills/verify/SKILL.md` (`agent-skill`, `hostNeutral: true`)
   3. `.cursor/skills/verify/SKILL.md` or `.claude/skills/verify/SKILL.md` (`host-skill`, `hostNeutral: false`)
   4. `scripts/verify.sh` or `scripts/check.sh` (`script`, `hostNeutral: true`)
   5. None found (`none`, `path: null`, `hostNeutral: false`)
3. **Fail-closed path & evidence handling**:
   - Reject path traversal, non-directory repo roots, symlinked directories/targets, and unsafe `changeName` tokens.
   - Refuse overwriting an existing `.delivery/verify.md` unless `--force` is explicitly set.
   - Validate `.review/<changeName>/runtime-verify.json` strictly via Zod: valid hex `head`, `recipePath`, booleans `happyPathPassed` and `failureCasePassed`, UTF-8 `output` `<= 8192` bytes (8 KiB), and consistent `status` (`"passed" | "failed" | "skipped" | "missing"`). A `"passed"` status requires both `happyPathPassed === true`, `failureCasePassed === true`, and a non-null `recipePath`.
   - Scrub sensitive env/tokens via `scrubCommandOutput` before bounding and persisting output.
   - Reject stale evidence when `--head` does not match `artifact.head`.
4. **Surface-scoped gating**:
   - Only require runtime verification when the change touches `User-facing` or `Contract` surfaces (derived from explicit `--surfaces` or from `proposal.md` / `design.md` outside `Out of Scope` / `Non-Goals` and negated phrases).
   - Doc-only or internal-only changes report `shouldRun: false` and never block execution.
5. **Skill-size and generic-boundary preservation**:
   - Keep `skills/execute/SKILL.md`, `skills/delivery/workflows/setup.md`, and `skills/delivery/workflows/release-readiness.md` within their existing ceilings in `factory/skill-size-ceilings.json` by placing detailed step-by-step execute instructions in `skills/execute/reference/runtime-verify.md`.
   - Keep all files under `skills/` free of host/vendor/forge/tracker product names (checked by `generic-boundary.test.ts`).

## Architecture

### `factory/scripts/runtime-verify.ts`

Exports both programmatic helpers and a CLI entrypoint:

- `discoverVerifyRecipe(repoRoot: string): Promise<VerifyDiscoveryResult>`
- `scaffoldVerifyContract(repoRoot: string, options?: ScaffoldOptions): Promise<ScaffoldResult>`
- `shouldRunRuntimeVerify(options: ShouldRunOptions): Promise<ShouldRunResult>`
- `boundVerifyOutput(raw: string, env?: Record<string, string | undefined>): { output: string; truncated: boolean }`
- `recordRuntimeVerify(repoRoot: string, changeName: string, input: RecordInput): Promise<RecordResult>`
- `checkRuntimeVerify(options: CheckOptions): Promise<RuntimeVerifyCheckResult>`
- `formatReadinessSnippet(input: ...): { section: "Verified" | "What the checks do not prove"; snippet: string }`
- `runRuntimeVerifyCli(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }>`

CLI subcommands:
- `discover <repoRoot>`
- `scaffold <repoRoot> [--app-kind <cli|web|api|service>] [--force]`
- `record <repoRoot> --change <name> --head <sha> --status <passed|failed|skipped> [--recipe <path>] [--happy-path <true|false>] [--failure-case <true|false>] [--output <text> | --output-file <path>] [--reason <text>] [--input <json>]`
- `check <repoRoot> --change <name> [--head <sha>] [--change-dir <dir>] [--surfaces <csv>] [--format <json|brief>] [--require-passed]`

### Workflow Integrations

1. **`/delivery init` (`factory/scripts/delivery-init.ts`, `skills/delivery/workflows/setup.md`)**:
   - Always runs `discoverVerifyRecipe(root)` read-only and prints the detected recipe or opt-in scaffold guidance in `formatInitHandoff`.
   - Supports explicit `--scaffold-verify [cli|web|api|service]` (and `--force-verify`) after work-item confirmation to scaffold `.delivery/verify.md` host-neutrally.
2. **`/execute` (`skills/execute/SKILL.md`, `skills/execute/reference/runtime-verify.md`)**:
   - Adds step 9a between step 9 (`bar-guard.ts`) and step 10 (Holdout review).
   - When `User-facing` or `Contract` surfaces are touched and a recipe exists, executes both happy path and expected failure case, cleans up, records `.review/<changeName>/runtime-verify.json`, and attaches it to `review-packet.ts --evidence`.
3. **`/delivery ship` (`skills/delivery/workflows/release-readiness.md`)**:
   - Runs `runtime-verify.ts check` at the pinned head during Step 7.
   - Cites verified runtime evidence under `### Verified` when passed at head, or includes the explicit gap line under `### What the checks do not prove` when missing, stale, skipped, or failed.

## Alternatives Considered

- **Auto-executing arbitrary shell scripts from `runtime-verify.ts`**: Rejected because `.delivery/verify.md` is a markdown contract whose steps may involve starting local servers, ephemeral ports, and cleanup; the executing agent follows the markdown recipe (or runnable script) and records structured, scrubbed, bounded output through `runtime-verify.ts record`.
- **Adding a new skill-size ceiling entry or raising ceilings**: Rejected to avoid touching `factory/skill-size-ceilings.json` and inflating cold-start token load; detailed execute guidance belongs in `skills/execute/reference/runtime-verify.md`.
- **Coupling init scaffolding to one host's skill directory**: Rejected because `.delivery/verify.md` works identically across every agent host while `discover` still honors existing host-local recipes read-only.

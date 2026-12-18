# Design: Add prompt-hygiene audit and model-upgrade ablation guidance

## Architecture

1. **Prompt-hygiene scanner and classifier (`factory/scripts/skill-quality.ts`):**
   - Export `SKILL_QUALITY_HYGIENE_INVOCATION = "scripts/skill-quality.ts hygiene [repo-root] [--files <path>...]"` alongside the unchanged `SKILL_QUALITY_CHECK_INVOCATION`.
   - Export `auditPromptHygiene(options)` and helper `classifyImperativeLine(line)` returning deterministic structured JSON:
     ```json
     {
       "ok": true,
       "scannedFiles": ["..."],
       "totalImperatives": 0,
       "counts": {
         "hookEnforced": 0,
         "deterministicallyEnforceable": 0,
         "judgement": 0
       },
       "findings": []
     }
     ```
   - **File discovery:** When `--files` is omitted, recursively walk `<repoRoot>/skills/` for `**/*.md` plus optional `<repoRoot>/CLAUDE.md` and `<repoRoot>/AGENTS.md` if present, sorted in ASCII lexicographical POSIX relative order. When `--files <path>...` is supplied, resolve each path relative to `repoRoot` (or keep absolute paths), fail closed (exit 1) if an explicitly requested file is missing, and scan only those deduplicated sorted files.
   - **Code-fence and inline-code handling:** Skip lines inside fenced code blocks (`` ``` `` or `~~~`) and strip inline code spans (`` `...` ``) before matching uppercase imperative tokens (`MUST NOT`, `MUST`, `NEVER`, `ALWAYS`, `IMPORTANT`, `CRITICAL`, `REQUIRED`) so enum literals and code examples do not trigger false positives.
   - **Three deterministic categories:**
     1. `hook-enforced`: Matches known deterministic guard rules implemented in `commit-guard.ts` (force-push, hard reset, AI attribution, human-owned merge/close/approve/resolve actions, ticket close/transitions, CLI aliases), `bar-guard.ts` (deleted/skipped tests, removed assertions, lowered thresholds, bar exemptions), `step-gate.ts` (stage preflight, `delivery step`, budget ceiling/pause), `verify-ticket.ts` (ticket shape, Given/When/Then, max 3 criteria, single user story), `brief-lint.ts` (pointer brief fields, no log bodies/fences in CONTEXT), `sdlc-constitution.ts` (frozen run contract, approved scope, fail-closed gate override, deviation superseding, safety floors), `ledger-store.ts` (ledger CAS/generation, append-only Stops/Approvals, durable resume), or `skill-quality.ts` (soft-verified steps, error-recovery table, skill size ceilings).
     2. `deterministically-enforceable`: Matches mechanically verifiable prose rules not already backed by a hook — formatting/linting, file size or path bounds, JSON/YAML/schema/section structure, exit codes/typecheck/build mechanics, git branch/commit naming, or forbidden strings/hardcoded secrets.
     3. `judgement`: Contextual, subjective, or workflow-design rules that legitimately belong in prose.
   - **Inline rationale check:** Detects causal conjunctions (`because`, `since`, `so that`, `in order to`, `otherwise`, `lest`, `, so ...`), explanatory verbs (`prevents`, `avoids`, `to prevent/avoid/ensure/...`), explicit markers (`reason:`, `rationale:`, `why:`), and explanatory parentheticals (at least 4 prose words, excluding `e.g.`, `i.e.`, `see`, `optional`, `step`/`stage` tags).
   - **Advisory findings (always `ok: true`, CLI exit `0`):**
     - `duplicate-without-rationale`: `hook-enforced` line with `hasRationale: false`.
     - `enforceable-in-code`: `deterministically-enforceable` line sitting in prose.
     - `judgement-missing-rationale`: `judgement` line with `hasRationale: false`.
   - **Backward compatibility:** `skill-quality.ts check` remains completely unchanged in behavior and exit codes (`0` pass, `1` workflow-quality failure, `2` usage error).

2. **Workflow guidance (`skills/delivery/workflows/retro.md`, `skills/delivery/workflows/improve.md`):**
   - In `retro.md` (`### 11b. Evaluate session models by stage`), instruct operators to check `.delivery/routing/model-inventory.json` for default model-tier upgrades, run `bun "${FACTORY_ROOT}/scripts/skill-quality.ts" hygiene <repoRoot>` read-only, and recommend evaluating prose reductions through `/delivery improve`'s ablation arm without weakening safety floors.
   - In `improve.md` (`### 3a. Paired benchmark`, beside the optional ablation arm), document using `skill-quality.ts hygiene` when `.delivery/routing/model-inventory.json` reflects a default model-tier upgrade so prose reductions are proven through the existing ablation arm while preserving every hard gate, recovery table, constitution check, and approval gate.
   - Tighten adjacent verbose phrasing in both workflows so both files stay strictly within their existing byte ceilings in `factory/skill-size-ceilings.json` and pass `generic-boundary.ts` (no host/vendor/forge tokens inside `skills/`).

## Test Seams

1. **Prompt-hygiene unit & CLI seam (`factory/scripts/skill-quality.test.ts`):**
   - *Catches:* All 3 category classifications (`hook-enforced`, `deterministically-enforceable`, `judgement`), all 3 finding kinds, inline rationale detection vs missing rationale, fenced code block ignoring (both ```` ``` ```` and `~~~`), inline code span ignoring, default discovery (`skills/**/*.md`, `CLAUDE.md`, `AGENTS.md`), explicit `--files` scanning, deterministic JSON output across repeated runs, and backward compatibility of `skill-quality.ts check`.
   - *Misses:* Semantic paraphrasing of guard rules written without imperative keywords or recognizable rule terminology (by design, the scanner is strictly deterministic and regex-based rather than LLM-judged).
2. **Workflow & size contract seam (`skills/delivery/checks/delivery-specs.test.ts`, `factory/scripts/skill-size.test.ts`, `factory/scripts/workflow-contracts.test.ts`, `factory/scripts/generic-boundary.test.ts`):**
   - *Catches:* Missing model-inventory upgrade / hygiene / ablation guidance in `improve.md` and `retro.md`, byte ceiling regressions, broken numbered step sequences, or accidental host-specific tokens inside `skills/`.

## Rejected Alternatives

- **Making prompt-hygiene findings fail `skill-quality.ts check`:** Rejected because prose hygiene is advisory and turning existing passing skills red would violate scope and block delivery runs on stylistic prose.
- **Using an LLM to classify imperative rules:** Rejected because the audit must be deterministic, fast, provider-agnostic, and produce reproducible JSON diffs in CI and local checks.
- **Auto-editing `CLAUDE.md` or `AGENTS.md`:** Rejected because target repository instruction files are human-owned and any prose reduction must be proven through the paired ablation arm before operator approval.

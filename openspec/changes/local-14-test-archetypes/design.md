# Design: Add differential and property-based test archetypes to draft and test-writer

## Architecture

1. **Deterministic test-archetype classifier (`factory/scripts/characterize.ts`):**
   - Pure function `classifyTestArchetypes({ text, paths }) -> ArchetypeClassification` returning `{ primary, archetypes, recommendations }`, where each recommendation carries `{ archetype, rationale, signals, checklist }`.
   - Strips `## Out of Scope`, `## Non-goals`, and `## Rejected Alternatives` markdown sections before text matching so explicitly excluded or rejected concepts never trigger false positives.
   - Evaluates three specialized archetypes in deterministic priority order:
     - `differential`: matched on plan text describing a migration, cutover, backfill, rewrite, legacy replacement, drop-in replacement, port, parity/equivalence check, or behavior-preserving refactor. Checklist requires capturing baseline outputs on representative real inputs before production edits and asserting exact equivalence after edits.
     - `property-based`: matched on plan text or planned/tracked paths touching parsers, lexers, tokenizers, serializers/deserializers, codecs, encoders/decoders, state machines/transitions, routers, schedulers, policy/guard/rule evaluators, normalizers, canonicalizers, sanitizers, or pattern matchers. Checklist requires naming explicit invariants and exercising varied/deterministically generated inputs using existing or built-in test utilities without auto-installing third-party packages.
     - `end-to-end`: matched on plan text declaring user-facing/user-visible flows, API/CLI contract surfaces, or top-level entry points (`bin/`, `cli`, `cmd/`, `endpoints`, `api`, `handlers`, `controllers`, `pages`, `screens`, `flows`). Checklist requires exercising the real entry point with both happy-path and expected failure/rejection cases.
   - Falls back to `example-unit` when none of the three specialized archetypes match, preserving ordinary feature behavior.
   - Async helper `classifyChangeArchetypes(repoRoot, targetPath)` accepts either an OpenSpec change directory (reading `proposal.md` or `brief.md`, `design.md`, `specs/**/spec.md`, and `plannedPaths(repoRoot, targetPath)`) or a single plan/work-item file (`.json` or `.md`) so `/draft` can run it before or after creating `openspec/changes/<changeName>`.
   - CLI subcommand: `scripts/characterize.ts archetypes <repoRoot> <changeDir>` exits `0` with `{ planned, primary, archetypes, recommendations }`, `1` on missing/unreadable input, and `2` on invalid usage.
   - Existing `checkCharacterization` and `scripts/characterize.ts check <repoRoot> <changeDir>` keep their exact output fields (`planned`, `uncovered`, `covered`, `pinned`, `characterize`) and exit codes (`0` / `3` / `1` / `2`).

2. **Draft workflow integration (`skills/draft/SKILL.md` and `skills/draft/reference/spec-authoring-cases.md`):**
   - At step 5a/7, run `scripts/characterize.ts archetypes <repoRoot> <changeDir>` (or `<reviewDir>/work-item.json` before the change folder exists) and persist the selected archetype(s), rationale, and required verification items in `design.md` and the spec scenarios that generate `tasks.md`:
     - `differential`: record a pre-edit baseline capture and post-edit equivalence comparison requirement.
     - `property-based`: record concrete invariants to verify across varied inputs without installing new third-party libraries.
     - `end-to-end`: record real entry-point happy-path and expected-failure scenarios.

3. **Test writer enforcement (`factory/agents/test-writer.md`):**
   - Add a `## Test archetypes` section requiring `test-writer` to honor the declared archetype in `design.md` and `tasks.md`:
     - `differential`: capture baseline outputs from current code on representative inputs before production edits (pinning them in characterization mode or fixtures) and compare post-edit outputs for exact equivalence.
     - `property-based`: assert stated mathematical or structural invariants across varied/deterministically generated inputs using existing or built-in test helpers, never auto-installing third-party property-testing libraries.
     - `end-to-end`: drive the real public CLI, API, or user-flow entry point across both happy path and expected failure cases without mocking internal collaborators.
     - `example-unit` (default): preserve standard example-based seam testing and characterization rules.

## Test Seams

1. **Pure classification seam (`classifyTestArchetypes` in `factory/scripts/characterize.ts`):**
   - *Catches:* Exact signal matching for `differential`, `property-based`, `end-to-end`, multi-archetype combinations, `Out of Scope` exclusion, and `example-unit` fallback.
   - *Misses:* Repository file-reading or CLI exit-code regressions.
2. **Repository & CLI seam (`classifyChangeArchetypes`, `checkCharacterization`, and spawning `characterize.ts` in `factory/scripts/characterize.test.ts`):**
   - *Catches:* Change-directory reading (`proposal.md`, `design.md`, `specs/*/spec.md`, `.delivery.json`), single work-item JSON classification, fail-closed exit codes, and 100% backward compatibility of `check` on untested and yellow-zone files.
   - *Misses:* Runtime model compliance when reading skill markdown (guarded by contract assertions on `skills/draft/SKILL.md` and `factory/agents/test-writer.md`).

## Rejected Alternatives

- **Mutating `characterize.ts check` exit codes to exit `3` on archetype matches:** Rejected because `check` exit `3` specifically triggers `/execute` step 3c's file-pinning pass; mixing archetype classification into `check`'s exit code would break backward compatibility for ordinary and existing flows.
- **Auto-installing property-testing libraries (`fast-check`, `hypothesis`, etc.):** Rejected as explicitly out of scope and unsafe for target repositories; deterministic built-in generators or already-installed helpers cover invariants with zero dependency churn.

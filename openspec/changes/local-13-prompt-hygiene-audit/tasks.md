## 1. Tests

- [x] 1.1 Add unit and CLI tests in `factory/scripts/skill-quality.test.ts` covering all three classifications (`hook-enforced`, `deterministically-enforceable`, `judgement`), all three advisory findings (`duplicate-without-rationale`, `enforceable-in-code`, `judgement-missing-rationale`), inline rationale detection, fenced code block ignoring, optional repo instruction file discovery (`CLAUDE.md`, `AGENTS.md`, `--files`), deterministic JSON output, and backward compatibility of `skill-quality.ts check`.
- [x] 1.2 Add contract tests in `skills/delivery/checks/delivery-specs.test.ts` asserting model-inventory upgrade checking, `skill-quality.ts hygiene` invocation, and ablation guidance without weakening safety floors in `retro.md` and `improve.md`.

## 2. Implementation

- [x] 2.1 Implement `auditPromptHygiene`, deterministic rule classifiers, inline rationale detection, and the `hygiene [repo-root] [--files <path>...]` CLI subcommand in `factory/scripts/skill-quality.ts`.
- [x] 2.2 Update `skills/delivery/workflows/retro.md` and `skills/delivery/workflows/improve.md` with model-upgrade prompt-hygiene and ablation guidance while keeping both files within existing `factory/skill-size-ceilings.json` ceilings and generic-boundary clean.
- [x] 2.3 Update `openspec/specs/stage-skill-quality/spec.md` with the prompt-hygiene audit and model-upgrade ablation requirements, then run full verification (`bun run check`, `skill-quality.ts check`, `verify-change.ts`, `plan-drift.ts`, `bun run test:skills`, and `bun test`).

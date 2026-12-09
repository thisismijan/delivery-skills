# Proposal

## Why

Repeated skill edits can overfit the cited failure case when the paired evaluation checks only the targeted task. Ground-truth label corrections confound cross-run comparisons unless the label version is explicit. Eval metadata that records pass/fail without rationale loses the reasoning behind each judgement.

## What Changes

- Add an optional `heldOut` evaluation arm to `paired-plan.json` and `paired-evidence.json`. Every held-out run must pass all required visible and hidden checks, have zero Critical misses, and clear the 90 percent relative utility bar against the baseline held-out runs. A held-out regression fails the candidate even when the targeted task arm passes.
- Add an optional `evalCases` array (`{ id: string, rationale: string }[]`) to paired plan and evidence. Every entry must have a non-empty trimmed `id` (unique) and a non-empty trimmed `rationale`; empty or missing `rationale` fails closed.
- Add an optional `groundTruthVersion` (non-empty string) on paired arms and plans. If any arm sets `groundTruthVersion` or if `evalCases` is provided, every arm must carry a matching version; a mismatch or missing version fails closed.
- Update `skills/delivery/workflows/improve.md` Step 3a to document held-out verification, per-case rationale, and ground-truth versioning.
- Preserve 100% backward compatibility with existing two-arm and ablation paired plans that omit the new optional fields.

## Capabilities

### New Capabilities

None. The changes extend the existing `paired-skill-evaluation` specification.

### Modified Capabilities

- `paired-skill-evaluation`: extended with `heldOut` arm, `evalCases` metadata, and `groundTruthVersion` parity enforcement.

## Impact

- `factory/scripts/paired-evaluation.ts` and its unit tests.
- `factory/scripts/generate-paired-evidence.ts` and its unit tests.
- `skills/delivery/workflows/improve.md` Step 3a documentation.
- `skills/delivery/checks/delivery-specs.test.ts` contract assertions.
- `openspec/specs/paired-skill-evaluation/spec.md` specification.

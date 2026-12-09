# Design

## Context

The paired evaluation system validates delivery skill changes by running baseline and candidate arms on the same task fixture. An optional ablation arm already exists. However, there is no held-out task set to guard against overfitting, no per-case rationale metadata, and no ground-truth version tracking to separate label corrections from agent regressions.

## Goals / Non-Goals

**Goals:**

- Gate candidates on a locked held-out evaluation arm before `awaiting-approval`.
- Require per-case rationale on eval metadata when cases are listed.
- Enforce ground-truth version parity across arms when version tracking is active.
- Preserve backward compatibility with existing two-arm and ablation plans.

**Non-Goals:**

- Modify product-change `held-out-samples.md` for target repositories.
- Change operator approval gates for `/delivery improve apply`.
- Break any existing test fixture that omits the new optional fields.

## Decisions

### 1. Held-out arm follows the ablation pattern

Add `heldOut` as an optional field beside `ablation` in both `PairedEvaluationEvidence` (v1) and `RepeatedPairedEvidence` (v2). It uses the same `Run` schema and the same structural validation (matching controls, different managed tree hash). Every hard gate applies to every held-out run. A failure in the held-out arm overrides a passing targeted-task arm because preventing overfitting is the purpose.

An alternative of a separate held-out evaluation step was rejected because it would require a second plan/evidence pipeline and would not share the existing hashing and gate infrastructure.

### 2. Ground-truth version is enforced only when activated

The `groundTruthVersion` field is optional on each `Run` and at the plan/evidence level. The constraint activates when any arm sets it or when `evalCases` is provided. This opt-in approach preserves backward compatibility: plans without these fields validate identically to before.

An alternative of always requiring a version was rejected because it would break every existing fixture.

### 3. EvalCases carry rationale at the evidence level

The `evalCases` array lives at the evidence/plan level, not per-run, because the same cases apply to all arms. Each case requires a non-empty `id` and `rationale`. This prevents mechanical pass/fail labels from hiding the reasoning.

## Schema Changes

### Run (extended)

```
groundTruthVersion?: string  // non-empty, optional
```

### PairedEvaluationEvidence / RepeatedPairedEvidence (extended)

```
heldOut?: Run                           // optional held-out arm per pair
groundTruthVersion?: string             // plan-level version
evalCases?: { id: string, rationale: string }[]  // per-case metadata
```

## Validation Rules

1. If any arm has `groundTruthVersion`, or `evalCases` is present, or the top-level `groundTruthVersion` is set, then every arm must carry a matching `groundTruthVersion`.
2. Every `evalCases` entry must have non-empty trimmed `id` (unique) and non-empty trimmed `rationale`.
3. The `heldOut` arm must have matching controls and a different managed tree hash from baseline, following the ablation structural rules.
4. In `RepeatedPairedEvidence`, if any pair has `heldOut`, all pairs must have it (same as ablation).

## Evaluation Logic

The held-out arm is evaluated with the same gates as the candidate: utility threshold, zero Critical misses, and all checks passing. If any held-out run fails any gate, the overall result is `fail` with clear held-out failure reasons, regardless of the candidate arm result.

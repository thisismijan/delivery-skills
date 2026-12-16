# Design: Safe single-model host inventory coverage

## Context

See `proposal.md`. `resolveAvailableModel` in `factory/scripts/model-catalogue.ts` already falls back to a live frontier model for the `standard` tier, and `modelTierCoverageDoctorCheck` in `factory/scripts/doctor.ts` turns the two resolutions into a readiness check. The gap is the single-model case: the ready path is unpinned and carries no single-model note, and the fail-closed path ends with a remedy that tells the operator to pin or map the only (weaker) advertised model to the frontier tier.

## Goals / Non-Goals

**Goals:**
- One advertised frontier model covers `frontier` and `standard`, pinned by tests, and doctor says so.
- One advertised `standard` or `fast` model fails closed on `frontier` with an explicit remedy that never offers a downgrade.
- Multi-model behaviour, family preference, and every existing failure text outside the new cases stay byte for byte the same.

**Non-Goals:**
- No new vendor slugs and no change to catalogue data. Bare slugs such as `gpt-6.3-astra` stay listed under both tiers on purpose and keep resolving to frontier (pinned by an existing test).
- No change to fast-model evaluation or promotion, cost, or routing telemetry formats.
- No change to explicit operator overrides (`DELIVERY_FRONTIER_MODEL`, `model-catalogue.ts map`). They stay an explicit, operator-owned act, so a pinned override still resolves. Only the unprompted remedy text changes.
- `select-model.ts` is unchanged: it maps workflow steps to `sonnet` or `opus`, never to an advertised model.

## Decisions

1. **Single-model means one distinct, trimmed, non-empty id.** Duplicates of the same id count as one model. Two different ids, even from one family, are a multi-model inventory and keep today's behaviour.
2. **One new exported helper in `model-catalogue.ts`: `describeLowerTierOnlyInventory(catalogue, inventory)`.** It returns `{ model, kind: "standard" | "fast", remedy }` only when the inventory is single-model and the one model is positively a fast catalogue model, or a standard model that is not frontier by catalogue or family pattern. It returns `null` for frontier models, unrecognised opaque ids, empty inventories, and multi-model inventories. An evaluation-only fast catalogue id still reports `fast`, because it can never satisfy a live frontier or standard tier either. Unrecognised ids stay on the existing remedy because an operator may legitimately map a custom model that the catalogue cannot classify.
3. **`resolveAvailableModel` uses the helper only at its final failure.** At the closing `throw` for the `frontier` tier (and the `standard` tier for a fast single model) it swaps the detail text for the helper's text. The prefix `no live <tier> model is available;` stays so existing matchers keep working. Resolution order, overrides, and family preference code are not touched, so no successful resolution can change.
4. **Doctor reuses the helper.** When `frontier` or `standard` is missing, the doctor check asks the helper. A hit replaces the trailing `update <path> or map a custom advertised model` hint with the helper's remedy and the advertised model and tier. A miss keeps the current text. When the inventory is single-model and both tiers resolve to the same advertised model, the ready detail gains `; single-model inventory: <id> covers frontier and standard`.
5. **Remedy wording.** `advertise a frontier model on this host and record it in <inventory path>`. The error from `resolveAvailableModel` has no repository path, so it says `in the host model inventory`. Neither mentions `map` or `DELIVERY_*_MODEL`.

## Test seams

Existing seams, highest stable public ones, fewest that cover every scenario:

| Seam | Proves | Misses |
| --- | --- | --- |
| `resolveAvailableModel` in `model-catalogue.test.ts` | single frontier covers both tiers; single standard or fast fails closed with the remedy and without a downgrade hint; multi-model and opaque single-model text unchanged; family preference unchanged | readiness category and detail wording |
| `modelTierCoverageDoctorCheck` in `doctor-tier-coverage.test.ts` with real inventory files written by `writeModelInventory` | ready detail with the single-model note; not-ready detail with the remedy and no `map` hint; multi-model detail unchanged | CLI argument parsing, which this change does not touch |

No new seam and no fake is needed: both seams run on in-memory inventories or a temp directory, and the catalogue is the real `model-catalogue.json`.

Safety floor coverage is exhaustive rather than sampled: one test walks every live `fast` and `standard` catalogue id that is not also a frontier id or alias, makes it the sole inventory, and asserts that `frontier` never resolves. Every scenario maps to exactly one test task in `tasks.md`.

## Risks

- A model that the catalogue classifies as standard but a host treats as its best model stays blocked on frontier. That is the intended fail-closed behaviour; the remedy tells the operator to advertise a frontier model.
- The remedy text is only guidance. Explicit overrides still allow an operator to pin a weaker model, as before.

# Proposal: Safe single-model host inventory coverage

## Why

Some hosts advertise a single active model to a session instead of a multi-tier catalogue. Model tier resolution already maps one advertised frontier model onto the `frontier` and `standard` tiers, but nothing states or pins that rule for single-model hosts. When a single-model host advertises only a `standard` or `fast` model, the `frontier` failure tells the operator to set `DELIVERY_FRONTIER_MODEL` or run `model-catalogue.ts map frontier <id>`. On such a host that remedy would pin a weaker model into the frontier tier and silently lower the safety floor that frontier-only work depends on.

## What Changes

- Add a single-model inventory check to `factory/scripts/model-catalogue.ts`. An inventory is single-model when it records exactly one distinct, non-empty model id.
- Pin that one advertised frontier model resolves both `frontier` and `standard` to that model, and that readiness diagnosis reports model tier coverage as ready and says one model covers both tiers.
- When a single-model inventory advertises only a `standard` or `fast` catalogue model, `frontier` resolution (and `standard` resolution for a `fast` model) keeps failing closed. The error and the readiness diagnosis name the advertised model and its tier, say the frontier safety floor is never lowered, and give the remedy: advertise a frontier model on the host and record it in the host model inventory. They no longer suggest mapping or pinning the weaker model.
- Keep multi-model selection, family preference, overrides, and the existing failure text for multi-model and unrecognized single-model inventories exactly as they are.

## Capabilities

### New Capabilities

- `single-model-host-inventory`: tier coverage, fail-closed frontier behaviour, and remedies for host inventories that advertise one model.

### Modified Capabilities

- None.

## Impact

- Updates `factory/scripts/model-catalogue.ts` and `factory/scripts/doctor.ts`, with colocated tests in `factory/scripts/model-catalogue.test.ts` and `factory/scripts/doctor-tier-coverage.test.ts`.
- Updates the model inventory notes in `docs/reference.md`.
- Adds no model slugs, changes no fast-model evaluation or promotion rules, and changes no cost or routing telemetry format. `select-model.ts` is unchanged because it maps workflow steps to `sonnet` or `opus`, not to advertised models.
- Out of scope: downgrading a frontier floor, new catalogue entries, and any change to explicit operator overrides.

# Spec Delta

## Purpose

Let hosts that advertise exactly one model pass model tier checks when that model is a frontier model, and fail closed with an explicit remedy when it is not, without ever lowering the frontier safety floor.

## ADDED Requirements

### Requirement: One advertised frontier model covers frontier and standard
Model tier resolution SHALL resolve both the `frontier` and the `standard` tier to the single advertised model when a host inventory records exactly one distinct model and that model is a live frontier model. Readiness diagnosis SHALL report model tier coverage as ready for that inventory and SHALL state that one model covers both tiers.

#### Scenario: A single frontier model resolves frontier and standard
- **GIVEN** a host model inventory that records one advertised frontier model
- **WHEN** model tier resolution resolves the `frontier` tier and the `standard` tier
- **THEN** both tiers resolve to that frontier model

#### Scenario: Readiness diagnosis reports a single frontier model as ready
- **GIVEN** a host model inventory that records one advertised frontier model
- **WHEN** readiness diagnosis evaluates model tier coverage
- **THEN** it reports model tier coverage as ready with `frontier` and `standard` both set to that model and a note that one model covers both tiers

### Requirement: A single standard or fast model fails closed on frontier
Model tier resolution SHALL fail when a host inventory records exactly one distinct model that is a `standard` or `fast` catalogue model and the `frontier` tier is requested. The same SHALL hold for the `standard` tier when the single model is a `fast` model. The frontier safety floor SHALL never be lowered.

#### Scenario: A single standard model does not satisfy frontier
- **GIVEN** a host model inventory that records only one standard model
- **WHEN** model tier resolution resolves the `frontier` tier
- **THEN** resolution fails with an error that names the model as a standard model, says the frontier safety floor is never lowered, and tells the operator to advertise a frontier model on the host, while the `standard` tier still resolves to that model

#### Scenario: A single fast model satisfies neither frontier nor standard
- **GIVEN** a host model inventory that records only one fast model
- **WHEN** model tier resolution resolves the `frontier` tier and the `standard` tier
- **THEN** both resolutions fail with an error that names the model as a fast model and gives the remedy of advertising a frontier model on the host

### Requirement: The failure names the model and gives an advertise-a-frontier-model remedy
The failure SHALL name the advertised model and its tier, SHALL state that the frontier safety floor is never lowered, and SHALL give the remedy of advertising a frontier model on the host and recording it in the host model inventory. It SHALL NOT suggest pinning or mapping the advertised model to a higher tier. Readiness diagnosis SHALL report model tier coverage as not ready with the same remedy.

#### Scenario: Readiness diagnosis fails closed for a single standard or fast model
- **GIVEN** a host model inventory that records only one standard or fast model
- **WHEN** readiness diagnosis evaluates model tier coverage
- **THEN** it reports model tier coverage as not ready, lists `frontier` as missing, names the advertised model and its tier, gives the advertise-a-frontier-model remedy, and does not suggest mapping the model to the frontier tier

### Requirement: Multi-model inventories keep their behaviour
Resolution and readiness diagnosis for inventories that record more than one distinct model, and for a single model that the catalogue does not recognise, SHALL select the same models, keep the same family preference, and print the same failure text as before this change.

#### Scenario: Multi-model selection and family preference are unchanged
- **GIVEN** a host model inventory that records several models across tiers and families
- **WHEN** model resolution and readiness diagnosis run with and without a preferred family
- **THEN** each tier resolves to the same model as before, the preferred family is honoured when it covers the tier, and readiness diagnosis reports the same coverage text

#### Scenario: Multi-model gaps and unrecognised single models keep the existing remedy
- **GIVEN** a host model inventory with several lower-tier models and no frontier model, or one opaque model the catalogue cannot classify
- **WHEN** model resolution or readiness diagnosis evaluates the `frontier` tier
- **THEN** it fails closed with the existing text that offers the model override pin or `model-catalogue.ts map` remedy

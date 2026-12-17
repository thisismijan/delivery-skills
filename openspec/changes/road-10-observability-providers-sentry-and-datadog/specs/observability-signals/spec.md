# Spec Delta

## Purpose

Add a read-only `observability.signals` runtime capability backed by declarative Sentry and Datadog providers so `/delivery triage` and `/delivery verify` consume real sanitized telemetry baselines and regressions.

## ADDED Requirements

### Requirement: Read-only `observability.signals` capability and sanitization
`factory/scripts/observability-provider.ts` SHALL expose strictly read-only `issue`, `baseline`, and `compare` operations through `runtime-manifest.json`, scrub all returned text through `output-scrub.ts`, and refuse any mutating operation name.

#### Scenario: Missing data window classifies post-merge comparison as inconclusive rather than green
- **GIVEN** a recorded pre-deploy baseline and a post-deploy query returning zero metric points or an unreachable telemetry endpoint
- **WHEN** `observability-provider.ts compare` evaluates the release
- **THEN** it classifies the comparison as `inconclusive` (never `ok`) and names the missing evidence

#### Scenario: Post-merge error-rate spike classifies as regressed
- **GIVEN** a recorded pre-deploy baseline with `errorRate: 0.002` and a post-deploy window with `errorRate: 0.045`
- **WHEN** `observability-provider.ts compare` evaluates the release
- **THEN** it returns `status: "regressed"` with exact before/after deltas for `/delivery verify`

#### Scenario: Stack traces containing bearer tokens or secrets are scrubbed before output
- **GIVEN** a Sentry issue payload whose stack frame or breadcrumb contains an `Authorization: Bearer ...` header
- **WHEN** `sentry-signals.ts issue` normalizes the payload
- **THEN** the secret value is redacted before JSON is emitted to stdout

#### Scenario: Mutating observability operations are refused fail-closed
- **GIVEN** a caller invokes `observability-provider.ts` with `resolve`, `mute`, or `delete`
- **WHEN** the command validates the operation
- **THEN** it exits non-zero immediately without calling any provider executable or API

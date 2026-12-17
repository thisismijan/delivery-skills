# Spec Delta

## Purpose

Make provider registration, credential probing, and required repository settings fully data-driven via `provider.json` v2, and deliver a portable Linear work-item provider built purely on that contract.

## ADDED Requirements

### Requirement: Declarative `provider.json` v2 registration and doctor probing
`factory/scripts/provider-contract.ts`, `doctor.ts`, and `work-item-config.ts` SHALL read capability-to-executable mappings, credential presence probes, and required repository settings from installed `provider.json` v2 manifests so a third-party provider works end-to-end without modifying core factory scripts.

#### Scenario: Arbitrary third-party v2 provider passes install overlay and doctor without core edits
- **GIVEN** a custom `providers/acme/provider.json` (version 2) declaring `capabilities: ["tracker.item"]`, `executables: { "tracker.item": "acme-tracker" }`, `credentials.anyOf: [{ "env": ["ACME_TOKEN"] }]`, and `requiredSettings: ["workspace"]`
- **WHEN** `provider-contract.ts` generates its runtime overlay and `doctor.ts` probes readiness with `ACME_TOKEN` set and executable present
- **THEN** `doctor.ts` reports `acme` ready and `work-item-config.ts` enforces the `workspace` setting with zero hardcoded references to `acme` in `factory/scripts/`

#### Scenario: Malformed v2 provider manifest fails closed
- **GIVEN** a `provider.json` v2 manifest declaring an unknown capability or path-traversal executable name (`../evil`)
- **WHEN** `provider-contract.ts` parses the manifest
- **THEN** it exits non-zero and writes no overlay into `runtime-manifest.json`

### Requirement: Linear work-item provider (`providers/linear/`)
`providers/linear/linear-tracker.ts` SHALL implement the version-1 stdin/stdout tracker envelope for `list`, `read`, `create`, `link`, and `note` over Linear's GraphQL API using `LINEAR_API_KEY` or `LINEAR_TOKEN_FILE`, enforcing `approved: true` on mutations, requiring repository setting `team`, and refusing destructive or close operations.

#### Scenario: Linear provider reads, creates, links, and comments without leaking credentials
- **GIVEN** a mocked Linear GraphQL endpoint and `LINEAR_API_KEY` set in the environment
- **WHEN** `linear-tracker.ts` executes `read`, `create`, `link`, and `note` (both `dryRun: true` and `approved: true`)
- **THEN** every operation returns schema-valid normalized JSON, dry-run performs zero HTTP mutations, and HTTP/GraphQL errors never echo `LINEAR_API_KEY`

#### Scenario: Linear provider refuses unsupported destructive or close operations
- **GIVEN** a caller invokes `linear-tracker.ts` with `delete`, `close`, or `archive`
- **WHEN** the command validates the operation
- **THEN** it exits non-zero immediately without contacting the Linear API

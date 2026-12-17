# Proposal: Portable `observability.signals` capability with Sentry and Datadog providers

## Why

Two critical stages of the delivery lifecycle — bug intake (`/delivery triage`) and Stage 5 post-merge verification (`/delivery verify`) — currently depend on manual copy-paste or ad-hoc hostname checks to inspect production errors, baselines, and regressions. Adding a read-only `observability.signals` capability on top of the declarative `provider.json` v2 contract, paired with initial Sentry and Datadog providers, turns `/delivery triage` and `/delivery verify` into automated, evidence-backed closed-loop verification against real production telemetry (while remaining strictly read-only and never mutating incidents or alerts).

## What Changes

- Add `observability.signals` to `factory/scripts/runtime-manifest.ts` and add a portable wrapper `factory/scripts/observability-provider.ts` exposing strictly read-only operations: `issue` (fetch error issue, stack trace, release, occurrence count), `baseline` (fetch pre-deploy metric/error window), and `compare` (compare post-deploy window against recorded baseline for a release or SHA).
- Ship `providers/sentry/` (`sentry-signals.ts` using `SENTRY_AUTH_TOKEN`, `org`, `project` settings) and `providers/datadog/` (`datadog-signals.ts` using `DD_API_KEY` + `DD_APP_KEY`, `site`, `service` settings) using `provider.json` v2 manifests.
- Wire `observability-provider.ts` as an optional capability into `skills/delivery/workflows/intake.md` (enriching bug triage with real stack trace & frequency, treated as untrusted data) and `skills/delivery/workflows/post-merge-verify.md` (populating the Signals `Before` / `After` comparison automatically when configured).

## Capabilities

### New Capabilities

- `observability-signals`: Read-only portable observability capability (`issue`, `baseline`, `compare`) with Sentry and Datadog providers for automated triage enrichment and post-merge verification.

### Modified Capabilities

- `portable-runtime-contract`: Register `observability.signals` as an optional read-only capability in `runtime-manifest.ts`.

## Impact

- Adds `factory/scripts/observability-provider.ts`, `providers/sentry/`, and `providers/datadog/` + mocked HTTP unit tests; adds optional pointer steps to `skills/delivery/workflows/intake.md` and `skills/delivery/workflows/post-merge-verify.md`.
- Strictly read-only: exposes zero alert-muting, incident-resolving, or rollback-triggering APIs.
- All returned stack traces, error messages, and tags pass through `output-scrub.ts` and are treated strictly as untrusted data.

## Out of Scope

- Automated rollbacks or mutating Sentry/Datadog issue status (humans own rollbacks and incident resolution).
- Building custom APM agents or OpenTelemetry collectors.

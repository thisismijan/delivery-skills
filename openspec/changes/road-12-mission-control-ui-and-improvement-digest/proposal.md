# Proposal: Delivery Mission Control UI, human-in-the-loop inbox, and cross-run Improvement Digest

## Why

The localhost monitor (`monitor-server.ts` + `monitor-ui.ts`) already gives operators cross-runtime visibility and kill controls, but running parallel `/delivery auto` waves still forces operators to jump back and forth across terminal tabs and markdown files to see which tickets are blocked, inspect holdout verdicts, approve red-zone crossings, acknowledge `needs-validation` items, or spot recurring friction across runs. Turning the monitor into **Delivery Mission Control** — complete with a ticket dependency DAG, live spend vs. budget gauge, explicit loopback-authenticated human-in-the-loop approval inbox, pause notifications, and an aggregated cross-run Health & Improvement Digest — creates a control plane no other LLM coding plugin offers.

## What Changes

- Add `factory/scripts/monitor-runs.ts` (read-side aggregator for `.delivery/runs/*.md`, `.run-contract.json`, `.spend.json`, `.review/*/holdout-verdict.json`, and `papercuts/`) powering new `GET /api/runs` and `GET /api/digest` endpoints on `monitor-server.ts`.
- Add `factory/scripts/improvement-digest.ts` aggregating `papercut.ts group`, `cost-review.ts trends`, and `sessions.ts evaluate` across recent runs into a ranked, evidence-backed Health & Improvement Digest (e.g., top recurring failure scripts, retry hot spots, cost drift, and one-click `/delivery improve` seed commands — never auto-applying any skill edit).
- Add a loopback-only, per-boot CSRF-token-protected Human-in-the-Loop Inbox endpoint (`POST /api/runs/:runId/approve`) that lets the operator explicitly record typed human approvals in their own words — red-zone approval (`red-zone <changeName>`), `needs-validation` acknowledgement (`acknowledged needs-validation <id>`), or budget ceiling raise (`run-spend.ts raise-ceiling`) — strictly via `ledger-store.ts` compare-and-swap (never overwriting stale generations, never merging MRs, and never installing skill candidates from the UI).
- Upgrade `monitor-ui.ts` with three tabs — **Sessions** (existing live cards + Kill controls), **Runs & Inbox** (ticket dependency DAG, wave status, spend vs. budget gauge, read-only holdout verdict/diff drawer, and explicit typed-word approval forms), and **Digest** (cross-run friction & cost trends) — plus optional browser desktop notifications / user-configured webhook ping when a run transitions to `[waiting: ...]` or `[paused: budget]`.

## Capabilities

### New Capabilities

- `improvement-digest`: Read-only cross-run aggregation of papercuts, cost drift, and stage retry hot spots with exact `/delivery improve` seed recommendations.

### Modified Capabilities

- `agent-session-monitor`: Add Run DAG view, live budget gauge, read-only holdout/diff inspector, CSRF-protected human-in-the-loop approval inbox (via CAS ledger writes), and pause notifications.

## Impact

- Adds `factory/scripts/monitor-runs.ts` and `factory/scripts/improvement-digest.ts` + colocated tests; extends `monitor-server.ts` and `monitor-ui.ts`.
- Preserves strict `127.0.0.1` loopback binding, `Host` header validation, `Origin` check, per-boot random CSRF token on every `POST`, and `ledger-store.ts` CAS locking on inbox approvals.
- Human-owned boundaries remain intact: every approval requires the operator's own typed confirmation phrase in the browser, and forge merges / live skill installs stay outside the browser inbox.

## Out of Scope

- Exposing Mission Control on non-loopback network interfaces or multi-user SaaS hosting.
- One-click forge merges or auto-installing `/delivery improve` candidates from the UI.

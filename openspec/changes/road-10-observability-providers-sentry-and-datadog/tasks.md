## 1. Tests

- [x] 1.1 Prove Missing data window classifies post-merge comparison as inconclusive rather than green.
- [x] 1.2 Prove Post-merge error-rate spike classifies as regressed.
- [x] 1.3 Prove Stack traces containing bearer tokens or secrets are scrubbed before output.
- [x] 1.4 Prove Mutating observability operations are refused fail-closed.

## 2. Implementation

- [x] 2.1 Add `observability.signals` to `factory/scripts/runtime-manifest.ts` and implement `factory/scripts/observability-provider.ts`.
- [x] 2.2 Implement `providers/sentry/` and `providers/datadog/` on top of `provider.json` v2.
- [x] 2.3 Wire optional `observability.signals` steps into `skills/delivery/workflows/intake.md` and `skills/delivery/workflows/post-merge-verify.md`.

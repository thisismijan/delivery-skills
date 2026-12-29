## 1. Tests

- [x] 1.1 Write unit and fixture tests in `factory/scripts/hygiene-audit.test.ts` covering broad shell allow rules and sanitization across Claude, Cursor, and Codex; Tier-1 native OS sandbox status (enabled, disabled, unconfigured) across all three hosts; gitignored `.env` canary secret detection (proving the file is never opened and the canary never appears in output), `.env.example` exclusion, covered `.env` and `~/.ssh/*` + `~/.aws/*` read-deny matching; cloud/remote session hook blind spot detection without echoing env values; and graceful handling of missing/malformed configs and empty `HOME`.
- [x] 1.2 Add integration tests in `factory/scripts/doctor.test.ts` verifying `runDoctor` reports advisory `Needs setup` items for hygiene gaps across Claude, Cursor, and Codex, uncovered gitignored `.env` canary files, and remote/cloud sessions while keeping `readOnlyReady`, `fullLifecycleReady`, exit code semantics, and all existing `doctor.test.ts` assertions 100% green.

## 2. Implementation

- [x] 2.1 Implement read-only host config discovery, the four advisory hygiene checks (`auditBroadAllowRules`, `auditNativeSandbox`, `auditSecretReadHygiene`, `auditRemoteSessionBlindSpot`), `runHygieneAudit`, `hygieneDoctorChecks`, and CLI output in `factory/scripts/hygiene-audit.ts`.
- [x] 2.2 Wire `hygieneDoctorChecks` into `runDoctor` (and re-export it) in `factory/scripts/doctor.ts` as non-blocking advisory checks (`required: false`) without modifying `doctorReadiness` blocking semantics.
- [x] 2.3 Run full local verification (`cd factory && bun run check`, `bun test` on `hygiene-audit.test.ts`, `doctor.test.ts`, `workflow-contracts.test.ts`, `bun run test:skills`, `skill-quality.ts check`, `verify-change.ts`, `plan-drift.ts`), complete dual self-review, and open the MR.

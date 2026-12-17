## 1. Tests

- [ ] 1.1 Prove `GET /api/runs` aggregates ticket DAG, budget gauge, and pending inbox items read-only.
- [ ] 1.2 Prove Valid red-zone or needs-validation approval writes via CAS and rejects stale generations.
- [ ] 1.3 Prove Missing CSRF token or forbidden action kind is rejected fail-closed.
- [ ] 1.4 Prove Improvement digest ranks recurring papercut clusters across multiple runs read-only.

## 2. Implementation

- [ ] 2.1 Implement `factory/scripts/monitor-runs.ts` and `factory/scripts/improvement-digest.ts`.
- [ ] 2.2 Add `GET /api/runs`, `GET /api/digest`, per-boot CSRF protection, and CAS-backed `POST /api/runs/:runId/approve` to `factory/scripts/monitor-server.ts`.
- [ ] 2.3 Upgrade `factory/scripts/monitor-ui.ts` with Sessions, Runs & Inbox (DAG, budget gauge, verdict drawer, approval forms), Digest tab, and opt-in pause notifications.

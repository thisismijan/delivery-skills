## 1. Tests

- [x] 1.1 Prove A complete host-dispatch brief passes.
- [x] 1.2 Prove A missing or malformed path fails.
- [x] 1.3 Prove Pinned coordinator context is enforced.
- [x] 1.4 Prove Paths with spaces and duplicate fields.
- [x] 1.5 Prove A pin without the host-dispatch option is a usage error.
- [x] 1.6 Prove The default lint is unchanged.
- [x] 1.7 Prove A local-worktree declaration is accepted.
- [x] 1.8 Prove A malformed dispatch declaration is rejected.
- [x] 1.9 Prove An empty or invalid reconciliation entry is rejected.
- [x] 1.10 Prove A manifest without the capability stays valid.
- [x] 1.11 Prove An unreadable manifest fails with no decision.
- [x] 1.12 Prove Host-managed same-VM dispatch needs no sandbox.
- [x] 1.13 Prove A confirmed sandbox keeps container dispatch.
- [x] 1.14 Prove A confirmed but unusable sandbox stops the fan-out.
- [x] 1.15 Prove A legacy manifest with agent dispatch keeps plain worktrees.
- [x] 1.16 Prove An unavailable dispatch entry counts as absent.
- [x] 1.17 Prove No dispatch capability stops the fan-out.
- [x] 1.18 Prove Remote dispatch without an adapter fails closed.
- [x] 1.19 Prove Remote dispatch naming an unverified adapter fails closed.
- [x] 1.20 Prove Remote dispatch with a verified adapter is selected.
- [x] 1.21 Prove An adapter declares host-managed dispatch.
- [x] 1.22 Prove A misplaced adapter dispatch field is rejected.
- [x] 1.23 Prove An adapter entry the manifest would reject is rejected.
- [x] 1.24 Prove An adapter without the entry stays valid.
- [x] 1.25 Prove A host-dispatched wave settles cleanly.
- [x] 1.26 Prove The references name the gate and the fields.

## 2. Implementation

- [x] 2.1 Implement the specified behaviour so every scenario above holds.

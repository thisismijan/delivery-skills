## 1. Tests

- [x] 1.1 Prove Newer compatible minor or patch Bun version passes doctor as Ready.
- [x] 1.2 Prove Older or next-major Bun version fails closed as Needs setup.
- [x] 1.3 Prove Adapter wrapper installs generic pack when no provider flag is given.
- [x] 1.4 Prove Dedicated token files prevent GitHub and GitLab credential collision.
- [x] 1.5 Prove Quick init still requires explicit work-item confirmation.
- [x] 1.6 Prove Quick init with explicit work-item choice completes in one step.

## 2. Implementation

- [x] 2.1 Update `factory/scripts/bun-runtime.ts`, `install.sh`, and `factory/scripts/doctor.ts` for SemVer-compatible Bun validation.
- [x] 2.2 Remove hardcoded `--provider gitlab` from `adapters/*/install*.sh` and separate GitHub/GitLab credential fallbacks in `factory/scripts/provider-contract.ts`.
- [x] 2.3 Implement `--quick` in `factory/scripts/delivery-init.ts` and `skills/delivery/workflows/setup.md`.
- [x] 2.4 Rewrite `README.md` into a concise landing page and relocate deep prose to `docs/` while keeping `docs-commands.test.ts` green.

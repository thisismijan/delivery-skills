# Proposal: Cloud VM store hook detection and bootstrap

## Why

On a Cloud Agent VM, the delivery skills live in a mounted persistent user skill store. The store keeps the mutation guard evidence (`.mutation-guard-enforced`) and the runtime manifest from an earlier install. The hook file that actually enforces the guard lives in the VM home directory, and every fresh VM starts without it. Doctor then reports a generic "rerun the Cursor adapter" remedy. That remedy reinstalls the whole store, which is slow and rewrites persistent files. Operators need doctor to name the exact split and a fast, safe fix.

## What Changes

- Add `factory/scripts/cursor-store-hook.ts` (new) with an idempotent `bootstrap` command. It reads the store factory root, creates or merges fail-closed guard entries in the local hook file so they point at the store, verifies enforcement, and never writes inside the store.
- Teach the Cursor branch of `mutationGuardDoctorCheck` in `factory/scripts/doctor.ts` to detect the split: the factory root is inside the mounted store, the store carries enforced guard evidence, and the local hook file is absent, stale, or lacks the verified guard entries. Doctor stays fail closed (a Needs setup row) and prints the exact bootstrap command targeting the store.
- Document the command in `adapters/cursor/README.md`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `seamless-onboarding`: a mounted store with enforced evidence and a missing local hook is diagnosed with an exact bootstrap command, and a bootstrap command repairs the local hook file idempotently without touching the store.

## Impact

- Adds `factory/scripts/cursor-store-hook.ts` (new) and `factory/scripts/cursor-store-hook.test.ts` (new).
- Updates `factory/scripts/doctor.ts` and `factory/scripts/doctor.test.ts`.
- Updates `factory/scripts/cursor-settings.ts` to share one hook write helper, `adapters/cursor/README.md`, and `docs/reference.md`.
- Reuses `mergeCursorMutationHook`, `cursorHooksContainGuard`, and `cursorHookCommand` from `factory/scripts/cursor-settings.ts`. No new dependencies.
- Out of scope: changing VM snapshot images, changing cloud environment JSON schemas, reinstalling or modifying skill files in the store during bootstrap, and removing guard entries that other installs left in the hook file.

## 1. Tests

- [ ] 1.1 Prove Archiving a valid change folds deltas and moves the folder cleanly.
- [ ] 1.2 Prove Missing MODIFIED target heading fails closed without partial writes.
- [ ] 1.3 Prove Multi-ecosystem manifest detection produces valid `GateCommand` argv arrays.
- [ ] 1.4 Prove Unknown repository layout fails closed cleanly.

## 2. Implementation

- [ ] 2.1 Implement `factory/scripts/spec-archive.ts` and update `skills/openspec-archive/SKILL.md` to use it natively.
- [ ] 2.2 Implement `factory/scripts/toolchain-profile.ts` for read-only detection and `GateCommand` generation.
- [ ] 2.3 Wire `.delivery/toolchain.json` detection into `factory/scripts/delivery-init.ts`, `skills/delivery/workflows/setup.md`, and `skills/execute/SKILL.md`.

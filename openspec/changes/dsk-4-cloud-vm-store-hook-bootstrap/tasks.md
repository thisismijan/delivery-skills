## 1. Tests

- [x] 1.1 Prove Missing local hook file on a mounted store fails closed with the bootstrap command.
- [x] 1.2 Prove Stale local hook entries on a mounted store fail closed with the bootstrap command.
- [x] 1.3 Prove Bootstrap creates the local hook file and doctor reports the guard ready.
- [x] 1.4 Prove Bootstrap merges into an existing hook file and keeps unrelated hooks.
- [x] 1.5 Prove Bootstrap adds the exact guard entry when an existing command only mentions the store path.
- [x] 1.6 Prove Bootstrap refuses a store without enforced guard evidence.
- [x] 1.7 Prove Bootstrap exits non-zero on a malformed hook file and leaves it unchanged.
- [x] 1.8 Prove Factory root outside the mounted store keeps the generic remedy.
- [x] 1.9 Prove Second run leaves a valid hook file with unrelated hooks untouched.

## 2. Implementation

- [x] 2.1 Implement the specified behaviour so every scenario above holds.

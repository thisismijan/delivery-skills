## 1. Tests

- [x] 1.1 Prove Dry run lists plugin, store, desktop, and CLI targets without writing.
- [x] 1.2 Prove A directory found by more than one rule is synced once as the most specific kind.
- [x] 1.3 Prove Every discovered target matches the checkout after sync.
- [x] 1.4 Prove One failed target fails the sync and the others still update.
- [x] 1.5 Prove A failed step after the base install fails that target and leaves no temporary folder.
- [x] 1.6 Prove Directories without a runtime manifest are skipped and left untouched.
- [x] 1.7 Prove Nothing to sync when only manifest-less directories exist.
- [x] 1.8 Prove A store that is not writable is skipped.
- [x] 1.9 Prove A manifest that records the wrong, no, or an unknown adapter is skipped.
- [x] 1.10 Prove A rejected desktop directory is still synced by a CLI rule that names it.

## 2. Implementation

- [x] 2.1 Implement the specified behaviour so every scenario above holds.

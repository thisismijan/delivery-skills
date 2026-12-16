## 1. Tests

- [x] 1.1 Prove Install without a local Code hook file succeeds and doctor reports read-only ready.
- [x] 1.2 Prove A mutating stage on the read-only install is refused with a handoff brief.
- [x] 1.3 Prove Install with a local hook file verifies the denial hook and reports full-lifecycle.
- [x] 1.4 Prove Rerunning the adapter after a hook file appears upgrades a read-only install.
- [x] 1.5 Prove A guard script that does not deny fails the install and leaves the hook file unchanged.
- [x] 1.6 Prove A hook file that is not valid settings fails the install.
- [x] 1.7 Prove A hook file that cannot be written fails the install.
- [x] 1.8 Prove An empty hook file is treated as empty settings and a linked hook file stays a link.
- [x] 1.9 Prove An enforced install whose hook file went missing is not downgraded silently.
- [x] 1.10 Prove A declared read-only profile is kept and no hook is merged.
- [x] 1.11 Prove A hook file that loses the denial hook or is deleted is flagged by diagnosis.
- [x] 1.12 Prove Sync discovers and verifies a full-lifecycle desktop target.
- [x] 1.13 Prove Sync verifies a read-only desktop target without failing.
- [x] 1.14 Prove Sync keeps the adapter a shared CLI skills directory records.
- [x] 1.15 Prove Sync fails a desktop target whose hook file cannot be verified.
- [x] 1.16 Prove The adapter declaration routes diagnosis to the adapter-specific check.
- [x] 1.17 Prove Generic boundary and packaging suites pass with the adapter present.
- [x] 1.18 Prove A failure after setup restores the hook file and removes a fresh install.
- [x] 1.19 Prove A failure after setup keeps the previous read-only install.
- [x] 1.22 Prove A failure after setup restores the original hook file and its mode.
- [x] 1.23 Prove A failure after setup puts the native agents folder back.
- [x] 1.26 Prove An unusable agents path or a failed snapshot never deletes user data.
- [x] 1.27 Prove A failed restore keeps the saved copies.
- [x] 1.28 Prove A failed install keeps a linked hook file a link.
- [x] 1.24 Prove A stale preload is removed on a declared read-only install.
- [x] 1.25 Prove Setup, diagnosis, and sync agree on the default location.
- [x] 1.20 Prove An agent name conflict fails the install and leaves the hook file unchanged.
- [x] 1.21 Prove A stale preload from the command-line adapter is removed.

## 2. Implementation

- [x] 2.1 Implement the specified behaviour so every scenario above holds.

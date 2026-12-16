## 1. Tests

- [x] 1.1 Prove Live codex process shows task, activity, and monotonic tokens across compaction.
- [x] 1.2 Prove Process matched by session id in its arguments.
- [x] 1.3 Prove Process started after an old rollout does not claim it.
- [x] 1.4 Prove Older rollout without a live process is excluded.
- [x] 1.5 Prove Stopping a live session stops its process tree.
- [x] 1.6 Prove Unknown or dead session is refused.
- [x] 1.7 Prove Unchanged logs are not re-read and appended bytes are parsed incrementally.
- [x] 1.8 Prove Missing codex directory is absent.
- [x] 1.9 Prove Malformed log lines degrade safely.
- [x] 1.10 Prove Delivery linkage is read-only.

## 2. Implementation

- [x] 2.1 Implement the specified behaviour so every scenario above holds.

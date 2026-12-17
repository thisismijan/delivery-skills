## 1. Tests

- [x] 1.1 Prove Healthy and unhealthy providers aggregate together.
- [x] 1.2 Prove Provider throwing an unexpected error degrades safely.
- [x] 1.3 Prove Active, idle, and reconciled finished workers render with accurate fields.
- [x] 1.4 Prove Per-run token spend does not double-count across multiple workers.
- [x] 1.5 Prove Malformed run files degrade per-run without hiding healthy runs.
- [x] 1.6 Prove Sandbox capability fails closed when sandbox config is absent or invalid.
- [x] 1.7 Prove Shared state root and unrelated invalid environment variables work cleanly.
- [x] 1.8 Prove Missing workers directory reports absent or empty cleanly.
- [x] 1.9 Prove Reading delivery state never mutates ledgers or resume packets.
- [x] 1.10 Prove Operator loads dashboard and JSON snapshot on 127.0.0.1.
- [x] 1.11 Prove Query filtering narrows API session rows without dropping provider status.
- [x] 1.12 Prove Non-loopback host binding and DNS-rebinding Host headers are refused.

## 2. Implementation

- [x] 2.1 Implement the specified behaviour so every scenario above holds.

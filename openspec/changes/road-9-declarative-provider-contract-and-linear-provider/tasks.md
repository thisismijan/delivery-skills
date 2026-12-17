## 1. Tests

- [x] 1.1 Prove Arbitrary third-party v2 provider passes install overlay and doctor without core edits.
- [x] 1.2 Prove Malformed v2 provider manifest fails closed.
- [x] 1.3 Prove Linear provider reads, creates, links, and comments without leaking credentials.
- [x] 1.4 Prove Linear provider refuses unsupported destructive or close operations.

## 2. Implementation

- [x] 2.1 Implement declarative `provider.json` v2 parsing and dynamic manifest persistence in `factory/scripts/provider-contract.ts`, `install.sh`, `doctor.ts`, and `work-item-config.ts`.
- [x] 2.2 Migrate `providers/github`, `providers/gitlab`, and `providers/jira` manifests to v2.
- [x] 2.3 Implement `providers/linear/` (`provider.json`, `linear-tracker.ts`, `setup.sh`, `README.md`), add Linear MCP aliases to `factory/scripts/mcp-catalogues.ts`, and update `docs/extending.md`.

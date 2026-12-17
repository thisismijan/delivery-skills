## 1. Tests

- [x] 1.1 Prove Single matching host session returns measured token delta.
- [x] 1.2 Prove Ambiguous concurrent sessions fail closed to unavailable.
- [x] 1.3 Prove Missing or unreadable host session store degrades safely.
- [x] 1.4 Prove Enforced token budget pauses using real host-read tokens with profiling off.

## 2. Implementation

- [x] 2.1 Implement `factory/scripts/host-usage-reader.ts` reusing `claude-code-provider.ts`, `codex-cli-provider.ts`, `cursor-cli-provider.ts`, and `cursor-ide-provider.ts`.
- [x] 2.2 Enable `usage.read` in `adapters/cursor/adapter.json`, `adapters/claude-code/adapter.json`, `adapters/codex/adapter.json`, and `factory/scripts/doctor.ts`.
- [x] 2.3 Wire `--from-host` into `factory/scripts/sessions.ts`, `factory/scripts/capture-usage.ts`, and `factory/scripts/run-spend.ts`.

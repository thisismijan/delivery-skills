# Design: Local stdio `delivery-mcp` server for typed, universal host integration

## Architecture

1. **JSON-RPC 2.0 stdio transport (`factory/scripts/delivery-mcp.ts`, new):**
   - Implements newline-delimited JSON-RPC 2.0 over `process.stdin` / `process.stdout` supporting standard MCP handshake (`initialize`, `notifications/initialized`, `ping`), `tools/list`, and `tools/call`.
   - Never writes non-protocol bytes to `stdout` (any diagnostic warning goes strictly to `stderr`, scrubbed through `output-scrub.ts`).
   - Validates every `tools/call` argument object strictly with Zod (`.strict()`) before invoking the underlying factory module, returning structured `isError: true` MCP tool errors on schema or gate failure — never throwing uncaught exceptions that crash the server loop.
2. **Curated tool surface & safety parity:**
   - Read-only tools (`delivery_doctor`, `delivery_diff_scan`, `delivery_sessions` inspect, read operations of `delivery_forge_op` / `delivery_work_item_op`) never require `mutation.guard`.
   - Mutating tools (`delivery_step` for mutating stages, `delivery_test_gate`, write operations of `delivery_forge_op` / `delivery_work_item_op`) verify `canStartStage` against the installed `runtime-manifest.json` (`mutation.guard` enforced) before running and refuse any write if unenforced.
   - `delivery_forge_op` strictly validates operation against the portable allowlist (`find`, `read`, `pipeline`, `files`, `diff`, `commits`, `discussions`, `anchors`, `approvals`, `create`, `set-draft`, `note`, `reply`, `land`, `failures`, `retry`) and routes `note`/`reply` through the `.review/` note-jail and `land` through `land-gate.ts`. It never exposes raw merge, close, delete, approve, or thread resolution.
   - `delivery_test_gate` accepts strictly `argv: string[]` (passing through `GateCommand` Zod schema) and never invokes a shell.
   - Every tool response runs through `scrubCommandOutput` and caps oversized output with a pointer to the persisted artifact file under `.review/`.
3. **Host registration (`factory/bin/delivery.ts`, `adapters/*/README.md`):**
   - `delivery mcp` starts the stdio server with the resolved `_factory` root.
   - Provide copy-pasteable MCP config snippets (`{ "command": "delivery", "args": ["mcp"] }`) for Cursor, Claude Code, Codex, and generic MCP clients without forcing edits to user MCP configs during `install.sh`.

## Dependencies & Ordering

- Depends on `ROAD-5` (`delivery` CLI + `step-gate.ts`), `ROAD-4` (`bar-guard.ts`), and `ROAD-9` (declarative providers).
- Independently composable with `ROAD-10` and `ROAD-12`.

## Test Seams

1. **In-memory JSON-RPC protocol seam (`handleMcpMessage` in `factory/scripts/delivery-mcp.ts`):**
   - *Catches:* `initialize` handshake, `tools/list` JSON schema completeness, unknown tool rejection, strict Zod argument validation, and non-crashing `isError: true` error formatting.
2. **Security boundary & stdio integration seam (`delivery-mcp.test.ts` spawning `delivery-mcp.ts` over piped stdin/stdout):**
   - *Catches:* Zero stdout pollution, secret scrubbing in errors, refusal of mutating tools when `mutation.guard` is unenforced, refusal of forbidden forge/tracker operations (`merge`, `close`, `delete`), and real `delivery_step` / `delivery_test_gate` execution against a temp repo.

## Rejected Alternatives

- **Exposing all 159 `factory/scripts/*.ts` as 159 separate MCP tools:** Rejected because 159 tool schemas flood every host's system prompt (often 30K+ tokens of tool definitions!), defeating the token-efficiency goal. Seven high-leverage coarse tools keep tool-listing overhead under ~2K tokens.
- **Adding an HTTP/SSE transport to `delivery-mcp.ts`:** Rejected because stdio needs zero ports, zero auth tokens, and zero DNS-rebinding exposure.

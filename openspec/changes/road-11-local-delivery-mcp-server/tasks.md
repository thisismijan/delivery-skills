## 1. Tests

- [x] 1.1 Prove MCP client initializes, lists tools, and invokes `delivery_doctor` over stdio.
- [x] 1.2 Prove Mutating MCP tool refuses execution when mutation guard is unenforced.
- [x] 1.3 Prove Forbidden forge or tracker operation is rejected fail-closed.
- [x] 1.4 Prove Invalid schema or secret-containing error never crashes the server or leaks tokens.

## 2. Implementation

- [x] 2.1 Implement `factory/scripts/delivery-mcp.ts` with JSON-RPC 2.0 stdio transport, strict Zod tool schemas, mutation-guard checks, and `output-scrub.ts` sanitization.
- [x] 2.2 Wire `delivery mcp` into `factory/bin/delivery.ts`.
- [x] 2.3 Document optional MCP host configuration in `factory/RUNTIME.md`, `adapters/*/README.md`, and `docs/getting-started.md`.

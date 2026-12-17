# Proposal: Local stdio `delivery-mcp` server for typed, universal host integration

## Why

Today LLMs drive `delivery` by assembling bash invocations and temporary JSON files on disk (`.review/read-input.json`, `.review/red-command.json`, `.review/lens-coverage-input.json`) for dozens of CLI scripts. That creates shell-quoting errors, extra file-write round trips, and verbose command-syntax boilerplate inside every `SKILL.md`. Exposing the core deterministic factory operations over a lightweight, zero-network local stdio MCP server (`delivery mcp` / `factory/scripts/delivery-mcp.ts`) gives **any** MCP-capable coding agent (Cursor, Claude Code, Codex, Windsurf, Zed, OpenCode, Cline, Roo Code, Gemini CLI) strictly typed JSON-schema tool calls with zero bash quoting overhead while enforcing the exact same fail-closed constitution, note-jail, and human-owned boundaries.

## What Changes

- Add `factory/scripts/delivery-mcp.ts` (and `delivery mcp` subcommand in `factory/bin/delivery.ts`) implementing a minimal JSON-RPC 2.0 stdio MCP server (no external network ports, no third-party MCP SDK bloat unless already approved — clean ~300-line framing over stdin/stdout + existing `zod` schemas).
- Expose a curated set of deterministic, schema-validated tools:
  - `delivery_doctor` (read-only readiness)
  - `delivery_step` (wraps `step-gate.ts` from `ROAD-5`)
  - `delivery_test_gate` (wraps `test-gate.ts` with `GateCommand` argv validation; never accepts shell strings)
  - `delivery_diff_scan` (wraps `diff-scan.ts` + `bar-guard.ts` + `review-fanout.ts`)
  - `delivery_forge_op` (wraps `forge-provider.ts` for the exact allowed portable operations; explicitly omits merge outside gated `land`, close, delete, approve, thread resolution)
  - `delivery_work_item_op` (wraps `work-item-provider.ts` for `list`, `read`, `create`, `link`, `note`)
  - `delivery_sessions` (wraps `sessions.ts inspect/start/finish`)
- Enforce every existing safety invariant inside every MCP tool handler: `safeGitArgv`, `.review/` note-jail, `output-scrub.ts`, `approved: true` confirmation flag on mutations, and `mutation.guard` enforcement check before mutating tools.
- Document optional MCP registration snippets for Cursor, Claude Code, Codex, and generic MCP hosts while keeping shell CLI mode 100% functional for hosts without MCP.

## Capabilities

### New Capabilities

- `local-delivery-mcp`: Local stdio JSON-RPC MCP server exposing core deterministic delivery operations as typed schema-validated tools while enforcing all fail-closed constitution and mutation boundaries.

### Modified Capabilities

- `portable-runtime-contract`: Document `delivery mcp` as an optional typed transport layer alongside direct CLI script execution.

## Impact

- Adds `factory/scripts/delivery-mcp.ts` + protocol/security tests; wires `delivery mcp` into `factory/bin/delivery.ts`; updates `factory/RUNTIME.md` and `docs/`.
- Zero network sockets opened (stdio only), zero secret values logged to stderr/stdout.
- Immediately makes `delivery` portable to every MCP-speaking host in the ecosystem.

## Out of Scope

- Remote/HTTP SSE MCP hosting or multi-tenant server deployments.
- Removing direct CLI script execution (skills remain fully usable via CLI when MCP is not registered).

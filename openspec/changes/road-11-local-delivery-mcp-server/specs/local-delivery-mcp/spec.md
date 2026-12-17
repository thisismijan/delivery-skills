# Spec Delta

## Purpose

Provide a local stdio MCP server (`delivery-mcp`) exposing seven high-leverage deterministic delivery operations as typed JSON-schema tools while enforcing all fail-closed constitution, note-jail, and mutation boundaries.

## ADDED Requirements

### Requirement: Local stdio JSON-RPC MCP server with curated tool surface
`factory/scripts/delivery-mcp.ts` (invocable via `delivery mcp`) SHALL speak MCP JSON-RPC 2.0 over stdin/stdout only, support `initialize`, `ping`, `tools/list`, and `tools/call`, and expose strictly schema-validated tools (`delivery_doctor`, `delivery_step`, `delivery_test_gate`, `delivery_diff_scan`, `delivery_forge_op`, `delivery_work_item_op`, `delivery_sessions`) without writing non-protocol output to stdout.

#### Scenario: MCP client initializes, lists tools, and invokes `delivery_doctor` over stdio
- **GIVEN** `delivery-mcp.ts` is spawned over piped stdin/stdout against a target git repository
- **WHEN** the client sends `initialize`, `tools/list`, and `tools/call` for `delivery_doctor`
- **THEN** stdout contains only valid JSON-RPC 2.0 frames, `tools/list` returns the exact 7 curated tools with JSON schemas, and `delivery_doctor` returns the structured readiness report

### Requirement: Security and mutation-boundary parity inside MCP tool handlers
Every mutating MCP tool call SHALL verify `mutation.guard` enforcement from `runtime-manifest.json`, refuse forbidden human-owned operations (`merge`, `close`, `delete`, `approve`, thread resolution), enforce `GateCommand` argv arrays (never shell strings), and scrub secrets from every error or output payload.

#### Scenario: Mutating MCP tool refuses execution when mutation guard is unenforced
- **GIVEN** a `runtime-manifest.json` without `mutation.guard` set to `enforced`
- **WHEN** a client calls `delivery_forge_op` with `operation: "create"` or `delivery_step` with `stage: "execute"`
- **THEN** the server returns a structured MCP error (`isError: true`) explaining the missing mutation guard and performs zero side effects

#### Scenario: Forbidden forge or tracker operation is rejected fail-closed
- **GIVEN** a client calls `delivery_forge_op` with `operation: "close"` or `"merge"` or `delivery_work_item_op` with `operation: "delete"`
- **WHEN** the server validates the request
- **THEN** it immediately rejects the call with `isError: true` without invoking any provider executable

#### Scenario: Invalid schema or secret-containing error never crashes the server or leaks tokens
- **GIVEN** a client sends a `tools/call` with unknown extra fields or triggers a failing provider error containing a bearer token
- **WHEN** the server processes the request and a subsequent `ping`
- **THEN** the first response redacts the token and returns `isError: true`, and the server stays alive to answer the subsequent `ping`

# Proposal: Guard native host PR tools and reconcile single-MR handoff

## Why

Some hosts give the agent a native pull request tool beside its shell and MCP tools. The mutation guard judges a non-shell tool on its name plus its encoded input, matched against CLI and MCP patterns. A native tool call that closes a pull request, or carries a status the guard cannot read, matches none of those patterns, so the human-owned close boundary has a gap. The same tool also records the pull request it opens with the host. A retry of execute that opens a change again would then leave two pull requests for one ticket branch.

## What Changes

- Teach `factory/scripts/commit-guard.ts` to recognise the native host pull request tool by name and decide its payload structurally. It denies a status change to anything but `open`, a malformed or unknown payload, and a merge or close request, with the human-owned merge and close reason. It allows create, update, and CI status reads. A create or update whose title or description credits an AI or tool is still an attribution violation.
- Add `factory/scripts/change-publication.ts` (new), a pure reconciliation step with a small command line. Given the source branch, the change refs or URLs the host already registered, and the forge `find` result, it answers `create`, `update` (with the existing change ref), or `escalate`. It never answers `create` while an open or registered change exists for the branch.
- Point `skills/execute/reference/re-entry.md` and the draft change step of `skills/execute/SKILL.md` at that reconciliation, in host-neutral words.
- Describe the behaviour in `docs/reference.md` and `adapters/cursor/README.md`.

## Capabilities

### New Capabilities

- `change-publication`: reconcile change publication on a host with native pull request registration so a retry updates the one open change for the ticket branch.

### Modified Capabilities

- `mutation-boundary`: a native host pull request tool call is judged by its structured payload, closing and malformed status payloads are denied, and safe calls are allowed.

## Impact

- Updates `factory/scripts/commit-guard.ts` and adds `factory/scripts/native-pr-guard.test.ts`.
- Adds `factory/scripts/change-publication.ts` and `factory/scripts/change-publication.test.ts`.
- Updates `skills/execute/SKILL.md`, `skills/execute/reference/re-entry.md`, `factory/skill-size-ceilings.json`, `docs/reference.md`, and `adapters/cursor/README.md`.
- Hook registration is unchanged: the Cursor adapter already installs the guard on `preToolUse`, which also sees native tools.
- Out of scope: permitting auto-merge through native tools, changing the gated land operation, and adding forge providers.

# Proposal: Capability-abstracted worker dispatch

## Why

Parallel fan-out in `auto` reads its dispatch mode from the sandbox check alone. A host that manages same-VM workers itself, with no container engine, has no way to say so, and a host that can only reach remote workers has no way to say that either. The first case invites hard-coded local assumptions. The second case would silently run serially, because nothing in the fan-out gate knows that remote workers need a way to reconcile their journals. Operators need one vendor-neutral capability that names the dispatch mode, so the coordinator picks the mode from the manifest and stops with a clear message when it cannot honour it.

## What Changes

- Add an optional runtime capability `worker.dispatch`. A host that advertises it names one dispatch mode: `local-worktree` (the host starts workers in worktrees on the same machine) or `remote-worker` (workers run on other machines). A `remote-worker` declaration may name a reconciliation adapter. The name is a claim, never proof: only an adapter id that ships in this pack's verified set counts, and the set is empty today.
- Add `factory/scripts/worker-dispatch.ts` (new) with a `check` command. It combines the manifest and the existing sandbox check into one dispatch decision for the fan-out: `container-sandbox`, `local-worktree`, or `remote-worker`. It fails closed with an explicit capability message when remote dispatch has no verified reconciliation adapter, and when no dispatch capability exists. `auto` still requires `agent.dispatch`.
- Let `factory/scripts/brief-lint.ts` check a host-dispatch fan-out brief with `--host-dispatch`: it then also requires a worktree path and a worker journal path that follow the journal contract.
- Teach the adapter contract to accept and carry the optional `worker.dispatch` entry into the generated runtime manifest, without making it required.
- Update `skills/delivery/reference/auto-fan-out.md` and `skills/delivery/reference/fan-out-brief.md` so the coordinator runs the gate before the first batch and writes the two extra brief fields for host dispatch. Document the capability in `docs/reference.md`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `portable-runtime-contract`: a runtime manifest can advertise worker dispatch modes, and the fan-out gate turns the manifest and sandbox state into one decision that never falls back silently.
- `pointer-brief-lint`: a host-dispatch fan-out brief must carry a worktree path and a worker journal path that follows the journal contract.
- `worker-worktrees`: host-managed same-VM workers run in the same worktrees, and the same watch, idle, and close checks reconcile them.

## Impact

- Adds `factory/scripts/worker-dispatch.ts` (new) and `factory/scripts/worker-dispatch.test.ts` (new).
- Updates `factory/scripts/runtime-manifest.ts`, `factory/scripts/adapter-contract.ts`, `factory/scripts/brief-lint.ts`, and their tests.
- Updates `skills/delivery/reference/auto-fan-out.md`, `skills/delivery/reference/fan-out-brief.md`, and `docs/reference.md`.
- No new dependencies. The default runtime manifest, the adapter manifests, the sandbox commands, and `agent.dispatch` keep their current shape and behaviour.
- Out of scope: distributed journal reconciliation across remote cloud VMs, the session monitor providers `LOCAL-1..6`, and container sandbox image definitions or runtime flags.

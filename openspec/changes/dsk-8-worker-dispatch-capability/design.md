# Design: Capability-abstracted worker dispatch

## Context

Step 3 of `skills/delivery/reference/auto-fan-out.md` runs `sandbox-run.ts check`. Exit 0 starts each worker in a container. Exit 3 starts each worker through `agent.dispatch`. Exit 1 stops the fan-out. The manifest has no word for how workers are placed. A host that starts workers itself on the same machine can only look like the legacy `agent.dispatch` path, and nothing can express "workers live elsewhere". Watch, idle, and close checks already work on worktree folders and journal files, so they need no change for same-VM workers.

## Goals / Non-Goals

**Goals:**
- One vendor-neutral way to advertise the dispatch mode.
- Same-VM host-managed workers run end to end with no sandbox file.
- A remote-worker declaration without a verified reconciliation adapter stops the fan-out with an explicit message.
- Every manifest and sandbox state that exists today keeps its current decision.

**Non-Goals:**
- Reconciling journals across separate machines. The seam only records that a verified adapter owns it.
- Changing sandbox commands, images, or flags, or the monitor providers.
- Making `worker.dispatch` required, or listing it in any shipped adapter or default manifest.

## Decisions

### Decision 1: `worker.dispatch` is an optional capability with one declared mode

`factory/scripts/runtime-manifest.ts` adds `OPTIONAL_CAPABILITY_IDS = ["worker.dispatch"]`. The `CapabilityId` schema accepts the core ids plus the optional ones. `CAPABILITY_IDS`, `defaultRuntimeManifest`, and `ADAPTER_CAPABILITY_IDS` stay as they are, so no shipped manifest, adapter, or third-party adapter changes. An absent entry means the capability is not advertised.

The descriptor gains two optional fields, valid only on an available `worker.dispatch`:
- `dispatch`: `"local-worktree"` or `"remote-worker"`. An available `worker.dispatch` must carry it.
- `reconciliation`: `{ adapter: <host id> }`, a strict object whose `adapter` must match `HOST_ID_PATTERN` (an empty object is rejected). It names the adapter that would reconcile remote journals. Only a `remote-worker` entry may carry it. It is a claim of intent, never proof (Decision 2).

The manifest refinement rejects `dispatch` or `reconciliation` on any other capability, on an entry that is not available, a missing `dispatch` on an available `worker.dispatch`, and a `reconciliation` on a `local-worktree` entry. A `worker.dispatch` entry that is not available counts as not advertised. A manifest declares one mode, because the coordinator needs one answer. A host that offers both declares the mode it wants this run to use.

`worker.dispatch` adds to `agent.dispatch` and never replaces it. `requiredCapabilitiesForStage("auto")` still returns `mutation.guard` and `agent.dispatch`, because the stage subagents (test writer, reviewers) need `agent.dispatch` on every host. The gate therefore never relaxes the stage preflight.

- **Alternative rejected:** make `worker.dispatch` a core capability in the default manifest. It changes the pinned capability list, every adapter file, and the "missing capability" errors for third-party adapters, with no behaviour gain.
- **Alternative rejected:** a `modes` array. It forces the coordinator to pick, and a half-verified remote entry next to a local one would let it fall back silently.

### Decision 2: One gate decides the mode

`factory/scripts/worker-dispatch.ts` (new) exports:
- `resolveWorkerDispatch(input: { runtime: RuntimeManifest; sandbox: SandboxCheck }): WorkerDispatchDecision`. It is pure.
- `WorkerDispatchDecision = { ok: true; mode: "container-sandbox" | "local-worktree" | "remote-worker"; hostDispatch: boolean; invocation?: string; adapter?: string; reasons: string[] } | { ok: false; kind: "capability" | "sandbox"; mode?: "remote-worker"; reasons: string[]; remedy: string }`.

A declaration can never raise trust, the same rule `mutation.guard` and `profile` follow. A hand-written manifest, an overlay, or an adapter file can claim a reconciliation adapter, and none of them can make it verified. An adapter is **verified** only when its id is in `VERIFIED_RECONCILIATION_ADAPTERS`, a `ReadonlySet<string>` exported by `worker-dispatch.ts`. A reconciliation adapter that ships in this pack adds its id there in the same change that adds its own tests. The set is empty today, because distributed journal reconciliation is out of scope, so the shipped gate refuses every remote declaration. `resolveWorkerDispatch` takes an optional `verifiedAdapters` input, defaulting to that set, so a test can prove the selected path with a fake adapter id without a shipped adapter.

The decision order is fixed:
1. `worker.dispatch` available with `dispatch: "remote-worker"`. When `reconciliation.adapter` is in the verified set the decision is `ok` with mode `remote-worker`, `hostDispatch: false`, the adapter, and the capability invocation. Otherwise it is `ok: false`, kind `capability`, mode `remote-worker`, and the message says that remote-worker dispatch has no verified remote reconciliation adapter (naming the declared adapter, or that none is declared) and that the fan-out stops instead of running serially, locally, or in a sandbox. The sandbox is not consulted, so a remote declaration is never overridden by a local sandbox.
2. Sandbox state `unusable`: `ok: false`, kind `sandbox`, the sandbox reasons. This is the existing "never fall back to plain worktrees when a sandbox was confirmed" rule.
3. Sandbox state `ready`: mode `container-sandbox`, `hostDispatch: false`. A confirmed sandbox wins over a `local-worktree` declaration, so a CLI host with a sandbox is unchanged.
4. Sandbox state `not-configured` and `worker.dispatch` available with `dispatch: "local-worktree"`: mode `local-worktree`, `hostDispatch: true`, with the capability invocation.
5. Sandbox state `not-configured` and `agent.dispatch` available: mode `local-worktree`, `hostDispatch: false`. This is today's plain-worktree path.
6. Otherwise `ok: false`, kind `capability`, naming `worker.dispatch` and `agent.dispatch` and a remedy in the existing style.

The decision's `invocation` is the descriptor's `invocation` string copied verbatim. It is an opaque host reference, like the `agent.dispatch` invocation: the pack never parses or executes it, and the coordinator hands it to the host to start a worker. It follows the `agent.dispatch` contract for a worker: the coordinator runs the command `/delivery auto <KEY>` with the worktree as cwd and the same environment (`DELIVERY_STATE_ROOT`, `DELIVERY_WORKER_JOURNAL`, `DELIVERY_LEVEL`). A `remote-worker` selection hands the worktree, journal, and close steps to the verified adapter, whose contract ships with that adapter. The gate itself cannot reconcile remote journals; it only refuses to continue without an adapter that can.

The command is `worker-dispatch.ts check <repoRoot> [<runtime-manifest.json>]`. The manifest path defaults through `defaultRuntimeManifestPath`. Every decision, ok or not, prints as one JSON object on stdout. Exit codes: `0` ok, `3` capability refusal, `1` sandbox unusable, `2` usage. An unreadable or invalid manifest, or a repository root that `checkSandbox` cannot resolve, prints one plain message on stderr, prints nothing on stdout, and exits `1`. The gate's exit `3` is its own: it is unrelated to `sandbox-run.ts check`, where `3` means no sandbox was confirmed.

The refusal text is fixed by two exported string constants in `worker-dispatch.ts`, `REMOTE_UNVERIFIED_MESSAGE` and `NO_DISPATCH_MESSAGE`, so tests and docs match it exactly. `REMOTE_UNVERIFIED_MESSAGE` is `remote-worker dispatch has no verified remote reconciliation adapter; the fan-out stops and does not fall back to serial or local execution`. `NO_DISPATCH_MESSAGE` is `no worker dispatch capability: the manifest advertises neither worker.dispatch nor agent.dispatch`. When an adapter id is declared, `reasons[0]` is the constant followed by `; adapter <id> is unverified`. `reasons[0]` of the remote refusal contains `remote-worker dispatch has no verified remote reconciliation adapter` and `does not fall back to serial or local execution`, and names the declared adapter id as unverified when one is declared. The missing-capability refusal contains `no worker dispatch capability` and names both `worker.dispatch` and `agent.dispatch`. `remedy` holds one sentence that names the manifest field to fix. The sandbox state comes from `checkSandbox(repoRoot)` in `sandbox-run.ts`, which tests replace with the same fake host the sandbox tests use.

### Decision 3: Host-dispatch briefs add two checked fields

`factory/scripts/brief-lint.ts` accepts two new optional fields, `WORKTREE` and `JOURNAL`, so their lines never fall into CONTEXT. `lintBrief(text, options?: { hostDispatch?: boolean })` keeps its default behaviour. With `hostDispatch: true` it also requires:
- `WORKTREE`: one absolute path, already normalized (`path.posix.normalize(value) === value`, so no `.` or `..` segment, doubled slash, or trailing slash). The value is the rest of the line, trimmed, and may contain spaces, because the default state root sits inside the repository path. It must not contain a control character.
- `JOURNAL`: one absolute, normalized path in the same form that ends in `/workers/<run-id>/<KEY>.md`, where `<run-id>` matches the run id pattern `^[A-Za-z0-9][A-Za-z0-9-]{0,63}$` that `sandbox-run.ts` uses, and `<KEY>` is the first word of the `KEY` field. This is the same location `DELIVERY_WORKER_JOURNAL` names in `auto-fan-out.md`, so the lint proves the worker cannot be pointed at the shared ledger or at another key's journal.

Each field is one line, and a second `WORKTREE` or `JOURNAL` line is an issue (`duplicate WORKTREE`). The first word of the `KEY` field is the text before the first whitespace, so in `DSK-8 - title` it is `DSK-8`, whichever separator the title uses. Field lines inside a fenced block are ignored, as for every other field. The two names are added to the field pattern only so their lines never fall into CONTEXT.

The suffix check alone cannot know the coordinator's state root, so the command takes two optional pins the fan-out always passes:
- `--workers-dir <abs-dir>`: `JOURNAL` must equal `<abs-dir>/<KEY>.md` exactly. This is the folder `worker-watch.ts` reads, so a journal elsewhere, or under another run, fails.
- `--repo-root <abs-dir>`: `WORKTREE` must not equal it, because a worker never runs in the primary checkout.

`lintBrief(text, { hostDispatch, workersDir, repoRoot })` takes the same three options. Without a pin the shape rules still apply. A pin without `--host-dispatch` is a usage error (exit 2).

The command line is `brief-lint.ts check <brief.md> [--host-dispatch [--workers-dir <abs-dir>] [--repo-root <abs-dir>]]`. Any other extra argument is a usage error (exit 2).

### Decision 3a: The adapter contract passes the entry through

`adapter-contract.ts` adds `OPTIONAL_ADAPTER_CAPABILITY_IDS = ["worker.dispatch"]`. `validateAdapterManifest` accepts that id but does not require it, so `ADAPTER_CAPABILITY_IDS` and the "missing capability" errors stay as they are. An adapter entry spells it `{ "id": "worker.dispatch", "available": true, "mode": "native", "dispatch": "local-worktree" }`, with an optional `"reconciliation": { "adapter": "<id>" }` on a `remote-worker` entry, and the existing mode mapping and default invocation `adapter:<name>:worker.dispatch` apply. For `worker.dispatch` the adapter `mode` must be `native` or `provider` when the entry is available, and the generated runtime `mode` maps as it does for every capability. Validation mirrors the manifest refinement exactly, so a generated manifest always parses: it rejects an unknown `dispatch` value, an available entry with no `dispatch`, a `reconciliation` on a non-remote entry or with an invalid or missing `adapter`, either field on an entry that is not available, and either field on another capability. `adapterRuntimeManifest` copies both fields into the generated manifest only for an available entry.

A reinstall regenerates `runtime-manifest.json` from the default manifest and the adapter file, and keeps only the `profile` declaration. A host therefore declares `worker.dispatch` in its adapter file, and `docs/reference.md` says that a hand edit to the installed manifest does not survive a reinstall.

### Decision 4: Same-VM reconciliation reuses the existing checks

No code changes `worker-watch.ts`, `idle-reconcile.ts`, or `worktree-close.ts`. A host-managed same-VM worker writes the same journal file in the same kind of worktree, so those checks apply as they are. The reconciliation proof is a test that builds a wave of real worktrees and journals and runs the gate, the lint, the watch, and the close helpers over it.

### Decision 5: Fan-out documents the gate

`auto-fan-out.md` step 3 starts with the gate and keeps its existing `scripts/sandbox-run.ts" check <repoRoot>` text, because the contract suites pin it, and the sandbox paragraph still describes the sandbox command's own exits (`3` there means no sandbox). The new text says plainly that the gate's exit codes are separate from the sandbox command's. Exit 3 of the gate stops the fan-out once with the printed message. Exit 1 stops it with the sandbox reasons. For exit 0, `container-sandbox` follows the existing sandbox text, `local-worktree` follows the existing plain-worktree text (and with `hostDispatch` starts each worker through the `worker.dispatch` invocation and lints each brief with `--host-dispatch`), and `remote-worker` hands worktree, journal, and close handling to the named verified adapter. `fan-out-brief.md` lists the two fields. `docs/reference.md` documents the capability in its "Runtime capabilities" section, lists the optional capability beside the core list, and gets a short "Worker dispatch" subsection placed directly after "Runtime capabilities" and before "Forge command", with the gate command, its exit codes, the verified-adapter rule, and `--host-dispatch`. The text names no host product, so `generic-boundary.test.ts` and the skill size ceilings hold.

## Test seams

The seams are the highest stable public interfaces that prove each criterion, and nothing wider.

| Seam | Catches | Misses |
|------|---------|--------|
| `resolveWorkerDispatch` with parsed manifests and sandbox check values | The full decision table, including legacy manifests and the remote fail-closed message | Real container engines and real worker processes |
| `worker-dispatch.ts check` run as a process on a temp repository with a manifest file | Exit codes, JSON shape, and default manifest resolution | A real `docker` or `podman`, which only the not-configured and unusable states avoid |
| `RuntimeManifest` parse and `adapterRuntimeManifest` | Field placement rules, legacy manifests still parsing, adapter pass-through | Nothing about dispatch itself |
| `lintBrief` and `brief-lint.ts check` | Required fields, path shape, journal contract, unchanged default mode | Whether the worker honours the contract at runtime |
| A wave test over `resolveWorkerDispatch`, `lintBrief`, `watchWorkers`, `decideIdle`, and `closeWorktree` on real git worktrees | Acceptance 1: the gate accepts the host path and the existing checks reconcile it | A real concurrent agent runtime |
| The workflow contract test over `auto-fan-out.md` and `fan-out-brief.md` | The docs name the gate, the exit meanings, and the new fields | Whether a model follows them |

The wave test builds its fixtures the way `worktree-close.test.ts` does: a bare remote, a primary clone, and linked worktrees created with `git worktree add --detach`, where pushing a branch to the remote makes a worktree's last commit count as on a remote branch. Journals are Markdown files named `<KEY>.md` whose last line sets the status, aged with `utimesSync` against a fixed `now`. The idle worker's open change is a literal `ForgeFindResult` with one open change whose head sha appears in its journal.

Test files: `factory/scripts/worker-dispatch.test.ts` (new) holds the decision table, the process-level gate tests, and the wave test. `factory/scripts/brief-lint.test.ts` and `factory/scripts/adapter-contract.test.ts` gain the lint and adapter scenarios, and the manifest declaration scenarios live in `worker-dispatch.test.ts` beside the gate they feed. `factory/scripts/workflow-contracts.test.ts` gains the documentation scenario.

The existing `sandbox-run`, `worker-watch`, `worktree-close`, `idle-reconcile`, `brief-lint`, `runtime-manifest`, and adapter suites stay unchanged and are the proof for acceptance 3, together with new tests that pin the legacy decision rows.

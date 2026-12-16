# Extending

## Host adapter

Add `adapters/<name>/` with:

- `adapter.json` — capability overlay for the host
- `setup.sh` — install-time work (hooks, evidence file)
- `README.md` — how to invoke it
- optional `skill-overlay.md`
- optional `rollback.sh`: restores any host file that `setup.sh` changed outside
  the skills folder. The installer runs it when an install fails after setup,
  before it restores the previous skills folder. If it fails, the installer keeps
  its saved copies and prints their folder.

The installer exports `DELIVERY_PRIOR_RUNTIME_MANIFEST` to `setup.sh` when it
replaced an install that had a runtime manifest. When the adapter ships
`rollback.sh`, the installer also exports `DELIVERY_INSTALL_SCRATCH` (an empty
folder for saved copies) to the installer process, so adapter `setup.sh`,
`rollback.sh`, and any provider `setup.sh` scripts can read it.

Host adapters declare their runtime profile (`read-only` or `full-lifecycle`)
and capabilities in `adapter.json` (and overlay them during `setup.sh` when
runtime probes apply):

- Mutation may be marked `enforced` (and profile `full-lifecycle`) only after
  setup verifies a real denial hook. Static adapter JSON is not enough. A host
  without a verified denial hook stays on the `read-only` profile and emits a
  handoff brief when a mutating stage is requested.
- Parallel worker dispatch uses the `worker.dispatch` capability (`mode`:
  `local-worktree` for host-managed same-VM git worktrees, or `remote-worker`
  which fails closed unless a verified remote reconciliation adapter is
  registered).

Generic skills and `factory/RUNTIME.md` must not name the host. See
[`CONTRIBUTING.md`](../CONTRIBUTING.md).

## Provider

Add `providers/<name>/` with `provider.json`:

```json
{
  "name": "<name>",
  "version": 1,
  "kind": "forge",
  "capabilities": ["forge.change", "review.publish"],
  "tools": ["<executable>"]
}
```

`kind` is `forge`, `tracker`, or `spec-tool`. Executables take one operation
argument and a version-1 JSON envelope on stdin, write JSON on stdout, and
must not invoke a shell or put secrets on argv. A tracker envelope carries
`settings` when the repository recorded any with
`delivery-init.ts --setting key=value`; settings are plain configuration, never
credentials.

Forge operations: `find`, `read`, `pipeline`, `files`, `diff`, `commits`, `discussions`,
`anchors`, `approvals`, `create`, `set-draft`, `note`, `reply`, `land`, `failures`, `retry`.
Tracker operations: `list`, `read`, `create`, `link`, `note`. Merge, close, status, and delete
stay human-owned. An adapter implements `land` as a squash merge guarded by the
exact head commit; the forge provider runs the land gate before calling it.
`failures` returns the failed jobs of the newest pipeline at the head, each
with its forge failure reason, how many times it has run, and the end of its
log. `retry` takes either `jobIds` or `mergeTrain: true`, checks the head
first, and reruns exactly what it was given; the forge provider decides
whether to retry before calling it. An adapter may leave both out, and a run
that needs them then stops for the operator.

Session-tool aliases live in `factory/scripts/mcp-catalogues.ts`. Add tool
names there when a host integration uses a new identifier for the same
portable operation. Do not map merge, close, approve, delete, thread
resolution, or status-transition tools.

## Readiness mapping today

`factory/scripts/provider-contract.ts` only overlays GitHub, GitLab, and Jira
executables. A third-party provider can still be invoked if you wire
`tracker.item` or `forge.change` yourself, but doctor and install overlay
will report “no portable readiness probe” until that mapping exists. Open a
change that adds the name to the contract; do not special-case it in generic
skills.

## Work-item selection

Custom tracker ids are lowercase. The operator still confirms them with
`/delivery init`. See [`factory/WORK-ITEMS.md`](../factory/WORK-ITEMS.md).

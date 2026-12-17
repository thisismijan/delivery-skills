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

Add `providers/<name>/` with a declarative `provider.json` (version 2):

```json
{
  "name": "<name>",
  "displayName": "<Display Name>",
  "version": 2,
  "kind": "tracker",
  "capabilities": ["tracker.item"],
  "executables": {
    "tracker.item": "<executable>"
  },
  "credentials": {
    "anyOf": [
      { "env": ["ACME_API_KEY"] },
      { "fileEnv": "ACME_TOKEN_FILE" },
      { "homeFile": "acme-token" }
    ]
  },
  "requiredSettings": ["workspace"],
  "optionalSettings": ["project"],
  "mcpAliases": {
    "servers": ["acme"],
    "forbidden": ["delete_issue", "archive_issue"],
    "operations": {
      "read": { "tools": ["get_issue"], "arguments": { "id": "{{ref}}" } }
    }
  }
}
```

`kind` is `forge`, `tracker`, `spec-tool`, or `observability`.

- `executables` maps each advertised capability (`forge.change`,
  `review.publish`, `tracker.item`) to a safe executable filename (no paths or
  `..` traversal; malformed manifests fail closed before any overlay is
  written).
- `credentials` declares presence probes using `allOf` (every group/clause must
  hold) and/or `anyOf` (at least one clause must hold). Each clause supports
  `env` (list of non-empty env vars), `fileEnv` (env var holding an existing
  token file path), `homeFile` (relative token file under `$HOME`), and
  `cliAuth` (`gh` or `glab`), plus an optional non-secret `remedy`. Doctor and
  the installer check presence only and never print secret values.
- `requiredSettings` (and optional `mcpRequiredSettings` / `optionalSettings`)
  name per-repository keys enforced by `/delivery init --setting key=value`.
- `mcpAliases` carries optional declarative session-tool alias metadata.
- Legacy `version: 1` manifests remain supported for backward compatibility.

Executables take one operation argument and a version-1 JSON envelope on stdin,
write JSON on stdout, and must not invoke a shell or put secrets on argv. A
tracker envelope carries `settings` when the repository recorded any with
`delivery-init.ts --setting key=value`; settings are plain configuration, never
credentials.

Forge operations: `find`, `read`, `pipeline`, `files`, `diff`, `commits`, `discussions`,
`anchors`, `approvals`, `create`, `set-draft`, `note`, `reply`, `land`, `failures`, `retry`.
Tracker operations: `list`, `read`, `create`, `link`, `note`, plus optional
board sync operations `statuses` and `transition` (forward-only, never moving
to canceled/closed states). Merge, close, cancel, archive, and delete stay
human-owned. An adapter implements `land` as a squash merge guarded by the
exact head commit; the forge provider runs the land gate before calling it.
`failures` returns the failed jobs of the newest pipeline at the head, each
with its forge failure reason, how many times it has run, and the end of its
log. `retry` takes either `jobIds` or `mergeTrain: true`, checks the head
first, and reruns exactly what it was given; the forge provider decides
whether to retry before calling it. An adapter may leave both out, and a run
that needs them then stops for the operator.

Session-tool aliases live in `factory/scripts/mcp-catalogues.ts` (and can also
be documented in `mcpAliases`). Add tool names there when a host integration
uses a new identifier for the same portable operation. Do not map merge, close,
cancel, archive, approve, delete, thread resolution, or unrestricted
status-transition tools.

## Declarative readiness and third-party overlays

`install.sh --provider <name>` validates `providers/<name>/provider.json`
through `factory/scripts/provider-contract.ts`, persists the sanitized manifest
into `_factory/providers/<name>.json`, runs `setup.sh`, and overlays the
capability into `_factory/runtime-manifest.json`. `doctor.ts` and
`work-item-config.ts` read executables, credential probes, display names, and
required settings directly from `_factory/providers/<name>.json`, so third-party
providers plug in with zero edits to core factory scripts. Do not special-case
provider names in generic skills.

## Work-item selection

Custom tracker ids are lowercase. The operator still confirms them with
`/delivery init`. See [`factory/WORK-ITEMS.md`](../factory/WORK-ITEMS.md).

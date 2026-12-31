# Provider transport and inventory

Read this reference when calling forge or work-item provider scripts, recording host tool inventories, or checking allowed provider operations.

## Forge and work-item commands

Change inspection and review publication use one command:

```
bun "$FACTORY_ROOT/scripts/forge-provider.ts" <operation> \
  [<repoRoot> "$FACTORY_ROOT/runtime-manifest.json"] <input.json>
```

Before that subprocess, plan the transport:

```
bun "$FACTORY_ROOT/scripts/forge-provider.ts" plan <operation> \
  [<repoRoot> "$FACTORY_ROOT/runtime-manifest.json"] <input.json>
```

Omit `<repoRoot>` and `"$FACTORY_ROOT/runtime-manifest.json"` when running inside the target git repository with `FACTORY_ROOT` set; both paths resolve automatically (falling back to `DELIVERY_FACTORY_ROOT` or the script root). Pass both positional arguments when `cwd` differs from the target repository.

If the plan names `transport: "mcp"`, call only the returned host tool with the returned arguments, write the raw JSON, then normalize:

```
bun "$FACTORY_ROOT/scripts/forge-provider.ts" normalize <operation> \
  <provider> <raw.json> [input.json]
```

Work items use the same plan/normalize pair on `scripts/work-item-provider.ts`, including the original input file when normalizing a mutation. A create, link, or note returns a receipt; read the affected item afterwards when later decisions need its current fields or dependencies. Never call a host tool that the plan did not name. Never call a tool that merges, closes, approves, deletes, resolves threads, or transitions work-item status.

## Host tool inventory

Host tools are recorded in `.delivery/runtime/mcp-inventory.<host>.json` (or legacy `.delivery/runtime/mcp-inventory.json` when no host adapter is set) with `scripts/mcp-inventory.ts`. The active host id comes from `--host`, `DELIVERY_HOST`, or `runtime-manifest.json`'s `adapter` field. Doctor always records them.

At the start of a run, first run:

```
bun "$FACTORY_ROOT/scripts/mcp-inventory.ts" fresh "<repoRoot>"
```

Exit 0 means the recorded inventory is recent: reuse it and do not list the host's tools again. Otherwise record them. A cache written by a different host is treated as absent and never reused. When a planned host tool turns out to be missing or unauthenticated, record the inventory again and plan again.

## Head revision binding and operations

After a normalized `read`, include its exact full head revision as `headRevision` in every `files`, `diff`, `commits`, `discussions`, and `anchors` input. Session-tool evidence without that binding is refused instead of being labelled with a placeholder.

Operations are `find`, `read`, `pipeline`, `files`, `diff`, `commits`, `discussions`, `anchors`, `approvals`, `create`, `set-draft`, `note`, `reply`, `land`, `failures`, `retry`, and `resolve-thread`. Inputs are JSON files. `note` and `reply` name a body file under the target repository's `.review/` directory; the command checks that path before any adapter. Mutations require `"approved": true`. A dry-run uses `"dryRun": true` and must not set `"approved": true`.

The interface does not expose merge, close, delete, approve, or thread resolution; humans own those actions. The one exception is `land`: inside a continuous auto run it squash-merges a change only after its own gate holds (see `skills/delivery/workflows/auto.md`). It runs only through the executable adapter, never through session tools. `retry` is gated the same way: it reruns a failed pipeline once, only when every failed job is known infrastructure and the run contract allows it (see `skills/delivery/workflows/pipeline-monitoring.md`). `failures` reads the failed jobs it decides from. `resolve-thread` is gated the same way and only for a run contract with `autonomy: "permissive"`: it resolves a review thread once the fix or answer and later review passes hold at one head (see `skills/delivery/reference/permissive-autonomy.md`); strict runs leave every thread to a person.

`forge.change` and `review.publish` must advertise the same provider. A missing, mismatched, or failed capability is a terminal stop with a configuration remedy. Session tools may satisfy those capabilities when the recorded inventory maps every required operation.

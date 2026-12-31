# Factory runtime

This `factory/` directory is the portable delivery runtime: the `delivery` CLI,
gate scripts, subagent prompts, and capability specs. `./install.sh` copies it
beside the skills as `_factory/` and installs the `delivery` shim into
`${DELIVERY_BIN_DIR:-$HOME/.local/bin}`. Read this file once per run.

## CLI and FACTORY_ROOT

Prefer the installed `delivery` CLI from any target repository (`delivery doctor`,
`delivery init`, `delivery status`, `delivery sessions`, `delivery monitor`,
`delivery mcp`, `delivery step <stage>`, `delivery upgrade`, `delivery version`).
It resolves its installed `_factory` root automatically without `FACTORY_ROOT`,
honoring `DELIVERY_FACTORY_ROOT` when explicitly set. `delivery mcp` (or
`scripts/delivery-mcp.ts`) is an optional local stdio JSON-RPC tool transport
exposing curated deterministic factory operations alongside direct CLI scripts,
enforcing the same mutation guard, note-jail, and human-owned boundaries.

When invoking individual scripts directly (or when `delivery` is not on `PATH`),
resolve `FACTORY_ROOT` from the first existing location and export it once:

1. `$DELIVERY_FACTORY_ROOT` (containing `scripts/find-change.ts`).
2. `../_factory` next to the skill's real `SKILL.md` path (installed layout).
3. `../../factory` from that real skill directory (checkout layout).
4. `$FACTORY_ROOT` if already exported and valid.

If none fits, stop and tell the operator to run `./install.sh --skills-dir <path>`.

```bash
export FACTORY_ROOT='<resolved>'
```

## Prerequisites

The runtime needs a writable target repository (`.delivery/`, `.review/`),
subprocess execution, and an enforceable mutation boundary before mutating
stages (read-only stages run without it). Forge, tracker, and review-publication
capabilities are checked when a stage reaches them; a missing capability stops
with that gap and a fix. Never invent an unexposed tool.

Every install writes `runtime-manifest.json` (with optional `adapter` host id).
Setup checks it with `delivery doctor` (`scripts/doctor.ts`) and `delivery init`
(`scripts/delivery-init.ts`, `scripts/work-item-config.ts`); init never infers a
provider from remotes or credentials. `SDLC-CONSTITUTION.md` is required on
every run (`scripts/sdlc-constitution.ts`). After plan approval, mutating stages
verify `.delivery/runs/<id>.run-contract.json` via `delivery step <stage>`
(fallback: `bun "$FACTORY_ROOT/scripts/step-gate.ts" <stage>`).

## Running factory scripts

Learn a provider command's inputs with `bun "$FACTORY_ROOT/scripts/<command>.ts" --help`.
Never read a script's source to learn how to call it. Run test gates with
`test-gate.ts ... --out <report.json>`. Run lint, typecheck, and noisy commands
with `bun "$FACTORY_ROOT/scripts/quiet-run.ts" <log-file> -- <command> [args...]`;
when that summary is not enough, read the log by line range rather than running
the command again.

## Dispatching subagents

Load `$FACTORY_ROOT/agents/<name>.md` and pass it to `agent.dispatch` with the
resolved live model; never invent a substitute prompt. When the host provides a
subagent of that exact name, dispatch that subagent rather than a generic one
carrying the prompt, so the host enforces the permissions it declares. Record
dispatches with `delivery sessions start|finish` (or `scripts/sessions.ts`),
passing measured host usage when available and never estimating tokens.

For continuous-delivery waves, `agent.dispatch` must support isolated mutating
workers with explicit cwd and `DELIVERY_WORKER_JOURNAL`; workers write only
their journal while the parent coordinator owns the run ledger. A runtime
without this isolation stops with worktree commands rather than running an
independent wave sequentially.

## Providers

Native wrappers live in optional adapters or providers; generic skills never
call them. Change inspection and review publication run through:

```
bun "$FACTORY_ROOT/scripts/forge-provider.ts" <operation> \
  [<repoRoot> "$FACTORY_ROOT/runtime-manifest.json"] <input.json>
```

Plan first with `bun "$FACTORY_ROOT/scripts/forge-provider.ts" plan <operation> ...`;
when a plan returns `transport: "mcp"`, call only the named host tool, write raw
JSON, then run `bun "$FACTORY_ROOT/scripts/forge-provider.ts" normalize <operation> <provider> <raw.json> [input.json]`.
Work items use the same pair on `scripts/work-item-provider.ts`.

At run start, run `bun "$FACTORY_ROOT/scripts/mcp-inventory.ts" fresh "<repoRoot>"`.
Exit 0 means the recorded inventory is recent: reuse it. Otherwise record host
tools; if a planned host tool turns out to be missing or unauthenticated, record
the inventory again and plan again.

Operations: `find`, `read`, `pipeline`, `files`, `diff`, `commits`,
`discussions`, `anchors`, `approvals`, `create`, `set-draft`, `note`, `reply`,
`land`, `failures`, `retry`, `resolve-thread`, `recent-merged`,
`branch-protection`. `land` uses the executable adapter, never through session tools. For `headRevision` &
transport rules, read `$FACTORY_ROOT/reference/provider-transport.md`.
When a stage fans out review lenses, read `$FACTORY_ROOT/reference/review-fanout.md` first.

## Text for people

All human-facing text follows `reference/ste100.md`. Run
`bun "$FACTORY_ROOT/scripts/ste-check.ts" <file>` before posting a `note`,
`reply`, or change description, rewriting until exit 0.

## Runtime model inventory

The host runtime is the source of truth for available models. At run start:

1. Read the exact model identifiers advertised by the runtime; never probe or
   invent identifiers.
2. Write `<target repo>/.delivery/routing/model-inventory.<host>.json`
   (fallback `.delivery/routing/model-inventory.json`) with
   `{"version":1,"recordedAt":"<ISO time>","models":["<exact id>", "..."]}`.
3. Resolve required tiers through `delivery step <stage>` (or
   `bun "$FACTORY_ROOT/scripts/model-catalogue.ts" resolve <tier> <inventory>`)
   and dispatch the returned exact identifier over static `model:` fallbacks. A
   missing required tier is a terminal stop.
4. Unpromoted `fast` candidates are `evaluation-only`. Never dispatch one in
   live delivery. To evaluate, register, or promote a fast model, score a
   mechanical edit, or record routing evidence, read
   `$FACTORY_ROOT/reference/model-evaluation.md`.

Shadow profiling (`routingProfiling` in `scripts/config.ts`) defaults to `off`
and runs only when `ROUTING_PROFILING=always`.

## Where behaviour changes belong

Change behaviour in this runtime and install via `./install.sh --skills-dir <path>`.
Never load two factories in one session.

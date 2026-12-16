# Design: Discover and verify plugin, store, and desktop targets in multi-host sync

## Context

`adapters/sync-hosts.sh` takes `<adapter>:<skills-dir>` targets, runs `install.sh` for each, and then `verify_target` checks the adapter in `runtime-manifest.json`, the constitution hash and `SDLC-CONSTITUTION.md` digest against the checkout, and the mutation guard through `mutationGuardDoctorCheck`. With no `--target` it discovers only the CLI directories. Three other installs use a different layout or install path:

- the local plugin keeps the skills in `<plugin>/skills` and adds `agents/` and `.cursor-plugin/plugin.json` through `factory/scripts/cursor-plugin.ts build`;
- the cloud agent store may refuse folder renames and symbolic links, so it is installed into a temporary folder, copied in place with `factory/scripts/store-sync.ts`, and its hook is then set up against the store's `_factory`;
- a desktop skills directory is an ordinary skills directory whose host the operator configures.

## Goals / Non-Goals

**Goals:**
- Discover those targets without flags, list them in dry-run, update them from one checkout, and verify every one.
- Never install into a directory that does not already hold an installed runtime manifest.

**Non-Goals:**
- A new host adapter (DSK-6), a change to the generic installer, or bootstrapping a fresh install.
- Changing explicit `--target` behaviour. An explicit target is always a plain skills directory.

## Decisions

### Decision 1: Targets gain a kind, and discovery stays in `sync-hosts.sh`

Each target carries a kind: `skills` (explicit targets and the existing CLI discovery, unchanged), `plugin`, `store`, or `desktop`. A desktop target installs and verifies exactly like `skills`, so its kind only labels the output. Discovery adds a target only when `<skills-dir>/_factory/runtime-manifest.json` is a file:

| Kind | Skills directory | Adapter |
|------|------------------|---------|
| `plugin` | `${CURSOR_PLUGIN_DIR:-$HOME/.cursor/plugins/local/delivery}/skills` | `cursor`, and the manifest must not record another adapter |
| `store` | `${CURSOR_AGENT_STORE:-/cursor/stores/user/skills}`, and the directory must be writable | `cursor`, and the manifest must not record another adapter |
| `desktop` | `$DELIVERY_DESKTOP_SKILLS_DIR` | the `adapter` the manifest records, which must name an adapter in the adapters directory |

The manifest rule applies to every discovered target, including the ones named by `CURSOR_SKILLS_DIR`, `CLAUDE_SKILLS_DIR`, and `CODEX_SKILLS_DIR`: ticket criterion 3 is stated for any directory sync finds without explicit targets, so an environment variable no longer bootstraps a fresh install. An environment variable still shadows its default directory, as today: when it is set but its directory has no manifest, that host is skipped and the default is not tried. An explicit `--target` is still the way to install into a new directory.

Adapter checks follow what each rule knows:

- `plugin` and `store` expect `cursor`. A manifest that records another adapter is skipped with the reason `manifest adapter is <name>, expected cursor`. A manifest that records no adapter is accepted: installs made before manifests recorded an adapter have none, their location says they are `cursor` installs, and the reinstall records the adapter.
- `desktop` reads the adapter from the manifest with the same pattern `manifest_has_adapter` uses (the first `"adapter": "<name>"` entry). A manifest that is unreadable, is not JSON, or has no such entry is skipped with `no adapter recorded`, and an adapter with no directory in the adapters directory is skipped with `unknown adapter <name>`.
- The CLI rules keep today's checks (the `~/.agents` and `$CODEX_HOME` codex defaults need `adapter` `codex`). A CLI directory whose manifest records a different adapter than its rule assumes is still synced and fails verification, as it does today.

When two rules find the same directory, it is synced once, as the most specific kind. Paths are normalised with the existing rules (made absolute, `//` collapsed, trailing slash removed) before they are compared, and symbolic links are not resolved. Discovery tries `store`, `plugin`, `desktop`, and then the CLI rules in their current order (cursor, claude-code, codex), and the first rule to claim a directory keeps it. This matters for a store, which must not be installed with plain `install.sh` because that renames folders. A store or plugin rule claims a directory as soon as it finds a manifest there, before it judges the directory, so a directory that it rejects (a read-only store, for example) is never installed by a less specific rule. The desktop rule judges first and claims only when it accepts, so a desktop directory with no usable adapter can still be synced by the CLI rule that names the same directory. The losing rule prints `skipped <kind> <dir>: already claimed by <kind>`. Explicit `--target` duplicates still exit 2.

Store writability is `[[ -d <store> && -w <store> ]]`, so discovery and dry-run write nothing, and no probe variable is used because a discovered store already exists. A test for a read-only store cannot run as root, so it skips itself when the user is root.

- **Alternative rejected:** a new `--target plugin:<dir>` syntax. The ticket asks for discovery without target flags, and explicit targets stay plain skills directories.
- **Alternative rejected:** a desktop adapter name in an environment variable. The runtime manifest already records the adapter that installed the directory, so reading it needs no new configuration and works for any adapter.

### Decision 2: Each kind installs through the steps its wrapper uses, not through the wrapper

- `plugin`: `install.sh --skills-dir <plugin>/skills --adapter cursor [--provider ...]`, then `bun factory/scripts/cursor-plugin.ts build <plugin> <plugin>/skills/_factory`. This is what `install-plugin.sh` runs.
- `store`: install into a `mktemp -d` folder with `CURSOR_HOOKS_FILE` pointed inside it, `store-sync.ts <temp>/skills <store>`, then the adapter's `setup.sh` with `DELIVERY_FACTORY_ROOT=<store>/_factory`. This is what `install-store.sh` runs. The temporary folder is removed afterwards.
- `skills` and `desktop`: `install.sh --skills-dir <dir> --adapter <adapter> [--provider ...]`, as today.

The wrappers are not called because they always add `--provider gitlab`, which would overlay GitLab onto a target that records other providers and drift it. Sync keeps passing the providers each target already records, as it does now. The three steps are short and the same scripts do the work, so no install logic is copied.

### Decision 3: Skips are explicit, quiet by default, and fail nothing

A candidate skipped for a missing manifest, a read-only store, a manifest adapter the pack does not know, or a duplicate directory prints one `skipped <kind> <dir>: <reason>` line on stderr. A default path that does not exist and was not set by an environment variable prints nothing, so a host without a plugin or store is not noisy. A skip never changes the exit code. When nothing is discovered, the existing `no configured host targets found` exit 2 still applies.

### Decision 4: Verification and exit codes are the existing ones, applied to every target

All targets, whatever their kind, go through the one existing install loop and `verify_target`. Each kind's install steps run in one function that returns the first failing exit code (the steps are chained with `|| return`, because `set -e` is off inside a function called from an `if`), and the store's temporary folder is removed on every path. A failed step records the target as failed and the loop continues, so one bad target never blocks the rest, and any failure exits 1 with the existing summary. Dry-run prints each target as `[dry-run] <adapter> -> <dir>` for `skills` and `[dry-run] <adapter> (<kind>) -> <dir>` for the others, then its commands, one per line: the `install.sh` command for every kind (the store's one runs with `CURSOR_HOOKS_FILE` set inside `<temporary-folder>`, as the real run does), `bun .../cursor-plugin.ts build <plugin> <dir>/_factory` for a plugin, and for a store the `install.sh` command into `<temporary-folder>/skills`, `bun .../store-sync.ts <temporary-folder>/skills <store>`, and `DELIVERY_FACTORY_ROOT=<store>/_factory bash <adapters>/<adapter>/setup.sh`. The `<temporary-folder>` placeholder is literal because dry-run creates none. The `Targets: N` header counts discovered targets only, never skipped ones. Dry-run exits before any install, setup, or temporary folder.

## Documentation

The implementation task also updates the `usage()` text in `sync-hosts.sh`, the multi-host section of `adapters/README.md`, and the installer section and variable table of `docs/reference.md` with the new kinds, `DELIVERY_DESKTOP_SKILLS_DIR`, and the skip rule. The test for `--help` asserts the new variable is named.

## Test seams

- **Seam A, `adapters/sync-hosts.sh` as a subprocess against temporary `HOME`, plugin, store, desktop, and hook-file paths.** This is the existing public seam of `factory/scripts/sync-hosts.test.ts`. It catches wrong discovery, missing skips, which kind wins a shared directory, a later install step that fails (a store `setup.sh` run against the store is replaced by a failing one in a copy of the adapters directory), a leaked temporary folder, constitution hash drift, missing hooks, a plugin that did not get its agents and plugin manifest, exit codes, and dry-run writes (a before and after listing of every file with its hash). It misses a real host loading the result, which only a live session proves.

The tests use real installs into temporary directories with `DELIVERY_INSTALL_SKIP_BUN=1`. The test runner pins `CURSOR_PLUGIN_DIR`, `CURSOR_AGENT_STORE`, and `DELIVERY_DESKTOP_SKILLS_DIR` to paths inside its temporary root unless a test overrides them, because the store default lies outside `HOME` and a Cloud Agent VM has a real store there.

Plugin drift (`pluginDrift` in `cursor-plugin.ts`) is not added to post-sync verification. The ticket names the adapter manifest, constitution hash, and hooks, and sync rebuilds the plugin right before verifying it.

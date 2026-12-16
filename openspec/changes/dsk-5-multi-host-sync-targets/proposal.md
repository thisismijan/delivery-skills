# Proposal: Discover and verify plugin, store, and desktop targets in multi-host sync

## Why

`adapters/sync-hosts.sh` discovers only standard CLI skill directories when no `--target` is given. An operator who also keeps a local plugin install, a writable cloud agent store, or a desktop skills directory has to remember to sync each one by hand. Those installs drift: their constitution hashes differ from the checkout, their hooks go stale, and stage gating then fails in surprising ways.

## What Changes

- Extend the no-`--target` discovery in `adapters/sync-hosts.sh` with three more target kinds, each found only when it already holds an installed delivery runtime manifest:
  - the local plugin install (`${CURSOR_PLUGIN_DIR:-$HOME/.cursor/plugins/local/delivery}/skills`),
  - the writable cloud agent store (`${CURSOR_AGENT_STORE:-/cursor/stores/user/skills}`),
  - the configured desktop skills directory (`DELIVERY_DESKTOP_SKILLS_DIR`), whose adapter is read from its own runtime manifest.
- Update each discovered target from the same checkout with the install steps its kind needs, and run the existing post-sync verification (adapter manifest, constitution hash and digest, mutation-guard hooks) on every one. Any install or verification failure exits non-zero.
- List every discovered target, with its kind, in `--dry-run` without modifying any file.
- Skip any discovered directory that lacks an installed runtime manifest, including one named by a CLI skills environment variable, and say so on stderr, so sync never installs into an unused path. A directory found by two rules is synced once, as the most specific kind.
- Document the new targets in `adapters/README.md` and `docs/reference.md`.

## Capabilities

### New Capabilities

- `multi-host-sync`: how multi-host sync discovers, lists, updates, and verifies its targets.

### Modified Capabilities

- None.

## Impact

- Updates `adapters/sync-hosts.sh`, `factory/scripts/sync-hosts.test.ts`, `adapters/README.md`, and `docs/reference.md`.
- Reuses `install.sh`, `factory/scripts/cursor-plugin.ts`, `factory/scripts/store-sync.ts`, the adapter `setup.sh`, and the existing `verify_target`. No new dependencies and no new adapter.
- Out of scope: creating host adapters (DSK-6), changing the generic installer's explicit skills directory requirement, and installing into a directory that has no runtime manifest.

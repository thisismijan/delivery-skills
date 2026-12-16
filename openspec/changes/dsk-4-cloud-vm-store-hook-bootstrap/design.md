# Design: Cloud VM store hook detection and bootstrap

## Context

`adapters/cursor/install-store.sh` installs into a temporary folder, copies the result into the mounted store, and then runs `adapters/cursor/setup.sh` with `DELIVERY_FACTORY_ROOT` set to the store `_factory`. That setup writes `.mutation-guard-enforced` inside the store and merges guard entries into the local hook file (`CURSOR_HOOKS_FILE` or `~/.cursor/hooks.json`). The store persists across VMs. The local hook file does not.

`mutationGuardDoctorCheck` already fails closed when the local hook file lacks the guard, but its remedy is "rerun the Cursor adapter", which reinstalls the store.

## Goals / Non-Goals

**Goals:**
- Name the split (store has enforced evidence, local hook file does not verify) and print one exact command that fixes it.
- Create or merge fail-closed entries pointing at the store, preserving unrelated hooks.
- Verify enforcement after the write, and leave the store byte-identical.
- Re-running with a valid hook file changes nothing.

**Non-Goals:**
- Editing VM snapshot images or cloud environment JSON schemas.
- Installing, repairing, or syncing skill files in the store.
- Creating guard evidence. Only a full install, which verified the hook once, may write it.
- Removing guard entries that other installs left in the hook file. Bootstrap only adds or repairs the entry for the given store, and it keeps every other entry.

## Decisions

### Decision 1: One new script that reuses the existing merge and verify functions

`factory/scripts/cursor-store-hook.ts` (new) exports these identifiers:

- `bootstrapStoreHook(options: { factoryRoot: string; hooksPath: string }): Promise<{ status: "created" | "merged" | "unchanged"; hooksPath: string }>`. It throws an `Error` with a plain message when a precondition or a verification fails.
- `storeHookBootstrapCommand(factoryRoot: string, hooksPath?: string): string`. It returns `bun "<factoryRoot>/scripts/cursor-store-hook.ts" bootstrap "<factoryRoot>"` and appends ` --hooks-file "<hooksPath>"` only when `hooksPath` is given.
- `isMountedStoreRoot(factoryRoot: string, env: Record<string, string | undefined>): boolean`. It is true when `path.resolve(factoryRoot)` is strictly inside `path.resolve(env.CURSOR_AGENT_STORE ?? "/cursor/stores/user/skills")`. The test is lexical: `path.relative(store, root)` is non-empty, does not start with `..`, and is not absolute. A trailing slash on the store is harmless, and a sibling folder such as `skills-old` is not inside the store. Symbolic links are not resolved.

The command line is `cursor-store-hook.ts bootstrap <factory-root> [--hooks-file <path>]`. It resolves the hook file from `--hooks-file`, then `CURSOR_HOOKS_FILE`, then `~/.cursor/hooks.json`. Exit codes: `0` for `created`, `merged`, or `unchanged`; `1` for a failed precondition, a malformed hook file, or a failed verification; `2` for a usage error.

It reuses `mergeCursorMutationHook`, `cursorHooksContainGuard`, and `cursorHookCommand` from `factory/scripts/cursor-settings.ts`, so entry shape and verification stay identical to the install path.

- **Alternative rejected:** run `cursor-settings.ts`. It rewrites `.mutation-guard-enforced` inside the store and always backs up and rewrites the hook file, so it is neither store-read-only nor a no-op on a second run.

### Decision 2: Preconditions come from the store, never from the bootstrap

Bootstrap refuses (exit 1, no write) unless all of these hold under the factory root: `runtime-manifest.json` parses with `loadRuntimeManifest` and its `capabilities["mutation.guard"]` has `enforcement: "enforced"` and an `invocation` that contains `cursor`; the `.mutation-guard-enforced` evidence file exists; and `scripts/commit-guard.ts` exists. This is the evidence doctor requires for the Cursor guard, so bootstrap cannot turn an unverified store into a ready one. The error message names each missing item. Tests build the manifest with `overlayRuntimeManifest(defaultRuntimeManifest(true), ...)` as `factory/scripts/doctor.test.ts` does.

`install.sh` copies the whole `factory/scripts` folder (without tests) into `_factory/scripts`, so the bootstrap script ships in every store install made after this change, in the same folder as `doctor.ts`. Doctor prints the command only when the script exists under the factory root, so the printed command always exists. A store synced before this change keeps the generic remedy.

### Decision 3: Enforcement is verified twice

Before any write, bootstrap runs `bun "<factoryRoot>/scripts/commit-guard.ts" --protocol cursor` with the stdin payload `{"command":"gh pr merge 1","cwd":".","sandbox":false}`, parses stdout as JSON, and requires `permission` to equal `"deny"`. A guard that fails this probe stops the command before it touches the hook file. After the write, bootstrap re-reads the hook file and requires `cursorHooksContainGuard`. A missing or crashing guard script fails the command, so a store without a working guard never reports ready.

### Decision 4: Idempotent and atomic

Bootstrap computes `mergeCursorMutationHook(current, command)` first. When the merged object is deeply equal to the current object and `cursorHooksContainGuard` is true, the status is `unchanged`: it writes nothing, not even a backup. A hook file that only mentions the guard path in some other command is therefore repaired, because the merge adds the exact entry. Otherwise it merges, copies an existing file to `<hooks>.delivery-backup`, writes a temporary file, and renames it. The install path and the bootstrap share one write helper, `writeCursorHooksFile` in `factory/scripts/cursor-settings.ts`. A malformed hook file (invalid JSON, a version other than 1, or an event that is not an array) exits 1 with the parse or shape message and leaves the file unchanged. After a successful run it prints `Reload Cursor so hooks.json is loaded.` because Cursor reads the hook file only when it loads.

### Decision 5: Doctor detects the split only inside the mounted store

Doctor treats the factory root as a mounted store when it lies under `CURSOR_AGENT_STORE` (default `/cursor/stores/user/skills`), the same variable `install-store.sh` reads. In that case, with `enforcement: "enforced"`, the evidence file present, `scripts/cursor-store-hook.ts` present under the factory root, and no verified local entries, the check stays a Needs setup failure and its detail names the split and the exact command. Every other failure keeps the existing "rerun the Cursor adapter" detail, including a factory root outside the store. For a malformed local hook file, doctor still prints the command, and the command then exits 1 with the reason so the operator can repair the file. The printed command carries `--hooks-file` only when `CURSOR_HOOKS_FILE` is set and not empty, and it quotes any path that holds a shell metacharacter with single quotes. Relative factory roots resolve to absolute paths in the command and in the hook entries, so it targets the same file doctor reads.

## Doctor wiring

`mutationGuardDoctorCheck` in `factory/scripts/doctor.ts` keeps its signature. In its Cursor branch, when the guard is not ready, `guard.enforcement` is `"enforced"`, the evidence file exists, `isMountedStoreRoot` is true, and `scripts/cursor-store-hook.ts` exists under the factory root, it returns `setup("Mutation guard", detail)` where `detail` starts with `mounted store has enforced guard evidence but the local hook file does not verify; run: ` followed by `storeHookBootstrapCommand`. Doctor passes the hook path to the command only when `CURSOR_HOOKS_FILE` is set and not empty. An empty value counts as unset in doctor and in the command line.

## Test seams

- **Seam A, `bootstrapStoreHook` and the `cursor-store-hook.ts` command line against a temporary store and temporary hook file.** Catches wrong merge, lost unrelated hooks, a non-idempotent second run, store writes, and a failed guard probe. Misses nothing about doctor wiring.
- **Seam B, `mutationGuardDoctorCheck` with a temporary store, `CURSOR_AGENT_STORE`, and `CURSOR_HOOKS_FILE`.** This is the existing public doctor seam. It catches the failing detail, the exact command text, and the ready result after bootstrap. It misses the real Cursor loading the hook, which only a live session proves.

Both seams use real files in temporary directories and the real guard script. No fake is needed.

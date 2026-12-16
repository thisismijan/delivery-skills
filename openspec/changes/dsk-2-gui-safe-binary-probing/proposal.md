# Proposal: GUI-safe binary probing and PATH remedies in doctor

## Why

Desktop applications launched from a graphical environment often start with a minimal `PATH` that omits user binary directories such as `~/.bun/bin` and `~/.local/bin`. Readiness diagnosis checks only the inherited `PATH`. It reports a tool as absent when the pinned `bun` runtime or an installed provider tool exists on the machine, and it prints shell-restart hints that do nothing for a desktop application. Operators see false missing-tool errors and cannot tell what to change.

## What Changes

- Add a shared helper, `factory/scripts/binary-probe.ts` (new). It lists common user binary directories, locates a named binary in them when the inherited `PATH` omits it, and detects a GUI-launched host (the inherited `PATH` holds no user-owned binary directory).
- In `factory/scripts/doctor.ts`, when a provider tool is not on `PATH` but exists in a probed directory, report the exact discovered path and a GUI-safe environment remedy instead of "install ... and add its directory to PATH".
- In `factory/scripts/bun-runtime.ts` and the doctor Bun check, when the runtime is missing or unpinned on a GUI-launched host, print the exact install command plus guidance to add the directory to the desktop environment and reload the desktop application. When a pinned `bun` exists off `PATH`, report its exact path.
- Leave every check, detail, and exit status unchanged when the binary is already on `PATH` in a standard CLI shell.

## Capabilities

### New Capabilities

- `gui-safe-binary-probing`: probing of common user binary directories, exact-path reporting with GUI-safe environment remedies, GUI-host formatting of the Bun runtime remedy, and unchanged CLI-shell diagnosis.

### Modified Capabilities

- None.

## Impact

- Adds `factory/scripts/binary-probe.ts` (new) and `factory/scripts/binary-probe.test.ts` (new).
- Updates `factory/scripts/bun-runtime.ts`, `factory/scripts/doctor.ts`, and their colocated tests. Adds a short note to `docs/getting-started.md`.
- Uses only Node standard library modules and Bun built-ins. No new dependency.
- Out of scope: installing binaries, editing shell profile files, and adding forge or work-item providers.

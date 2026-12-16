# Design: GUI-safe binary probing and PATH remedies in doctor

## Context

`runDoctor` in `factory/scripts/doctor.ts` resolves tools through an injectable `which` that reads the inherited `PATH`. `remoteProviderDoctorChecks` reports a provider tool as ready with its path, or as setup with "install X and add its directory to PATH". `bunRuntimeDetail` in `factory/scripts/bun-runtime.ts` formats the Bun setup remedy and ends an unpinned report with "Restart the shell ...". A desktop application started outside an interactive shell has a short `PATH`, so both messages mislead.

## Goals / Non-Goals

**Goals:**
- Find a binary that exists in a common user binary directory when `PATH` omits it, and report its exact path with a remedy a desktop operator can act on.
- On a GUI-launched host, print the exact install command and desktop environment reload guidance for a missing or unpinned `bun`.
- Keep reported checks, details, and exit status identical when the binary is already on `PATH` in a CLI shell.

**Non-Goals:**
- Installing binaries, editing shell profile files, or changing `PATH` for the operator.
- New forge or work-item providers.

## Decisions

### One shared probe helper

`factory/scripts/binary-probe.ts` (new) exports pure functions built on one options object, `ProbeContext = { env, home, which, isExecutable?, versionOf? }`. `which` is the doctor's `(name) => string | null`, `isExecutable` defaults to a regular-file `X_OK` check, and `versionOf(path)` defaults to running `<path> --version` with a 3 second timeout and returns the trimmed version or `null`. The functions are:

- `createBinaryProbe(context)`: returns `BinaryProbe = (name: string) => BinaryLocation`, a closure over `locateBinary`. This is the value passed to `remoteProviderDoctorChecks` and used for the OpenSpec row.
- `pinnedBunOffPath(expectedVersion, context)`: walks the probed directories, calls `versionOf` on each `bun` it finds, and returns `{ path, dir }` for the first one whose version equals the pin, otherwise `null`. It feeds `pinnedOffPath` in the `bunRuntimeDetail` context.

- `userBinaryDirs(env, home)`: ordered list `$DELIVERY_BIN_DIR` (when set), `$BUN_INSTALL/bin` (when set), `~/.bun/bin`, `~/.local/bin`, `~/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, without duplicates. `~/.local/bin` is the default install directory for provider tools, and `DELIVERY_BIN_DIR` overrides it at install time.
- `locateBinary(name, context, extraDirs?)`: tool names are plain file names, and a file counts when it is a regular file with the execute permission bit (`fs.access` with `X_OK`). It returns `on-path` with the `which` result, `off-path` with the first executable file found in a probed directory that is not already on `PATH`, or `absent` with the searched directories. It never executes the binary.
- `isGuiLaunchedHost(env, home, interactive, bunOnPath)`: the user-owned directories are `$DELIVERY_BIN_DIR` (when set), the Bun install directory, `~/.local/bin`, and `~/bin`. The Bun install directory is `$BUN_INSTALL/bin` when `BUN_INSTALL` is set, otherwise `~/.bun/bin`. System directories such as `/usr/local/bin` never count. `PATH` entries are normalised before comparison, and relative or empty directories are never used. When the `PATH` holds none of the user-owned directories, the host is GUI-launched unless an interactive terminal resolves `bun` on `PATH`, which is a CLI shell. When the `PATH` holds a user-owned directory, the host is GUI-launched only if the process has no interactive terminal, `bun` does not resolve on `PATH`, and the `PATH` omits the Bun install directory. A non-interactive CLI host where `bun` resolves keeps its existing text.
- `pathRemedy(dir)`: the GUI-safe environment remedy for a discovered directory. It names the exact directory, tells the operator to add it to the `PATH` of the desktop session environment, and to fully quit and reopen the desktop application so it reloads that environment. A shell restart is not offered as the fix.

### Where the probe is used

- `remoteProviderDoctorChecks` gains an optional fifth parameter `probe?: BinaryProbe`. When it is omitted the function behaves exactly as before. `runDoctor` passes the probe. The probe also checks the directory of each capability's recorded `exec:` path, because install time already recorded where the tool lives even when `DELIVERY_BIN_DIR` is not inherited. A tool found off `PATH` becomes a non-required setup row `<tool> - found at <path>, not on PATH. <remedy>`. Provider tools are Bun scripts, so when `bun` is also off `PATH` the remedy names both directories. A tool that is not found anywhere keeps its current text.
- The `OpenSpec CLI` row uses the same probe. Off `PATH` but present, it reports the exact path and remedy. Absent everywhere, it keeps "install OpenSpec before archive".
- `runDoctor` accepts optional `home`, `interactive`, `runningBunPath`, and `versionOf` inputs (defaults: `$HOME` then the OS home, `process.stdout.isTTY`, `process.execPath`, and the real `--version` probe) so tests never touch the real machine. The documented entry point `bun doctor.ts` cannot start when the shell cannot find `bun`. Doctor therefore reports the running interpreter's path when it is not on `PATH`, and `docs/getting-started.md` says to start doctor with the absolute `bun` path in that case.
- `bunRuntimeDetail` gains an optional context argument. Without it the output is byte-identical to today. With a GUI-launched host context:
  - a missing runtime prints the install command plus the reload guidance;
  - an unpinned runtime probes the user binary directories for a `bun` whose `--version` equals the pin. A match is reported with its exact path and the remedy, including a pinned `bun` that an earlier `PATH` entry shadows. No match prints the install command plus the reload guidance;
  - a pinned runtime that is running but not on `PATH` keeps its ready state and adds its exact path and the remedy to the detail.
  `bunRuntimeDetail(expected, found, context?)` keeps its `{ present, exact, detail }` return type and folds every remedy into `detail`. The context carries `guiLaunched`, `installDir`, `runningPath`, `runningOnPath`, and an optional `pinnedOffPath` of `{ path, dir }`. `runDoctor` builds it with helpers from `binary-probe.ts`. The running interpreter is on `PATH` exactly when `which("bun")` resolves, after symbolic links, to the same file as the running interpreter. When `PATH` resolves a different `bun`, the context carries it as `pathBun` and the remedy says to put the running interpreter's directory before that one. The same applies to a pinned `bun` found in a directory that `PATH` already holds, marked `shadowed`. An empty or relative `HOME` is treated as unset.
- Row state when a pinned `bun` is found off `PATH` while the running interpreter is unpinned: the row stays a setup row with `ok: false` and `required: false`, so `fullLifecycleReady` and the verdict text are the same as for any unpinned runtime, and only the detail is more precise.
- A CLI shell keeps "Restart the shell so the pinned bun is first on PATH". Criterion 3 covers the case where `bun` and every tool are present and pinned on `PATH`, where no remedy text exists to change. An interactive terminal where `bun` resolves, and a non-interactive CLI host where `bun` resolves and `PATH` holds a user-owned directory, also keep the shell restart text.

### Exit status

Every new row is non-required, and the Bun row keeps its existing `required` rule. `readOnlyReady` therefore does not change. `fullLifecycleReady` is unchanged because the Bun row `ok` flag keeps its meaning.

### Boundary

The helper, messages, and docs use no host, forge, tracker, or source-framework names. Test fixtures name a provider tool only as data. They name only Bun, OpenSpec, and the generic phrase "desktop application". `generic-boundary.test.ts` and `skill-size-ceilings.json` stay satisfied. No skill file changes.

## Files

- `factory/scripts/binary-probe.ts` (new) and `factory/scripts/binary-probe.test.ts` (new).
- `factory/scripts/bun-runtime.ts`, `factory/scripts/doctor.ts`, and their colocated tests change.
- `docs/getting-started.md` gains a short note.

## Test seams

Highest stable public seams, fewest sufficient:

1. `runDoctor` with an injected `env`, `which`, and `home` and a temporary home directory holding fake executables. It proves criterion 1 (discovery and report) and criterion 3 (unchanged checks and `readOnlyReady`) end to end. It misses message wording details of the Bun formatter, and it cannot prove behaviour of a real desktop launcher.
2. `bunRuntimeDetail` and `formatDoctorReport` as pure formatters. They prove criterion 2 (install command and reload guidance, and unchanged CLI text). They miss integration wiring, which seam 1 covers.
3. `locateBinary` and `isGuiLaunchedHost` unit tests for directory order, de-duplication, and `PATH` shadowing edge cases that seam 1 would only reach indirectly.

Controlled fakes: the filesystem is a real temporary directory, the version probe is a stub function, and `which` is an injected function. No test spawns the real network or touches the real home directory.

## Risks / Trade-offs

- A CLI shell with a short `PATH` and no user directory is classified as GUI-launched when `bun` is also unpinned. The message then names environment reload guidance, which is still accurate advice, so the cost is wording only.
- Probing is bounded: at most seven `stat` calls per tool and at most seven version spawns, each with a short timeout, only in the GUI unpinned case.

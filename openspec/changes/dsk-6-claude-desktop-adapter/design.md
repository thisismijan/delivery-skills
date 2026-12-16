# Design: Claude Desktop host adapter

## Context

An adapter is a runtime integration: `adapter.json` declares portable capabilities, an optional `setup.sh` runs at the end of `install.sh`, and `install.sh` composes the runtime manifest from the adapter declaration plus a `.mutation-guard-enforced` evidence file that only a verified hook writes. `hostProfile(runtime)` (DSK-1) already maps "guard not enforced" to `read-only` and "guard enforced" to `full-lifecycle`, and multi-host sync (DSK-5) already discovers a `desktop` directory from `DELIVERY_DESKTOP_SKILLS_DIR` and reads its adapter from the runtime manifest. The Claude Code adapter is the only Claude adapter, and it bundles three things a desktop user must not need: a daemon restart, a Bun preload added to the settings, and a hard failure when its hook step does not complete.

The missing pieces are an adapter whose setup treats a missing hook file as a supported read-only install, a readiness check for that adapter's live hook file, and a sync verification that accepts the deliberate read-only state.

## Goals / Non-Goals

**Goals:**
- One adapter that installs in both desktop situations with the same command.
- Full-lifecycle enforcement only after the hook is persisted and the installed guard script actually denies a refused command.
- Multi-host sync discovers, reinstalls, and verifies the desktop target in either profile.
- Claude Desktop product names stay in the adapter layer.

**Non-Goals:**
- Changing the Claude Code CLI adapter or its files.
- A custom desktop MCP server or a native desktop application.
- Creating a Code hook file when none exists. The operator's Code settings file is theirs, so a missing file means a read-only install.

## Decisions

### Decision 0: The adapter files

- `adapters/claude-desktop/adapter.json` (new) copies the Claude Code declaration (`process.run`, `agent.dispatch`, and `model.inventory` native; forge, tracker, review, and `usage.read` unavailable) except `mutation.guard`, which is `available: true`, mode `native`, with invocation `adapters/claude-desktop/settings.json`. Static declarations cannot claim enforcement, so the generated manifest is unenforced until evidence exists.
- `adapters/claude-desktop/settings.json` (new) holds the same Bash and MCP `PreToolUse` guard definition as the CLI adapter's file, as the reference for the hook that setup merges.
- `adapters/claude-desktop/install.sh` (new) is the wrapper: it installs into `${DELIVERY_DESKTOP_SKILLS_DIR:-$HOME/.claude/skills}` with `--adapter claude-desktop --provider gitlab` and forwards extra arguments, as every other wrapper does. `DELIVERY_DESKTOP_SKILLS_DIR` is the variable multi-host sync already uses for a desktop directory, so one variable serves both. Tests point the wrapper at temporary directories with `DELIVERY_DESKTOP_SKILLS_DIR`, `CLAUDE_DESKTOP_HOOKS_FILE`, `CLAUDE_DESKTOP_AGENTS_DIR` (default `$HOME/.claude/agents`), and `DELIVERY_BIN_DIR`.
- Native judging subagents are installed only in the hook-file branch, because they only matter for Code sessions that can run mutating stages. A read-only install writes nothing outside the skills directory.
- Stage gating is `bun factory/scripts/stage-gating.ts <stage> <runtime-manifest.json>`. On a read-only host it prints one JSON line with `allowed: false` on standard output, the handoff brief with the resume command on standard error, and exits 1. A read-only stage exits 0.

### Decision 1: Profile is decided at setup time from the hook file, the prior install, and the declaration, and only a verified hook raises it

`adapters/claude-desktop/setup.sh` (new) reads the hook file path from `CLAUDE_DESKTOP_HOOKS_FILE` (default: the `settings.json` file in the `.claude` folder of the home directory, where Claude Desktop Code keeps its hooks). After it moves the install being replaced aside to its backup folder and before it runs the adapter setup, the installer exports `DELIVERY_PRIOR_RUNTIME_MANIFEST`, the path of the runtime manifest inside that backup's factory folder, whenever the file exists, and leaves it unset otherwise; the generic installer names no host. Setup reads the declared profile from the staged runtime manifest in `DELIVERY_FACTORY_ROOT`, where the installer has already carried the declaration forward, and the enforced guard from the prior manifest. Setup decides in this order:

1. **Declared read-only.** When the prior manifest declares `"profile": "read-only"`, the installer carries the declaration forward, so setup merges no hook, removes only a stale agent-summary preload, and exits 0 saying the declaration was kept. This honours the operator's safety switch and keeps the hook file from being edited for a profile that cannot become full-lifecycle.
2. **No hook file** (absent, or a dangling symbolic link). When the prior manifest recorded an enforced guard, setup exits 1 naming the missing path, so a deleted hook file or a differently configured path never silently downgrades an enforced install, and `install.sh` restores the previous directory. Otherwise setup prints one line saying the install is read-only, writes no evidence, and exits 0. To drop back to read-only on purpose, the operator removes the installed `_factory` directory and installs again, which has no prior manifest to protect. The generated manifest keeps `mutation.guard` unenforced, so the profile is `read-only` through the existing classifier. The manifest never declares `profile: read-only` on its own, because the installer copies that declaration forward on every reinstall, which would stop a later reinstall from upgrading.
3. **Hook file present.** Setup resolves a symbolic link to its real file and refuses a file or directory it cannot write (`-w` on both, because the merge writes a temporary file beside the target and renames it). A zero-byte file is treated as empty settings: after the probe passes, setup writes `{}` to it, and if the merge then fails it truncates the file back to zero bytes, so a failed install leaves the original (empty) content. It runs the denial probe, then `bun factory/scripts/claude-settings.ts <file> <factory> <evidence>` without a preload argument, which merges the Bash and MCP `PreToolUse` guard additively, backs the file up, re-reads it, verifies it, and writes the evidence. It then installs the factory's native subagents with `claude-agents.ts`, as the CLI adapter does, so the judging agents stay read-only. Invalid JSON, an unwritable file, a failed probe, or a failed verification exits non-zero, and `install.sh` restores the previous directory, so a failed upgrade never leaves a half-enforced install.

A failure after the merge, in setup or in any later installer step, must also undo the merge, because the installer restores only the skills directory. When an adapter ships `rollback.sh`, the installer creates a scratch folder, exports it as `DELIVERY_INSTALL_SCRATCH`, and runs `rollback.sh` from its failure cleanup before it restores the skills directory. Setup snapshots the resolved hook file (`cp -p`, so the mode survives) and its path into that folder before the preload removal and the merge, and snapshots the native agents folder before it installs the agents. `rollback.sh` writes the hook file back through a temporary file and a rename on the resolved path, so a symbolic link stays a link and an interrupted restore never leaves a truncated file, and it puts the agents folder back without ever running a recursive delete: it removes only top-level files that are not in the saved copy, copies the saved files back, and removes the folder only when it did not exist before and is empty. Setup records the agents folder only after the saved copy is complete, and records nothing for a path that is a file or a link, so a failed snapshot or an unusable path never leads to a deletion. The scratch folder is removed on success and on a clean rollback. When `rollback.sh` fails, the installer keeps the scratch folder and prints its path. Before the merge, and also on a declared read-only install when the hook file is a writable regular file, setup removes the agent-summary preload flag that the command-line adapter writes for the same factory root (`removeClaudeAgentSummaryPreload` in `claude-settings.ts`), because this adapter installs no preload script and a leftover flag would make every `bun` hook command fail.

The denial probe pipes one refused command (a force push) as a `Bash` payload to the installed `commit-guard.ts` and requires a `deny` decision in its output. It runs before the settings file is touched, so a guard script that does not deny leaves the file unchanged.

Alternative rejected: reuse the Claude Code adapter's `setup.sh` through a flag. It would couple the new adapter to the CLI one (daemon note, preload, `CLAUDE_SETTINGS_FILE`) and risk changing a behaviour the ticket rules out of scope.

### Decision 2: Readiness diagnosis checks the live hook file for this adapter

`mutationGuardDoctorCheck` gains a branch for a runtime whose adapter, or whose guard invocation, names this adapter. The adapter declaration pins `mutation.guard` as available with an invocation naming the adapter, so the branch is always reached and the generic fallback (which points at the command-line adapter) never is. The branch reads `CLAUDE_DESKTOP_HOOKS_FILE` the same way setup does and answers, in this order:

1. Manifest enforced, evidence present, and the file carries the guard (`claudeSettingsContainGuard`): ready. The existing classifier then reports `full-lifecycle`.
2. Manifest enforced but the evidence is missing or the file no longer carries the guard, or the file is gone: needs setup, with the rerun-the-adapter remedy. This comes before any "no file" answer, so an enforced install with a deleted file is never reported as a deliberate read-only install. The existing "Host profile" check already explains the read-only-but-enforced mismatch.
3. The runtime manifest declares the read-only profile: a host limitation row that carries the `readOnlyInstall` flag.
4. File present but guard not enforced (the file appeared after a read-only install): needs setup, saying that rerunning the adapter upgrades the host.
5. File absent: a host limitation row that names the read-only install and carries `readOnlyInstall`.

`readOnlyInstall` is an optional field of the check that marks a deliberate read-only state, set only by branches 3 and 5. `agentSummaryDoctorCheck` returns nothing for this adapter because its invocation does not name the CLI adapter, so no preload item appears.

### Decision 3: Multi-host sync accepts the deliberate read-only state and keeps the recorded adapter

`verify_target` in `adapters/sync-hosts.sh` currently fails any target whose guard check is not ok. It now treats a failed guard check as acceptable only when the check carries `readOnlyInstall` and `hostProfile(runtime)` is `read-only`; everything else (including a cursor or CLI target with no hook) fails as before. On success it prints `verified` or `read-only` on standard output, and problems go to standard error as before. The caller captures the two streams separately (standard error into a temporary file that it removes), so the label can never mix with error text, and the report line reads `hooks=verified` or `hooks=read-only`.

The existing desktop rule already finds a directory named by `DELIVERY_DESKTOP_SKILLS_DIR`, reads the adapter from its manifest, and reinstalls it with that adapter. The CLI skills rules, however, always reinstall with the adapter they assume. A desktop install in `$HOME/.claude/skills` with the desktop variable unset would be claimed by the CLI rule and reinstalled as the CLI adapter, which adds the preload and turns it into a CLI install while verification passes against the CLI adapter. So every CLI skills rule (the cursor, claude-code, and codex ones; plugin and store rules keep their own adapter check) now keeps the adapter an installed manifest records when the pack has an adapter of that name, and only falls back to the rule's adapter when the manifest records none or an unknown one. Sync then reinstalls what is installed and never converts one adapter's install into another's. The reinstall runs the same setup, so a hook file that appeared since the last sync upgrades the target before it is verified.

### Decision 4: Generic boundary

All Claude Desktop names live in `adapters/claude-desktop/`, in the adapter-specific doctor branch, in the operator docs (`adapters/README.md`, `docs/reference.md`, `docs/getting-started.md`), and in tests. None of `skills/`, `factory/agents/`, `factory/reference/`, `factory/RUNTIME.md`, or `factory/CONVENTIONS.md` changes, and the existing boundary scan proves it. The generic sync script mentions only the neutral `readOnlyInstall` flag and the label `read-only`.

## Test seams

1. **The adapter wrapper `adapters/claude-desktop/install.sh` as a subprocess against temporary `HOME`, skills, hook-file, and agents directories, followed by `runDoctor` against the installed `_factory`.** This follows `install-hosts.test.ts` and `doctor-host-profile.test.ts`, the highest stable public seam for install plus diagnosis. It catches setup in both profiles, the absence of preload and daemon side effects, the manifest and evidence written, the profile doctor reports, the stage gating answer, upgrade on reinstall, and a failed probe or invalid hook file. It misses a real Claude Desktop loading the result, which only a live session proves.
2. **`adapters/sync-hosts.sh` as a subprocess** (the existing seam of `sync-hosts.test.ts`) with `DELIVERY_DESKTOP_SKILLS_DIR` set. It catches discovery, reinstall, and both verification labels, plus the failing verification of a stripped hook file.
3. **`mutationGuardDoctorCheck` called directly** for the four states of Decision 2. It is the narrowest seam for each state and needs no installed pack.
4. **The existing `generic-boundary.test.ts` and `install-packaging.test.ts` suites** run unchanged to prove criterion 3. The new test adds one assertion that the adapter is listed by the installer help, and the adapter declaration is pinned through `adapterRuntimeManifest`. The existing adapter contract suite already validates every adapter directory.

The denial probe failing is exercised by running the wrapper with a copy of the checkout's factory whose guard script allows everything. No system boundary needs a new fake. Tests set `DELIVERY_INSTALL_SKIP_BUN=1` as the existing installer tests do.

## Risks / Trade-offs

- A desktop user who keeps the Claude Code adapter in the same skills directory has two adapters claiming one directory. Sync resolves it by rule order, and the guide tells operators to pick one adapter per directory and set `DELIVERY_DESKTOP_SKILLS_DIR` so sync records the right one.
- The default hook file path is shared with the CLI. The merge is additive and idempotent, and each adapter's hook command names its own factory root, so both can coexist. A hook file that exists only because the CLI created it is still loaded by Claude Desktop Code from that path, which is what makes the enforcement real there. A Chat or Cowork session never reads it, and those sessions run only read-only stages. Operators who do not want enforcement keep the read-only declaration, which setup honours.
- The CLI skills rules changing from "assumed adapter" to "recorded adapter" alters what sync does for a directory recorded as a different adapter than its rule assumed. Before, it silently reinstalled that directory as the assumed adapter. Now it keeps what is installed.
- The probe proves the guard script denies one known command, not every rule. The full rule set is already covered by `commit-guard.test.ts`.

# Spec Delta

## Purpose

Let Claude Desktop users install the delivery pack cleanly in read-only sessions and reach verified full-lifecycle enforcement in local Code sessions, without command-line daemon or preload assumptions.

## ADDED Requirements

### Requirement: Install without a local Code hook file runs the read-only profile
The Claude Desktop adapter SHALL install the pack without restarting any command-line daemon, without adding a status-line preload, and without creating a hook file. When no local Code hook file exists it SHALL finish setup successfully, SHALL leave the mutation guard unenforced, and readiness diagnosis SHALL report the read-only profile as ready.

#### Scenario: Install without a local Code hook file succeeds and doctor reports read-only ready
- **GIVEN** a Claude Desktop install where no local Code hook file exists
- **WHEN** the Claude Desktop adapter installs the pack and readiness diagnosis runs against the installed runtime
- **THEN** setup exits zero with no daemon or preload step, no hook file or preload file is created, the runtime manifest records the adapter with an unenforced guard, and diagnosis reports the read-only profile as ready

#### Scenario: A mutating stage on the read-only install is refused with a handoff brief
- **GIVEN** the adapter installed with no local Code hook file
- **WHEN** stage gating is asked to start a mutating stage
- **THEN** it refuses with the read-only profile and a handoff brief that names the resume command, while a read-only stage is allowed

### Requirement: A verified local Code hook upgrades the install to full-lifecycle
When a local Code hook file exists, the adapter SHALL add the denial hook to it without removing existing settings or replacing a symbolic link, SHALL prove that the installed guard script denies a refused command, SHALL verify the persisted hook, and only then SHALL record enforcement evidence. Readiness diagnosis SHALL then report the full-lifecycle profile as ready. A hook file that cannot be updated or verified SHALL fail the install.

#### Scenario: Install with a local hook file verifies the denial hook and reports full-lifecycle
- **GIVEN** a Claude Desktop Code install whose local hook file already holds unrelated settings
- **WHEN** the adapter installs the pack and readiness diagnosis runs
- **THEN** the hook file keeps its unrelated settings and gains the denial hook, no preload is added, the manifest enforces the guard, and diagnosis reports the full-lifecycle profile as ready

#### Scenario: Rerunning the adapter after a hook file appears upgrades a read-only install
- **GIVEN** an adapter install made with no local Code hook file
- **WHEN** a local hook file is created and the adapter installs again
- **THEN** the install becomes full-lifecycle and diagnosis reports it

#### Scenario: A guard script that does not deny fails the install and leaves the hook file unchanged
- **GIVEN** a local hook file and a guard script that allows a refused command
- **WHEN** the adapter installs the pack
- **THEN** it exits non-zero, writes no enforcement evidence, and the hook file keeps its original content

#### Scenario: A hook file that is not valid settings fails the install
- **GIVEN** a local hook file that is not valid JSON
- **WHEN** the adapter installs the pack
- **THEN** it exits non-zero and does not report an enforced guard

#### Scenario: A hook file that cannot be written fails the install
- **GIVEN** a local hook file that the adapter cannot write
- **WHEN** the adapter installs the pack
- **THEN** it exits non-zero, writes no enforcement evidence, and the hook file keeps its original content

#### Scenario: An empty hook file is treated as empty settings and a linked hook file stays a link
- **GIVEN** one install whose hook file is empty and another whose hook file is a symbolic link to a settings file
- **WHEN** the adapter installs the pack in each
- **THEN** both installs become full-lifecycle, and the link still points at the same settings file, which now holds the denial hook

### Requirement: An enforced install never becomes read-only silently
An install that was enforced SHALL NOT become read-only when its hook file has gone missing, and diagnosis SHALL report a missing or stripped hook file on an enforced install as needing setup. An operator's declared read-only profile SHALL be kept and SHALL merge no hook into the hook file.

#### Scenario: An enforced install whose hook file went missing is not downgraded silently
- **GIVEN** a full-lifecycle desktop install whose hook file has since been deleted
- **WHEN** the adapter installs again
- **THEN** it exits non-zero with a message that names the missing hook file, and the previous install is kept

#### Scenario: A declared read-only profile is kept and no hook is merged
- **GIVEN** an install whose runtime manifest declares the read-only profile and a local hook file that exists
- **WHEN** the adapter installs the pack again
- **THEN** the install stays read-only, the hook file is unchanged, and diagnosis reports the read-only profile as ready

#### Scenario: A hook file that loses the denial hook or is deleted is flagged by diagnosis
- **GIVEN** a full-lifecycle desktop install whose hook file later loses the denial hook, and another whose hook file is deleted
- **WHEN** readiness diagnosis runs on each
- **THEN** the mutation guard is reported as needing setup in both and the profile is read-only

### Requirement: Multi-host sync discovers and verifies the desktop target in both profiles
Multi-host sync SHALL discover a desktop skills directory that records this adapter, including one found through a standard CLI skills directory rule, reinstall it from the checkout with the adapter it records, and verify it. It SHALL report a full-lifecycle target as verified, SHALL report a deliberate read-only install as verified with the read-only label, and SHALL fail a target whose recorded enforced guard no longer verifies.

#### Scenario: Sync discovers and verifies a full-lifecycle desktop target
- **GIVEN** an installed desktop directory with a local hook file, named by the desktop skills directory variable
- **WHEN** multi-host sync runs without explicit targets
- **THEN** it lists the target as a desktop target, reinstalls it, verifies it with `hooks=verified`, and exits zero

#### Scenario: Sync verifies a read-only desktop target without failing
- **GIVEN** an installed desktop directory with no local hook file
- **WHEN** multi-host sync runs without explicit targets
- **THEN** it exits zero and reports the target with `hooks=read-only`

#### Scenario: Sync keeps the adapter a shared CLI skills directory records
- **GIVEN** a desktop install in the directory that the CLI skills variable names, with the desktop skills directory variable unset
- **WHEN** multi-host sync runs without explicit targets
- **THEN** the directory is reinstalled and verified as the desktop adapter, the settings file gains no preload, and the manifest still records the desktop adapter

#### Scenario: Sync fails a desktop target whose hook file cannot be verified
- **GIVEN** an installed full-lifecycle desktop directory whose local hook file has since become invalid settings
- **WHEN** multi-host sync runs without explicit targets
- **THEN** it exits non-zero and names the desktop target as failed

### Requirement: A failed install restores the Code hook file and agents
When any install step fails after setup changed the local Code hook file or the native agents folder, the installer SHALL put both back as they were, and a fresh install SHALL leave no skills directory behind. The restore SHALL NOT delete a folder or file the install did not create. When it fails, the installer SHALL keep its saved copies and print their folder.

#### Scenario: A failure after setup restores the hook file and removes a fresh install
- **GIVEN** a local hook file with settings and a later install step that fails
- **WHEN** the desktop adapter installs
- **THEN** the install exits non-zero, the hook file is byte for byte unchanged, and no skills directory or scratch folder remains

#### Scenario: A failure after setup keeps the previous read-only install
- **GIVEN** a read-only desktop install, then a new hook file and a later install step that fails
- **WHEN** the desktop adapter installs again
- **THEN** the install exits non-zero, the hook file is unchanged, and the read-only install is still in place

#### Scenario: A failure after setup restores the original hook file and its mode
- **GIVEN** a hook file with a stale agent-summary preload and mode 0644, and a later install step that fails
- **WHEN** the desktop adapter installs
- **THEN** the hook file is byte for byte the original, including the preload, and keeps mode 0644

#### Scenario: A failure after setup puts the native agents folder back
- **GIVEN** a failing later install step, with no agents folder, with a user agent file, or with managed agents that the user edited
- **WHEN** the desktop adapter installs
- **THEN** the agents folder is absent, holds only the user file, or holds the edited managed agents, as it did before

#### Scenario: An unusable agents path or a failed snapshot never deletes user data
- **GIVEN** an agents path that is a regular file or a dangling link, or an agents folder with an unreadable entry, and a hook file present
- **WHEN** the desktop adapter installs and fails
- **THEN** the file, the link, and the readable agent files are still there, and the hook file is unchanged

#### Scenario: A failed restore keeps the saved copies
- **GIVEN** a later install step that fails and a rollback that exits non-zero
- **WHEN** the desktop adapter installs
- **THEN** the install exits non-zero, standard error names a folder, and that folder holds the saved hook file copy

#### Scenario: A failed install keeps a linked hook file a link
- **GIVEN** a hook file that is a symbolic link and a later install step that fails
- **WHEN** the desktop adapter installs
- **THEN** the link is still a link to the same target, and the target is byte for byte the original

#### Scenario: An agent name conflict fails the install and leaves the hook file unchanged
- **GIVEN** a local hook file and an agent file the user wrote with the name of a pack agent
- **WHEN** the desktop adapter installs
- **THEN** the install exits non-zero, the hook file is unchanged, and the user agent file is untouched

### Requirement: A stale agent-summary preload is removed
Setup SHALL remove the agent-summary preload flag that the command-line adapter wrote into the hook file for the same install directory, on every install that finds the file, including a declared read-only install, because this adapter installs no preload script.

#### Scenario: A stale preload from the command-line adapter is removed
- **GIVEN** a local hook file whose `BUN_OPTIONS` carries the agent-summary preload for this install directory
- **WHEN** the desktop adapter installs
- **THEN** that flag is removed, other options and settings stay, and the denial hook is verified

#### Scenario: A stale preload is removed on a declared read-only install
- **GIVEN** a declared read-only install and a hook file whose `BUN_OPTIONS` carries that preload
- **WHEN** the desktop adapter installs
- **THEN** the flag is removed, other settings stay, and no denial hook is merged

### Requirement: The default hook file location is shared by setup, diagnosis, and sync
With `CLAUDE_DESKTOP_HOOKS_FILE` unset, setup, readiness diagnosis, and multi-host sync SHALL all use the settings file in the `.claude` folder of the home directory.

#### Scenario: Setup, diagnosis, and sync agree on the default location
- **GIVEN** a settings file at the default location and the variable unset
- **WHEN** the adapter installs, doctor runs, and sync runs
- **THEN** doctor reports full-lifecycle ready and sync reports `hooks=verified`

### Requirement: The adapter declaration pins readiness dispatch
The adapter manifest SHALL declare the mutation guard as available with an invocation that names the adapter, so readiness diagnosis always reaches the adapter-specific check and never the generic fallback that points at the command-line adapter.

#### Scenario: The adapter declaration routes diagnosis to the adapter-specific check
- **GIVEN** the shipped adapter manifest
- **WHEN** its runtime manifest is generated without and with enforcement evidence
- **THEN** the guard is available and names the adapter in both, unenforced without evidence and enforced with it

### Requirement: Claude Desktop names stay in the adapter layer
Claude Desktop product names SHALL appear only in the adapter directory, its operator documentation, the adapter-specific readiness branch, and tests. The generic boundary scan and the packaging contract suite SHALL pass with the adapter present.

#### Scenario: Generic boundary and packaging suites pass with the adapter present
- **GIVEN** the repository after the adapter is added
- **WHEN** the generic boundary scan and the installer packaging checks run
- **THEN** no generic skill, prompt, or runtime document names the host, the installer help lists the adapter, and the adapter manifest is a valid portable declaration

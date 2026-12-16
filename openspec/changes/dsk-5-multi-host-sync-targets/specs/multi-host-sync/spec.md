# Spec Delta

## Purpose

Keep every installed delivery target on one checkout so constitution hashes and hooks never drift across hosts.

## ADDED Requirements

### Requirement: Sync discovers installed plugin, store, desktop, and CLI targets
When no explicit target is given, multi-host sync SHALL discover the standard CLI skill directories, the local plugin install, the writable cloud agent store, and the configured desktop skills directory. It SHALL list every discovered target with its kind in dry-run mode and SHALL NOT modify any file in dry-run mode.

#### Scenario: Dry run lists plugin, store, desktop, and CLI targets without writing
- **GIVEN** a CLI skills directory, a local plugin install, a writable cloud agent store, and a configured desktop skills directory that each already hold an installed runtime manifest
- **WHEN** multi-host sync runs in dry-run mode without explicit targets
- **THEN** its output lists all four targets with their kinds, and no file under any of them changes

#### Scenario: A directory found by more than one rule is synced once as the most specific kind
- **GIVEN** an installed cloud agent store whose directory is also named as the CLI skills directory
- **WHEN** multi-host sync runs without explicit targets
- **THEN** that directory is listed once as a store, is updated with the store install steps, and the skipped duplicate is named

### Requirement: Sync updates and verifies every discovered target
Multi-host sync SHALL update every discovered target from the same checkout with the install steps its kind needs, SHALL verify each target's adapter manifest, constitution hash, and mutation-guard hooks, and SHALL exit non-zero when any target fails install or verification. A failed target SHALL NOT stop the remaining targets from being updated.

#### Scenario: Every discovered target matches the checkout after sync
- **GIVEN** a CLI skills directory, a local plugin install, a writable cloud agent store, and a desktop skills directory that each hold an installed runtime manifest
- **WHEN** multi-host sync runs without explicit targets
- **THEN** it exits zero, every target holds the checkout's constitution hash, every target's guard hooks verify, and the plugin keeps its agents and plugin manifest

#### Scenario: One failed target fails the sync and the others still update
- **GIVEN** two discovered targets of which one cannot verify its hooks
- **WHEN** multi-host sync runs without explicit targets
- **THEN** it exits non-zero, names the failed target, and the other target is updated and verified

#### Scenario: A failed step after the base install fails that target and leaves no temporary folder
- **GIVEN** a discovered store whose hook setup fails after its files were copied
- **WHEN** multi-host sync runs without explicit targets
- **THEN** it exits non-zero, names the store as failed, and removes the temporary install folder

### Requirement: Sync never installs into a directory without a runtime manifest
Multi-host sync SHALL skip any discovered directory, including one named by a CLI skills environment variable, that does not already contain an installed delivery runtime manifest, a store that is not writable, a plugin or store whose manifest records an adapter other than the one its install steps need, and a desktop directory whose manifest records no adapter or an adapter the pack does not know. It SHALL write nothing into a directory that every rule skips.

#### Scenario: Directories without a runtime manifest are skipped and left untouched
- **GIVEN** a plugin directory, a store directory, a desktop directory, and a CLI skills directory named by its environment variable that exist but hold no runtime manifest, and one installed CLI target
- **WHEN** multi-host sync runs without explicit targets
- **THEN** only the CLI target is synced, each skipped directory is named as skipped, and the skipped directories hold no new file

#### Scenario: Nothing to sync when only manifest-less directories exist
- **GIVEN** a plugin directory, a store directory, a desktop directory, and a CLI skills directory that exist but hold no runtime manifest, and no installed CLI target
- **WHEN** multi-host sync runs without explicit targets
- **THEN** it exits 2 with the no configured host targets message and creates nothing

#### Scenario: A store that is not writable is skipped
- **GIVEN** a store directory with an installed runtime manifest that is not writable, which may also be named as the CLI skills directory
- **WHEN** multi-host sync runs without explicit targets
- **THEN** the store is skipped and named as skipped, no other rule installs into it, and the sync does not fail on it

#### Scenario: A manifest that records the wrong, no, or an unknown adapter is skipped
- **GIVEN** a plugin whose manifest records another adapter, a desktop directory whose manifest records no adapter, a second desktop directory whose manifest records an adapter the pack does not know, and one installed CLI target
- **WHEN** multi-host sync runs without explicit targets
- **THEN** only the CLI target is synced, the plugin and each desktop directory are named as skipped with their reasons, and none of them holds a new file

#### Scenario: A rejected desktop directory is still synced by a CLI rule that names it
- **GIVEN** a directory with an installed runtime manifest that records no adapter, named as both the desktop directory and the CLI skills directory
- **WHEN** multi-host sync runs without explicit targets
- **THEN** the desktop rule is named as skipped with its reason, and the directory is synced once by the CLI rule

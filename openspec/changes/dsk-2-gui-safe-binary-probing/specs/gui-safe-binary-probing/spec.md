# Spec Delta

## Purpose

Let readiness diagnosis find required binaries in common user binary directories when a desktop application starts with a minimal `PATH`, and give desktop operators remedies that reload the application environment.

## ADDED Requirements

### Requirement: Locate binaries outside the inherited PATH with exact path and a GUI-safe remedy
Readiness diagnosis SHALL search common user binary directories when the inherited `PATH` omits a pinned `bun` runtime or a provider tool. When the binary exists there, the check SHALL report its exact path and a GUI-safe environment remedy that names the directory to add to the desktop session environment and tells the operator to reload the desktop application. It SHALL NOT claim the binary is absent.

#### Scenario: Provider tool outside PATH is located with its exact path
- **GIVEN** a session whose `PATH` omits `~/.local/bin` and a provider tool executable exists in `~/.local/bin`
- **WHEN** readiness diagnosis runs
- **THEN** the tool check reports the exact discovered path and a remedy that names `~/.local/bin` and reloading the desktop application, and the detail does not say the tool is not installed

#### Scenario: Pinned bun outside PATH is located with its exact path
- **GIVEN** a GUI-launched host whose `PATH` omits `~/.bun/bin` and a `bun` at the pinned version exists in `~/.bun/bin`
- **WHEN** readiness diagnosis runs
- **THEN** the Bun runtime check reports the exact `bun` path and a remedy that names `~/.bun/bin` and reloading the desktop application

#### Scenario: Provider tool under a custom install directory is located
- **GIVEN** `DELIVERY_BIN_DIR` names a directory that is not on `PATH` and a provider tool executable exists there
- **WHEN** readiness diagnosis runs
- **THEN** the tool check reports the exact discovered path and a remedy that names that directory

#### Scenario: OpenSpec CLI outside PATH is located with its exact path
- **GIVEN** the `openspec` executable exists in a probed user binary directory that is not on `PATH`
- **WHEN** readiness diagnosis runs
- **THEN** the OpenSpec CLI check reports the exact path and a remedy that names its directory instead of saying to install OpenSpec

#### Scenario: Provider tool outside PATH with bun also outside PATH names both directories
- **GIVEN** a provider tool and the running `bun` both live in directories that are not on `PATH`
- **WHEN** readiness diagnosis runs
- **THEN** the tool check remedy names the tool directory and the `bun` directory

#### Scenario: Doctor launched by absolute bun path reports that path
- **GIVEN** diagnosis runs under a `bun` at the pinned version whose directory is not on `PATH`
- **WHEN** the Bun runtime check reports
- **THEN** it keeps its ready state and its detail names the exact interpreter path and the remedy

#### Scenario: Provider tool recorded by the runtime manifest is located without DELIVERY_BIN_DIR
- **GIVEN** the runtime manifest records a provider tool under a directory that is not on `PATH` and `DELIVERY_BIN_DIR` is not set
- **WHEN** readiness diagnosis runs
- **THEN** the tool check reports the exact path in that directory and a remedy that names it

#### Scenario: A different bun on PATH shadows the running pinned bun
- **GIVEN** diagnosis runs under a pinned `bun` started by absolute path while `PATH` resolves a different `bun`
- **WHEN** the Bun runtime check reports
- **THEN** its detail names the running path and the `bun` that `PATH` resolves, and says to put the running directory before it

#### Scenario: Empty home never probes the working directory
- **GIVEN** `HOME` is empty and the repository holds an executable `bin/bun`
- **WHEN** readiness diagnosis runs
- **THEN** no binary under the working directory is probed or run

### Requirement: GUI-launched hosts get the install command and desktop reload guidance for a missing or unpinned Bun
When the `bun` runtime is missing or unpinned on a GUI-launched host and no pinned `bun` is found, the runtime check SHALL print the exact pinned install command and guidance for adding the install directory to the desktop environment and reloading the desktop application, instead of a shell-only restart hint.

#### Scenario: Missing Bun on a GUI-launched host prints install command and reload guidance
- **GIVEN** a GUI-launched host and no `bun` executable on `PATH` or in any probed directory
- **WHEN** the runtime check formats its setup remedy
- **THEN** it prints the exact install command for the pinned version and guidance to reload the desktop application environment, and it does not tell the operator to restart a shell

#### Scenario: Unpinned Bun on a GUI-launched host prints install command and reload guidance
- **GIVEN** a GUI-launched host running a `bun` whose version differs from the pin and no pinned `bun` in any probed directory
- **WHEN** the runtime check formats its setup remedy
- **THEN** it prints the exact install command for the pinned version, the version found, and guidance to reload the desktop application environment

#### Scenario: GUI host whose PATH has a user directory but not the Bun directory is still recognised
- **GIVEN** a non-interactive host whose `PATH` holds `~/.local/bin` but not the Bun install directory, where `bun` does not resolve on `PATH` and the running `bun` is unpinned
- **WHEN** the runtime check formats its setup remedy
- **THEN** it prints the install command and desktop environment reload guidance, not the shell restart hint

### Requirement: Standard CLI shell diagnosis is unchanged
When `bun` and every provider tool are already on `PATH`, readiness diagnosis SHALL report the same checks, details, and exit status as before this change.

#### Scenario: Interactive terminal with an unpinned bun on PATH keeps the shell restart text
- **GIVEN** an interactive terminal whose `PATH` resolves an unpinned `bun` from a system directory
- **WHEN** the runtime check formats its setup remedy
- **THEN** it keeps the existing shell restart text

#### Scenario: CLI shell with tools on PATH reports identical checks and exit status
- **GIVEN** a standard CLI shell whose `PATH` holds `bun` and every provider tool
- **WHEN** readiness diagnosis runs
- **THEN** each check name, category, detail, and required flag matches the pre-change report, no probe or remedy text is added, and the process exit status is unchanged

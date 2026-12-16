# Spec Delta

## Purpose

Let a fresh Cloud Agent VM recover its local mutation hook from the mounted persistent skill store with one command, without reinstalling the store.

## ADDED Requirements

### Requirement: Doctor diagnoses a mounted store without a verified local hook
When the factory root lies inside the mounted skill store, the store carries enforced guard evidence, and the local hook file is absent, stale, or lacks the verified guard entries, the mutation guard check SHALL fail closed as a setup item and print the exact bootstrap command targeting the mounted store.

#### Scenario: Missing local hook file on a mounted store fails closed with the bootstrap command
- **GIVEN** a mounted skill store with an enforced runtime manifest and guard evidence, and no local hook file
- **WHEN** readiness diagnosis runs
- **THEN** the mutation guard check is a failed Needs setup item whose detail contains the exact bootstrap command for that store

#### Scenario: Stale local hook entries on a mounted store fail closed with the bootstrap command
- **GIVEN** a mounted skill store with enforced guard evidence, and a local hook file whose guard entries point at another path or are not fail closed
- **WHEN** readiness diagnosis runs
- **THEN** the mutation guard check is a failed Needs setup item whose detail contains the exact bootstrap command for that store

### Requirement: Store hook bootstrap repairs the local hook file
The store hook bootstrap command SHALL create or merge fail-closed guard entries into the local hook file so they point at the mounted store, verify enforcement, and leave every file inside the store unchanged. It SHALL refuse to write when the store lacks enforced guard evidence.

#### Scenario: Bootstrap creates the local hook file and doctor reports the guard ready
- **GIVEN** a mounted skill store with an enforced runtime manifest and guard evidence, and no local hook file
- **WHEN** the store hook bootstrap command runs and readiness diagnosis runs again
- **THEN** the local hook file holds fail-closed guard entries pointing at the store, the output tells the operator to reload Cursor, the store files are unchanged, and the mutation guard check is ready

#### Scenario: Bootstrap merges into an existing hook file and keeps unrelated hooks
- **GIVEN** a local hook file with unrelated user hooks and no guard entries
- **WHEN** the store hook bootstrap command runs
- **THEN** the guard entries are added and every unrelated hook and setting is preserved

#### Scenario: Bootstrap adds the exact guard entry when an existing command only mentions the store path
- **GIVEN** a local hook file whose only entries are commands that mention the store guard path without running it as the fail-closed Cursor guard
- **WHEN** the store hook bootstrap command runs
- **THEN** the exact fail-closed guard entries for the store are added and the existing commands are kept

#### Scenario: Bootstrap refuses a store without enforced guard evidence
- **GIVEN** a store whose guard evidence or enforced manifest entry is missing
- **WHEN** the store hook bootstrap command runs
- **THEN** it exits non-zero, names the missing evidence, and writes no hook file

#### Scenario: Bootstrap exits non-zero on a malformed hook file and leaves it unchanged
- **GIVEN** a mounted skill store with enforced guard evidence, and a local hook file that is not valid hook JSON
- **WHEN** the store hook bootstrap command runs
- **THEN** it exits non-zero with the reason and the hook file is byte-identical

### Requirement: Doctor keeps the generic remedy outside the mounted store
When the factory root is not inside the mounted skill store, a failing mutation guard check SHALL keep the generic adapter rerun remedy and SHALL NOT print the store bootstrap command.

#### Scenario: Factory root outside the mounted store keeps the generic remedy
- **GIVEN** a factory root that is a sibling folder of the mounted store, with enforced guard evidence and no local hook file
- **WHEN** readiness diagnosis runs
- **THEN** the mutation guard check is a failed Needs setup item that tells the operator to rerun the Cursor adapter and contains no bootstrap command

### Requirement: Store hook bootstrap is idempotent
Running the store hook bootstrap command when the local hook file already carries valid guard entries SHALL leave the file, including unrelated user hooks, unchanged and exit cleanly.

#### Scenario: Second run leaves a valid hook file with unrelated hooks untouched
- **GIVEN** a local hook file with valid guard entries pointing at the store and unrelated user hooks
- **WHEN** the store hook bootstrap command runs again
- **THEN** it exits zero, reports that nothing changed, and the hook file bytes are identical

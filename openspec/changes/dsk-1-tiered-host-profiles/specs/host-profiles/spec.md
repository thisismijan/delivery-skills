# Spec Delta

## Purpose

Give every host an explicit readiness profile so a session without a local mutation guard reads as a ready read-only host instead of a broken install.

## ADDED Requirements

### Requirement: Host profile classification
A host SHALL classify as exactly one profile. A runtime manifest that does not declare an enforced mutation guard, or that declares the `read-only` profile, SHALL classify as `read-only`. A runtime manifest that declares an enforced mutation guard and does not declare the `read-only` profile SHALL classify as `full-lifecycle`. The manifest SHALL accept no profile declaration other than `read-only`, and an overlay SHALL keep a declared profile.

#### Scenario: A manifest without an enforced guard is read-only
- **GIVEN** a runtime manifest whose mutation guard is unenforced, unknown, or absent
- **WHEN** the host profile is resolved
- **THEN** the profile is `read-only`

#### Scenario: A declared read-only profile wins over an enforced guard
- **GIVEN** a runtime manifest that declares the `read-only` profile and an enforced mutation guard
- **WHEN** the host profile is resolved
- **THEN** the profile is `read-only`

#### Scenario: An enforced guard without a declaration is full-lifecycle
- **GIVEN** a runtime manifest with an enforced mutation guard and no profile declaration
- **WHEN** the host profile is resolved
- **THEN** the profile is `full-lifecycle`

#### Scenario: An unsupported profile declaration is rejected
- **GIVEN** a runtime manifest that declares a profile other than `read-only`
- **WHEN** the manifest is parsed
- **THEN** parsing fails

### Requirement: Readiness diagnosis reports a ready read-only profile
Readiness diagnosis SHALL report the `read-only` profile as ready when the host classifies as `read-only` and the required read-only prerequisites pass. It SHALL list the runnable read-only stages in one `Host profile` check, state that mutating stages need a full-lifecycle host, and name the profile in the verdict. It SHALL NOT report the profile as ready while a required prerequisite fails, and the exit status SHALL depend only on the required prerequisites.

#### Scenario: A manifest without an enforced guard reports a ready read-only profile
- **GIVEN** a runtime manifest without an enforced mutation guard and passing required prerequisites
- **WHEN** readiness diagnosis runs
- **THEN** the report profile is `read-only`, a ready `Host profile` check lists the runnable read-only stages, read-only readiness is true, and full-lifecycle readiness is false

#### Scenario: A manifest configured for read-only mode reports a ready read-only profile
- **GIVEN** a runtime manifest that declares the `read-only` profile, with an enforced mutation guard whose evidence is verified
- **WHEN** readiness diagnosis runs
- **THEN** the report profile is `read-only`, full-lifecycle readiness is false, and the verdict names the read-only profile

#### Scenario: A failing required prerequisite withholds the ready profile
- **GIVEN** a runtime manifest without an enforced mutation guard and a failing required prerequisite
- **WHEN** readiness diagnosis runs
- **THEN** read-only readiness is false, the `Host profile` check is a needs-setup item, and the verdict says the read-only lifecycle is not ready

### Requirement: Readiness diagnosis reports the full-lifecycle profile for a verified guard
Readiness diagnosis SHALL report the `full-lifecycle` profile when the mutation guard check passes its existing verification and the manifest does not declare the `read-only` profile, and SHALL report that profile as ready only while full-lifecycle readiness holds. Every existing mutation guard check, including each adapter-specific hook verification, SHALL behave as before.

#### Scenario: A verified mutation guard host reports the full-lifecycle profile
- **GIVEN** a runtime manifest with an enforced mutation guard and its verified evidence, and passing prerequisites
- **WHEN** readiness diagnosis runs
- **THEN** the report profile is `full-lifecycle`, full-lifecycle readiness is true, and the verdict says the full lifecycle is ready

#### Scenario: A full-lifecycle profile is not reported ready while a lifecycle item is unresolved
- **GIVEN** a runtime manifest with a verified mutation guard and an unresolved lifecycle item such as an unpinned runtime
- **WHEN** readiness diagnosis runs
- **THEN** the report profile is `full-lifecycle`, full-lifecycle readiness is false, and the `Host profile` check is a needs-setup item that does not claim every stage can run

#### Scenario: An adapter host with an unverified hook stays a setup item
- **GIVEN** a runtime manifest for an adapter host whose live hook file does not carry the guard
- **WHEN** readiness diagnosis runs
- **THEN** the mutation guard check stays a needs-setup item with its adapter remedy, and the report profile is `read-only`

### Requirement: A read-only declaration survives a reinstall
A reinstall of the pack SHALL keep a `read-only` profile declaration found in the installed runtime manifest, and SHALL NOT add one when the installed manifest has none.

#### Scenario: A reinstall keeps the declaration
- **GIVEN** an installed runtime manifest that declares the `read-only` profile
- **WHEN** the pack is installed again into the same skills directory
- **THEN** the new runtime manifest still declares `read-only`, and a manifest without the declaration stays without it

### Requirement: Doctor says when the manifest and its own verification disagree
Readiness diagnosis SHALL report the `Host profile` item as needing setup, and say that stage gating still allows mutating stages, when it classifies the host as `read-only` only because the live guard is unverified while the runtime manifest declares an enforced guard.

#### Scenario: An unverified live hook is not reported as a refusal
- **GIVEN** an adapter host whose manifest declares an enforced guard and whose live hook is missing
- **WHEN** readiness diagnosis runs
- **THEN** the profile is `read-only`, the `Host profile` item needs setup and says stage gating still allows mutating stages, and stage gating does allow them

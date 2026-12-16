# Spec Delta

## Purpose

Make stage gating profile-aware, so a refused mutating stage on a read-only host hands off to a host that can build.

## ADDED Requirements

### Requirement: A read-only host runs every read-only stage
A `read-only` host SHALL be permitted every read-only stage, and the answer SHALL keep its existing shape.

#### Scenario: A read-only host runs every read-only stage
- **GIVEN** a `read-only` host profile
- **WHEN** stage gating checks each read-only stage
- **THEN** each stage is allowed with the existing answer shape

### Requirement: A refused mutating stage carries a paste-ready handoff brief
Stage gating SHALL refuse a mutating stage on a `read-only` host and SHALL return the `read-only` profile and a handoff brief that names the stage, says it needs a full-lifecycle host, gives the exact single-line resume command for the stage and its arguments, in the form the conductor entry table accepts, names the check that confirms the full-lifecycle profile on the other host, and lists the read-only stages that still run.

#### Scenario: A read-only host refuses a mutating stage with a handoff brief
- **GIVEN** a `read-only` host profile and a ticket key
- **WHEN** stage gating checks the `execute` stage for that ticket
- **THEN** the stage is refused and the brief names the resume command `/delivery execute <ticket key>`

#### Scenario: Each mutating stage names its own resume command
- **GIVEN** a `read-only` host profile
- **WHEN** stage gating checks each mutating stage
- **THEN** every stage is refused and every brief names a resume command that starts with `/delivery`

#### Scenario: A stage that needs an argument shows a placeholder to fill in when none is given
- **GIVEN** a `read-only` host profile and no resume argument
- **WHEN** stage gating checks a stage whose entry needs an argument
- **THEN** the resume command carries a named placeholder, the brief tells the operator to replace it, and a stage whose entry takes no argument carries no placeholder

#### Scenario: A resume argument that the entry table would not accept is rejected
- **GIVEN** an argument that is missing from the entry's accepted form, such as an argument for a stage that takes none, a second argument for a stage that takes one, or an identifier with unsupported characters
- **WHEN** stage gating builds the resume command
- **THEN** it fails instead of returning a command the conductor would route elsewhere, and the refusal that carries the brief uses the placeholder instead

#### Scenario: Stage preflight carries the brief and names the ticket
- **GIVEN** a `read-only` host profile and a ticket key
- **WHEN** stage preflight checks a work-item stage for that ticket
- **THEN** the mutation gate check fails, the result carries the brief naming the resume command for that ticket, and the command prints the brief on standard error

#### Scenario: A declared read-only host refuses even with an enforced guard
- **GIVEN** a runtime manifest that declares the `read-only` profile and an enforced mutation guard
- **WHEN** stage gating checks a mutating stage
- **THEN** the stage is refused with a brief

### Requirement: Only a refusal on a read-only host carries a brief
Stage gating SHALL NOT return a profile or a brief when it allows a stage, when the stage is unknown, or when the host is `full-lifecycle`. Those answers SHALL keep their existing shape.

#### Scenario: A full-lifecycle host keeps its existing answers
- **GIVEN** a `full-lifecycle` host profile
- **WHEN** stage gating checks a mutating stage and a read-only stage
- **THEN** both are allowed with the existing answer shape, and neither carries a profile or a brief

#### Scenario: An unknown stage carries no brief
- **GIVEN** a `read-only` host profile
- **WHEN** stage gating checks a stage that is neither read-only nor mutating
- **THEN** the stage is refused as unknown and carries no brief

### Requirement: The stage gating command prints the brief and never prints an unsafe command
The stage gating command SHALL keep one JSON line on standard output with only `allowed` and `reason`, keep its exit codes, and print the brief as plain text on standard error when it refuses a stage. It SHALL decide allowed or refused without looking at resume arguments, and put only an argument the stage's entry accepts in the printed command.

#### Scenario: The command prints the brief and keeps its contract
- **GIVEN** a runtime manifest file for a `read-only` host
- **WHEN** the stage gating command checks a mutating stage and then a read-only stage
- **THEN** the refusal exits 1 with one JSON line holding only `allowed` and `reason` on standard output and the brief as plain text on standard error, and the read-only stage exits 0 with no brief

#### Scenario: An unsafe resume argument never reaches the printed command
- **GIVEN** a `read-only` host and a resume argument that contains whitespace or shell metacharacters, has an unsupported form, or is given to a stage that takes none
- **WHEN** the stage gating command refuses a mutating stage
- **THEN** it exits 1 with the usual JSON line and a brief whose command carries the stage's placeholder, or none, and never the argument

#### Scenario: A verified host ignores resume arguments it would not print
- **GIVEN** a runtime manifest file for a `full-lifecycle` host
- **WHEN** the stage gating command checks a mutating stage with a tracker reference such as `#123`, or with an argument the stage does not take
- **THEN** it exits 0 with `{"allowed":true}` and prints nothing on standard error

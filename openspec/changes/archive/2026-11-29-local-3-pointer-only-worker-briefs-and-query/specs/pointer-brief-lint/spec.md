# pointer-brief-lint Specification

## Purpose

Keep worker briefs small and pointer-based: ruled-out, goal, scope, and
CONTEXT that points at paths or URLs instead of pasting log bodies.

## ADDED Requirements

### Requirement: Briefs carry ruled-out and pointer-only CONTEXT

A fan-out or research worker brief SHALL include goal, scope, ruled-out, and
CONTEXT. CONTEXT SHALL list paths, URLs, or short pointer labels only. It
SHALL NOT paste log bodies or other bulk process output. A brief that omits
ruled-out, goal, scope, or pointer CONTEXT, or that pastes log bodies, SHALL
fail the brief lint and SHALL NOT be emitted.

#### Scenario: Pasted logs fail the lint

- **WHEN** a brief's CONTEXT contains a pasted log body
- **THEN** the brief lint exits non-zero and the brief is not emitted

#### Scenario: Missing ruled-out fails the lint

- **WHEN** a brief omits the ruled-out field
- **THEN** the brief lint exits non-zero and the brief is not emitted

#### Scenario: Pointer CONTEXT passes

- **WHEN** a brief includes goal, scope, ruled-out, and CONTEXT that only
  names paths or URLs
- **THEN** the brief lint exits zero and the brief may be emitted

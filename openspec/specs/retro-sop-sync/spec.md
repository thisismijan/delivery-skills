# retro-sop-sync Specification

## Purpose

Surfaces settled edge-case decisions and acknowledged `needs-validation` operational facts during `/delivery retro` as proposal or ticket text so repository docs, ADRs, runbooks, and specs stay aligned with delivery rulings without editing docs during retro.

## Requirements

### Requirement: Retro SHALL surface durable rulings and acknowledged facts as SOP and spec sync candidates

Retro SHALL inspect the `.delivery/grooming/*/decisions.md` files in scope and the `acknowledged needs-validation` lines in the ledger's `## Approvals` section. It SHALL identify each durable edge-case ruling or operational fact that the repository's documentation does not yet reflect, and SHALL list each one with its source link and a suggested durable target: `openspec/specs/`, an ADR, or a runbook.

#### Scenario: Settled decisions and acknowledged facts are listed with source and target
- **WHEN** a completed run has settled edge-case entries in a grooming `decisions.md` or acknowledged `needs-validation` entries in ledger Approvals
- **THEN** retro lists each durable candidate not yet reflected in repository documentation
- **AND** each candidate shows its source link and a suggested target of `openspec/specs/`, an ADR, or a runbook

### Requirement: Retro SHALL report when there are no SOP or spec sync candidates

When no settled edge-case decision or acknowledged `needs-validation` entry yields a candidate, retro SHALL report that no SOP or spec sync candidates were found and SHALL NOT invent one.

#### Scenario: No candidates
- **WHEN** a run has no settled edge-case decisions and no acknowledged `needs-validation` entries
- **THEN** retro reports that no SOP or spec sync candidates were found

### Requirement: Retro SHALL emit proposal or ticket text only for SOP and spec sync

For every surfaced candidate retro SHALL emit proposal or ticket text only. Retro SHALL NOT edit repository docs, ADRs, runbooks, or `openspec/specs/` during the retro, and SHALL NOT create a work item for a candidate.

#### Scenario: A candidate never changes repository documentation
- **WHEN** retro surfaces an SOP or spec sync candidate
- **THEN** retro finishes having written proposal or ticket text only
- **AND** it has made no edit to repository docs, ADRs, runbooks, or `openspec/specs/`

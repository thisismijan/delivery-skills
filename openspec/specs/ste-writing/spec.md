# ste-writing Specification

## Purpose
Makes every text that a person reads short, direct, and easy to review, with Simplified Technical English rules adapted from ASD-STE100 and a checker for the rules a script can decide.

## Requirements

### Requirement: Text for people follows Simplified Technical English rules

Every text that a person reads SHALL follow the writing rules in
`factory/reference/ste100.md`, adapted from ASD-STE100. This text includes
stage replies, questions, tracker notes, merge-request descriptions, review
findings, and reports. Code, code comments, JSON for scripts, and exact
quotes SHALL be exempt.

#### Scenario: A stage posts a note

- **WHEN** a stage writes a body file for a note, a reply, or a merge-request description
- **THEN** it runs `ste-check.ts` on the file and rewrites the text until the command exits 0

#### Scenario: A subagent writes findings

- **GIVEN** a subagent prompt whose output reaches people
- **WHEN** the prompt is compared with `factory/reference/ste100.md`
- **THEN** it carries the compact rules block word for word

### Requirement: The checker reports what a script can decide

`ste-check.ts` SHALL report each problem with its rule, its line, and a plain
alternative: an overlong sentence (20 words for an instruction, 25 for any
other sentence), an overlong paragraph, a passive with an agent, a progressive
tense, a contraction, a phrasal verb, a listed long word, "and/or", or two
chained instructions. It SHALL exit 1 when it finds an issue and 0 otherwise.

#### Scenario: A long instruction

- **WHEN** the text holds an instruction of 21 words
- **THEN** the checker reports `sentence-length` and exits 1

#### Scenario: Clean text

- **WHEN** the text breaks no checked rule
- **THEN** the checker prints `{"ok": true, "issues": []}` and exits 0

### Requirement: The checker ignores code and quotes

`ste-check.ts` SHALL not check code blocks, inline code, short quotes,
headings, tables, or block quotes.

#### Scenario: A forbidden word in backticks

- **WHEN** the only forbidden word is inside inline code or a short quote
- **THEN** the checker reports no issue

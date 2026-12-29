# Runtime Verification Specification

## ADDED Requirements

### Requirement: Host-neutral runtime verification discovery

The factory MUST provide a host-neutral discovery command (`runtime-verify.ts discover <repoRoot>`) that detects a repository's runtime verification recipe in strict priority order without coupling to any single agent host.

#### Scenario: Priority order prefers canonical host-neutral contract first
- **GIVEN** a target repository containing `.delivery/verify.md`, `.agents/skills/verify/SKILL.md`, `.cursor/skills/verify/SKILL.md`, and `scripts/check.sh`
- **WHEN** `runtime-verify.ts discover <repoRoot>` runs
- **THEN** it returns `found: true`, `kind: "delivery-verify"`, `path: ".delivery/verify.md"`, and `hostNeutral: true`.

#### Scenario: Discovery falls back cleanly through shared skills, host-local skills, and runnable scripts
- **GIVEN** a target repository without `.delivery/verify.md`
- **WHEN** only `.agents/skills/verify/SKILL.md` exists, discovery returns `kind: "agent-skill"` and `hostNeutral: true`
- **AND WHEN** only `.cursor/skills/verify/SKILL.md` or `.claude/skills/verify/SKILL.md` exists, discovery returns `kind: "host-skill"` and `hostNeutral: false`
- **AND WHEN** only `scripts/verify.sh` or `scripts/check.sh` exists, discovery returns `kind: "script"` and `hostNeutral: true`
- **AND WHEN** no candidate exists, discovery returns `found: false`, `kind: "none"`, `path: null`, and `hostNeutral: false`.

### Requirement: Host-neutral scaffolding with fail-closed safety

The factory MUST scaffold a clean, host-neutral `.delivery/verify.md` template via `runtime-verify.ts scaffold <repoRoot>` documenting boot/start, happy-path check, expected-failure check, and cleanup.

#### Scenario: Scaffolding refuses overwrite without --force and blocks traversal/symlinks
- **GIVEN** a target repository with an existing `.delivery/verify.md`
- **WHEN** `runtime-verify.ts scaffold <repoRoot>` runs without `--force`
- **THEN** it exits non-zero and leaves `.delivery/verify.md` unchanged.
- **AND WHEN** `--force` is supplied, it overwrites `.delivery/verify.md` atomically with the requested `--app-kind` template (`cli`, `web`, `api`, or `service`).
- **AND WHEN** `.delivery` or `.delivery/verify.md` is a symlink or a target path attempts directory traversal, scaffolding fails closed with a non-zero exit code.

### Requirement: Surface-scoped pre-MR runtime verification in execute

During `/execute`, between the green gate (`bar-guard.ts`) and holdout review, the factory MUST evaluate whether a change touches `User-facing` or `Contract` surfaces and, when it does and a verify recipe exists, execute both a happy path and an expected failure case and record bounded, scrubbed evidence in `.review/<changeName>/runtime-verify.json`.

#### Scenario: User-facing or contract change records bounded runtime verification evidence
- **GIVEN** a change whose `proposal.md` / `design.md` or explicit `--surfaces` declares `User-facing` or `Contract`
- **WHEN** `runtime-verify.ts record` records verification output for the current commit `head`
- **THEN** it scrubs secrets, bounds `output` to at most 8192 UTF-8 bytes, requires `happyPathPassed: true`, `failureCasePassed: true`, and a non-null `recipePath` for `status: "passed"`, and writes `.review/<changeName>/runtime-verify.json` atomically for holdout review.

#### Scenario: Doc-only or internal-only change does not require runtime verification
- **GIVEN** a change declaring no `User-facing` or `Contract` surface (including an `Out of Scope` disclaimer mentioning no user-facing or contract surface)
- **WHEN** `runtime-verify.ts check` evaluates `shouldRun`
- **THEN** `shouldRun` is `false`.

### Requirement: Opt-in runtime verification during /delivery init

During `/delivery init`, `delivery-init.ts` and `skills/delivery/workflows/setup.md` MUST detect existing verify recipes and offer opting into scaffolding `.delivery/verify.md` host-neutrally.

#### Scenario: Init surfaces detected recipe or scaffolds .delivery/verify.md on explicit opt-in
- **GIVEN** a target repository running `delivery-init.ts`
- **WHEN** an existing verify recipe is present, init reports its path in the handoff without modifying it
- **AND WHEN** the operator passes `--scaffold-verify [cli|web|api|service]` with confirmed work-item provider, init scaffolds `.delivery/verify.md` host-neutrally.

### Requirement: Release readiness cites verified runtime output or explicit gap

During `/delivery ship`, `skills/delivery/workflows/release-readiness.md` MUST check `.review/<changeName>/runtime-verify.json` at the pinned head and cite verified runtime output or list missing, stale, skipped, or failed runtime verification under `"What the checks do not prove"`.

#### Scenario: Readiness brief renders verified evidence or explicit gap
- **GIVEN** a change entering `/delivery ship` at commit `<head>`
- **WHEN** `.review/<changeName>/runtime-verify.json` has `status: "passed"` matching `<head>`
- **THEN** `runtime-verify.ts check` produces a `Verified` snippet citing the recipe and artifact path.
- **AND WHEN** the artifact is missing, stale, skipped, or failed
- **THEN** `runtime-verify.ts check` produces an explicit gap line for `"What the checks do not prove"`.

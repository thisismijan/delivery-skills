# Proposal: Multi-repo workspace resolution and natural-language entry routing

## Why

Desktop and cloud-workspace sessions often open at a parent folder that holds several git repositories, or outside any repository. The delivery conductor assumes the current directory is the target repository, so it runs its repository checks against the wrong place or fails with a git error, and the operator has to leave the session and change directory first. Desktop operators also ask for lifecycle actions in plain language ("what is the status", "review change 740", "run the readiness diagnosis"), but entry detection only understands slash-style verbs. Any other text falls through to the full-epic entry, which starts grooming.

## What Changes

- Add `factory/scripts/workspace-repos.ts` (new). `discover <cwd>` resolves the target repository without asking when `<cwd>` is inside a git work tree. Otherwise it lists candidate repositories under `<cwd>` (two levels deep, never cloning) and asks one question. `resolve <cwd> <pick>` validates the operator's answer against that list and fails closed on anything else.
- Add `factory/scripts/entry-route.ts` (new). It maps a short plain-language request onto a canonical Phase 0 argument string (`status`, `sessions`, `help`, `doctor`, `review <iid> [KEY]`, `ship <iid>`), so the existing entry table, `next-action.ts`, and every stop rule apply unchanged. Input that already matches a Phase 0 row, or that is long prose, passes through untouched. Short input that names a lifecycle intent but is ambiguous, incomplete, or names a mutating stage returns one clarification question and routes nothing.
- Wire both into the conductor with one pointer each in `skills/delivery/SKILL.md` (help is the only entry that skips repository resolution), and put the grammar, the question formats, and the stop rules in `skills/delivery/reference/entries.md`. The conductor file stays within its recorded byte ceiling, which is lowered, never raised.
- Describe both behaviours in `docs/reference.md`.

## Capabilities

### New Capabilities

- `workspace-resolution`: discovering and confirming the target repository when a session does not start inside one.
- `entry-routing`: deterministic mapping of plain-language requests onto canonical entries, failing closed on ambiguity.

### Modified Capabilities

- None.

## Impact

- Adds `factory/scripts/workspace-repos.ts` (new), `factory/scripts/entry-route.ts` (new), `factory/scripts/workspace-repos.test.ts` (new), `factory/scripts/entry-route.test.ts` (new), and `factory/scripts/entry-routing-contract.test.ts` (new). Exports five helpers from `factory/scripts/next-action.ts` so entry routing reads the same Phase 0 table.
- Updates `skills/delivery/SKILL.md` (pointers only, net size down), `skills/delivery/reference/entries.md`, `factory/skill-size-ceilings.json` (lowered), and `docs/reference.md`.
- No new dependency and no new lifecycle stage.
- Out of scope: cloning remote repositories, any change that skips repository confirmation before a mutating stage, new lifecycle stages, and routing a plain-language request to a mutating stage.

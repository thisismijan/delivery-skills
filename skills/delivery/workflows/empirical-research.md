# Workflow: empirical-research

Read-only pre-commitment research loop that checks a new ask, feature idea, or technical proposal against the repository's standing `/design-principles`, `/project-goals`, and installed skills using live primary sources and isolated empirical tests. Requires no `mutation.guard`, no `.delivery/work-items.json`, and no `/delivery init`. Never edits tracked source files, commits, or mutates tracker/forge state during research.

## Trigger

**Event:** operator invokes `/delivery research <idea>` in a runtime session with cwd = **target repo**.

## Hard rules

- **Read-only until explicit handoff.** Inspect standing skills, code, primary sources, and isolated scratch-directory spikes only. Never edit tracked repository files, commit, push, or start `/delivery discover`, `/delivery groom`, or `/delivery quick` automatically.
- **Ground against standing skills first.** Read `.agents/skills/design-principles/SKILL.md`, `.agents/skills/project-goals/SKILL.md`, and installed repo skills before brainstorming. Flag any conflict with a non-negotiable invariant, explicit non-goal, or existing skill immediately.
- **Zero training-data guesses.** Verify docs, APIs, prices, and libraries against live primary sources with exact URLs and dates checked. Mark any claim not directly measured or reproduced as `[UNVERIFIED]`.
- **Max 6-line decision memo.** End with a validated memo leading with `SHIP`, `REJECT`, or `SPIKE MORE`.

## Steps

### 1. Ground against standing skills first

Run `bun "${FACTORY_ROOT}/scripts/project-skills.ts" discover "<repoRoot>"` to inspect `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`. Read every present standing skill and any other installed repository skills before brainstorming. Immediately flag any conflict with a non-negotiable invariant, explicit non-goal, or existing skill (and note any uncalibrated placeholders or missing skills as gaps). Verify: `project-skills.ts discover` ran and standing-skill conflicts or gaps are recorded before forming a hypothesis.

### 2. State a falsifiable hypothesis

Write exactly 2 lines upfront:
1. Which subsystem metric from `/project-goals` (or baseline signal when uncalibrated) should move and by what target delta.
2. What exact empirical result proves the idea is not worth building.

Verify: both the target metric delta and the explicit disproof condition are stated before running checks or spikes.

### 3. Run the empirical check

Verify external docs, APIs, prices, and library behavior against live primary sources, recording the exact URL and date checked for each. When a question can be answered by running code against real repository data, run a tiny isolated spike, A/B eval, or benchmark in a scratch directory outside the repository (never committed or pushed) and record raw outputs. Mark anything not directly measured or reproduced as `[UNVERIFIED]`; never extrapolate guesses into facts. Verify: every claim cites a primary source with date, raw spike output, or an explicit `[UNVERIFIED]` tag.

### 4. Emit and validate the decision memo

Write a concise decision memo (at most 6 non-empty lines) to `.review/research-<slug>/memo.md` (when `.review/` is gitignored; otherwise present it inline) and validate it with `bun "${FACTORY_ROOT}/scripts/project-skills.ts" check-memo "<memo-path>"`. Lead line 1 with the verdict (`SHIP`, `REJECT`, or `SPIKE MORE`), followed by principle and goal fit, measured delta versus baseline (or `[UNVERIFIED]`), and hidden risk or cost. Verify: `project-skills.ts check-memo` exits `0` with at most 6 non-empty lines and a valid verdict.

### 5. Close the self-improving loop and offer handoff

If the finding uncovered a new tradeoff, invariant, anti-pattern, or benchmark bar, draft a 1-line proposal patch targeting `.agents/skills/design-principles/SKILL.md` or `.agents/skills/project-goals/SKILL.md` as proposal text only (never edit tracked skills during research). Present optional next commands matching the verdict:
- `SHIP`: `/delivery discover <idea>`, `/delivery groom <idea>`, or `/delivery quick <task>`
- `SPIKE MORE`: name the single missing measurement needed to decide
- `REJECT`: record the ruled-out idea and stop

Verify: zero tracked repository files were modified (`git status --short`) and any skill patch is emitted as proposal text only.

## Error recovery

| Failure | Fix |
|---------|-----|
| Standing skills are missing or uncalibrated | Record the gap, run the empirical check against the repo's tests/docs, mark principle/goal alignment `[UNVERIFIED]` where unknown, and offer `/delivery init` with `--scaffold-project-skills --confirm-project-skills` |
| Standing skill is invalid or symlinked | Fail closed on the invalid skill (`project-skills.ts discover` reports the exact path and issue) and stop without trusting its contents |
| Primary source is unreachable or spike cannot run | Mark the affected claim `[UNVERIFIED]`, default verdict to `SPIKE MORE`, and name the exact access or fixture needed |
| Decision memo exceeds 6 lines or fails `check-memo` | Tighten the memo to at most 6 non-empty lines with verdict, principle fit, measured delta, and risk/cost, then re-run `project-skills.ts check-memo` |

## Never

- Never edit tracked repository files, commit, push, or mutate tracker or forge state during `/delivery research`.
- Never present unmeasured guesses or stale training-data memory as verified facts; tag them `[UNVERIFIED]`.
- Never auto-apply proposed 1-line patches to `/design-principles` or `/project-goals` during research.
- Never start `/delivery discover`, `/delivery groom`, or `/delivery quick` automatically without the operator invoking it.

## Terminal stops

- A standing skill path is symlinked or malformed (`project-skills.ts discover` fails closed).
- The ask directly violates a non-negotiable invariant or explicit non-goal (`REJECT` memo delivered).
- The validated decision memo (`SHIP`, `REJECT`, or `SPIKE MORE`) and optional handoff are delivered.

## Ledger writes

- None. `/delivery research` is strictly read-only and never creates or mutates a run ledger or `.delivery/` state.

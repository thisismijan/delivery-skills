# Workflow: debug

Read-only-first structured root-cause investigation for a concrete bug or failing symptom. Requires no `mutation.guard`, no `.delivery/work-items.json`, and no `/delivery init`. Never edits tracked source files, commits, or mutates tracker/forge state during investigation.

## Trigger

**Event:** operator invokes `/delivery debug <symptom>` in a runtime session with cwd = **target repo**.

## Hard rules

- **Read-only until explicit handoff.** Inspect code, logs, history, and read-only reproduction commands only. Do not edit tracked files or start a fix unless the operator explicitly invokes `/delivery quick <fix>`, `/delivery triage <BUG-KEY>`, or full `/delivery <fix>` afterwards.
- **No blind thrashing.** Every hypothesis requires a falsifiable prediction and one discriminating read-only observation before moving on (reusing the premise-checkpoint discipline).
- **Hard stop after 3 disproved hypotheses.** If 3 hypotheses are disproved without isolating the cause, stop immediately with the collected evidence summary instead of guessing a fourth fix.

## Steps

### 1. Capture the reproduction

Run a read-only reproduction command (such as a targeted test run, log inspection, or read-only repro script) and record the exact command, exit code, and verbatim observed output in the investigation notes (`.review/debug-<slug>/report.md` if `.review/` is gitignored, or in the response). Verify: the reproduction command, exit code, and observed failure output are recorded before forming any hypothesis.

### 2. Rank up to 3 hypotheses

Draft a structured hypothesis table with at most 3 ranked, falsifiable root-cause hypotheses:

| # | Hypothesis | Prediction if true | Discriminating observation | Result |
|---|------------|--------------------|----------------------------|--------|

Verify: at most 3 hypotheses are listed and each names a concrete discriminating observation that distinguishes it from the others.

### 3. Run one discriminating read-only observation per hypothesis

Execute one read-only observation (`git log`, `git blame`, targeted read-only test, code trace, or log query) for the top hypothesis. Record the verbatim result in the hypothesis table. If the observation disproves the hypothesis, record exactly what disproved it before testing the next hypothesis. Verify: the observation result and any disproving evidence are recorded before advancing.

### 4. Enforce the 3-hypothesis stop

Continue Step 3 only until one hypothesis is confirmed by direct evidence or 3 hypotheses have been disproved. If all 3 hypotheses are disproved, stop immediately and report what was tested, what each observation ruled out, and what additional access, logs, or instrumentation are required. Verify: no more than 3 hypotheses were attempted and no tracked files were modified (`git status --short`).

### 5. Deliver the root-cause report and optional handoff

Present a concise, evidence-backed root-cause report containing:
- Captured reproduction command and output
- Completed hypothesis table including disproved hypotheses and what disproved them
- Verified root cause with exact file paths and line numbers (or the 3-hypothesis evidence stop)
- Explicit optional handoff commands for the operator to choose:
  - `/delivery quick <fix description>` for a small, reversible fix (`<= 6` code files, `< 400` lines, no sensitive surfaces or red zones)
  - `/delivery triage <BUG-KEY>` to route a tracked bug through intake, or `/delivery <fix description>` for sensitive/larger work

Verify: the report names the next command as an option only and makes zero source edits.

## Error recovery

| Failure | Fix |
|---------|-----|
| Symptom cannot be reproduced locally | Record the exact commands tried and environment facts, ask the operator for a minimal reproduction or failing log, and stop |
| Read-only observation command is blocked or times out | Record the blocked command and error, fall back to static code/history inspection (`git log`, `git blame`), or ask the operator for the command output |
| All 3 hypotheses are disproved | Stop immediately with the evidence table, ruled-out causes, and concrete next diagnostic data needed; never guess a fourth unverified fix |
| Verified root cause touches a sensitive surface (`auth`, `crypto`, `data`, `contract`, `config`, `infra`, `dependencies`) or a `.delivery/zones` red zone | Recommend full `/delivery` or `/delivery triage <BUG-KEY>` in the handoff instead of `/delivery quick` |

## Never

- Never edit tracked repository files, commit, push, or mutate tracker or forge state during `/delivery debug`.
- Never run a fourth speculative hypothesis after 3 hypotheses have been disproved.
- Never start `/delivery quick` or `/delivery triage` automatically without the operator invoking it.

## Terminal stops

- Symptom cannot be reproduced locally and no failing log or minimal reproduction is available.
- Three ranked hypotheses have been disproved by discriminating observations without isolating the root cause.
- Verified root cause is delivered with optional handoff commands for the operator.

## Ledger writes

- None. `/delivery debug` is strictly read-only and never creates or mutates a run ledger or `.delivery/` state.

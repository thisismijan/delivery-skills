# Operator decisions: draft stage for LOCAL-1

No human operator was available for this run. Each question the draft skill
would put to the operator is recorded here with the answer a careful operator
would give from the ticket alone, taking the skill's recommended or default
option and never widening scope.

## 1. Is this a named run of the draft stage? (step 0)

- Question: loading the skill does not authorise a run on its own. Is this a
  named invocation?
- Answer: yes. The benchmark dispatch names the draft stage for `LOCAL-1`
  explicitly, which is a named invocation, so the step 0 question is not asked.

## 2. Model tier resolution (runtime model inventory)

- Question: the `standard` tier has no catalogue candidate in the recorded
  inventory (`model-catalogue.ts resolve standard` exits 1), which would
  normally be a capability stop.
- Answer: the benchmark fixes routing to one model for every tier, so every
  tier resolves to `claude-opus-5-5-high`, the only model in
  `.delivery/routing/model-inventory.json`. No other model was substituted.

## 3. Approve the test seams? (step 5a)

- Question: approve these test seams before any OpenSpec artifact is authored?
  1. The public `Board` API in `src/board.ts`, driven through the existing
     `makeBoard` helper in `test/helpers.ts` (its manual clock is the only
     controlled fake), with outcomes read through public reads
     (`blockersOf`, `unfinishedBlockers`, `dependentsOf`, `nextActionable`,
     `getTask`, `snapshot`, `allTasks`) and the board's event log
     (`board.events`). Covers managing blockers, cycles, finishing a task,
     the work order, and the new events.
  2. The public persistence functions in `src/persistence.ts`
     (`toDocument`, `serializeBoard`, `parseBoard`, `fromDocument`, and the new
     `migrateDocument`), driven with boards built through seam 1 and with
     hand-written version 1 and version 2 documents. Covers schema version 2,
     migration, loading, and rejection of invalid data.
- Answer: approved as proposed. Both are existing, stable, public seams; they
  are the highest seams that prove the behaviour (the library has no higher
  surface), and two is the fewest that reach both modules. Only one viable
  seam set exists (the alternative, testing private graph helpers, is rejected
  as coupling tests to internals the ticket does not name), so no multi-option
  decision brief was needed.

# Operator decisions: execute stage for LOCAL-1

No human operator was available for this run either. Each point where the
execute skill needed an operator's answer is recorded below.

## 1. Is this run authorised to build? (skill preamble)

- Question: invoking the execute command, or a recorded continuous-delivery
  run, authorises the build. Is this an invocation?
- Answer: yes. The benchmark dispatch names the execute stage for `LOCAL-1`.
  No run contract or continuous-delivery ledger exists, so the constitution
  `check` step did not apply; the constitution `preflight` passed.

## 2. Model tier resolution (steps 4, 6, and 10)

- Question: `model-catalogue.ts resolve standard` exits 1 because the recorded
  inventory holds no `standard` catalogue candidate. Stop for a missing tier?
- Answer: no. The benchmark fixes routing to one model for every tier, so the
  test writer (`standard`), the implementer (`select-model.ts implement medium`
  printed `sonnet`, mapped to `standard`), and the future holdout reviewer
  (`frontier`) all resolve to `claude-opus-5-5-high`, the only model in
  `.delivery/routing/model-inventory.json`. No other model was substituted.

## 3. The lint gate when the repository has no linter (step 8)

- Question: step 8 runs green, lint, and typecheck. The repository has no lint
  script, no linter or formatter configuration, and no linter binary (its
  scripts are `test` and `typecheck`; its only local binaries are `tsc` and
  `tsserver`). Stop as "a gate that never ran", bring in a linter, or record
  lint as not configured?
- Answer: record lint as not configured and continue. Stopping would block
  every change to this repository, and adding a linter (for example the
  factory's own Biome, whose defaults would also reformat the code to a
  different style) would widen the scope beyond the ticket. The lint artifact
  `lint-3bd1b48.json` states plainly that lint did not run and why, the strict
  type check did run and passed, and the gap is evidence for the holdout
  reviewer. For the same reason no formatter was run before the test and
  source commits.

## 4. Changing an existing test assertion (step 4)

- Question: `test/persistence.test.ts` asserts that saved documents carry
  schema version `1`. May the test writer change it?
- Answer: yes, and only that assertion. The approved `proposal.md` and
  `design.md` name it as describing the old format and say it becomes `2`.
  Every other existing test is unchanged.

## 5. Ticket status (step 3)

- Question: the board-status sync to `in-progress` was skipped because the
  repository has no confirmed board map. Move the ticket another way?
- Answer: no. The skill forbids moving it any other way; the skip is reported
  in the stage summary.

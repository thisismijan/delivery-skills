# Operator decisions — draft and execute stages for LOCAL-1

No human operator is available in this benchmark run. Each approval the skill
reserves for an operator is decided here from the ticket alone, taking the
skill's recommended or default option and never widening scope.

## Decision 1: test seams for the query-language change (draft step 5a)

**Question the skill asks:** approve the test seams before any OpenSpec
artifact is authored. A feasibility `proceed` verdict is not approval.

**Context.** The ticket specifies a new module `src/query.ts` whose public
interface is `parseQuery`, `matchesQuery`, `searchTasks`, and
`QuerySyntaxError`, re-exported through `src/index.ts`. Two seam sets are
viable, so the choice was laid out first:

- **Option A — `searchTasks` only.** The highest seam, but parse results
  (term order, `kind`/`key`/`value`/`negated`, lower-cased field storage) are
  not observable through it, so acceptance criterion 1 cannot be proved.
  Incomplete.
- **Option B — `parseQuery` + `searchTasks`.** `parseQuery` proves
  tokenization, term classification, quoting, error cases 1-6 at parse time,
  and stored values; `searchTasks` proves matching semantics, term
  combination, result order, empty-query behavior, and error surfacing
  end-to-end. `matchesQuery` is exercised transitively by `searchTasks`.
  Fewest seams for complete coverage.
- **Option C — all three exports directly.** Adds `matchesQuery` unit tests
  that assert nothing `searchTasks` does not already make observable. Extra
  coupling to a middle seam with no coverage gain.

**Answer (as a careful operator would decide): approve Option B** —
`parseQuery` and `searchTasks`, the two stable public seams the ticket itself
publishes, following the repository's existing test pattern of importing the
module directly (`test/filter.test.ts` imports `../src/filter`). This is the
skill's recommended selection rule (existing over new, highest stable public
seam, fewest seams for complete coverage). No system boundary needs a
controlled fake: tasks are plain in-memory values, no I/O, clock, or
persistence is involved.

**Coverage limits recorded for `design.md`:**
- `parseQuery` catches every parse-level rule and all six `QuerySyntaxError`
  cases; it misses whether parsed terms match tasks correctly.
- `searchTasks` catches matching, combination, ordering, and thrown-error
  behavior; it misses the exact parsed term representation (covered by
  `parseQuery`) and internal matcher structure.

# Execute stage

## Decision 2: form of the characterization pin for src/index.ts (execute step 3c)

**Question the skill poses:** `characterize.ts check` exited 3 and listed
`src/index.ts` as pinned with the reason "no test references it", directing a
pin before step 4. The skill points at `reference/characterization.md` for
how, but that file is absent from this installed factory (only fast-models,
mechanical-edit, model-evaluation, review-fanout, and routing-profiling ship).

**Answer (as a careful operator would decide): pin the barrel's existing
contract as a durable test.** `test/index.test.ts` asserts, through the
barrel, the identity of every module's exported symbols and one end-to-end
board build and filter, so adding `export * from "./query"` cannot silently
drop or shadow an existing export. This is the steady-state behavior the edit
could plausibly break, it passes on the unmodified code as characterization
requires, and it adds no production scope: one test file, committed ahead of
the red tests. The alternative of skipping the pin was rejected because the
gate's exit 3 is explicit and fail-closed.

## Decision 3: the lint gate with no configured linter (execute step 8)

**Question the skill poses:** run the green gate, lint, and typecheck in
parallel and persist each result, running the lint gate's formatter in fix
mode before commits. This repository configures no linter or formatter:
`package.json` has only the `test` and `typecheck` scripts, and no biome,
eslint, or prettier configuration exists anywhere in the repo.

**Answer (as a careful operator would decide): do not invent a lint tool.**
Adding one would widen scope beyond the frozen plan and reformat code the
change does not touch. A lint artifact
(`lint-069a9846450376e4b7b7e75f1d0b37f4f840dca5.json`) records
`"configured": false` with the reason, so the holdout reviewer sees the gap
explicitly instead of a missing artifact. The typecheck artifact is the
static check of record, and existing style was matched by hand.

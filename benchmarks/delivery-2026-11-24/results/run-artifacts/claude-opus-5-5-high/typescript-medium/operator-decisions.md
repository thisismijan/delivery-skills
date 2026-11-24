# Operator decisions for /draft LOCAL-1

No human operator was available. Each decision below was taken from the ticket alone,
choosing the skill's recommended or default option and never widening scope.

## 1. Is this a named invocation of /draft? (step 0)

- Question: Loading the skill does not authorise a run on its own. Is this a named run?
- Answer: Yes. The dispatch names the draft stage for LOCAL-1, which the skill lists as a
  named invocation, so the run continues at step 1 without the extra question.

## 2. Which model serves the `standard` tier?

- Question: `model-catalogue.ts resolve standard` reports no live standard model in an
  inventory that holds only `claude-opus-5-5-high`. Which model serves that tier?
- Answer: The benchmark fixes routing, so every tier resolves to `claude-opus-5-5-high`,
  the only advertised model. No other model was chosen.

## 3. Approve the test seams? (step 5a)

- Question: Do you approve these seams for the change?
  1. `parseQuery(input)` return value and thrown errors, from the package entry `src/index.ts`.
  2. `searchTasks(tasks, input)` and `matchesQuery(task, query)` over tasks built with the
     existing `makeBoard` test helper, from the package entry `src/index.ts`.
- Answer: Approved as proposed. They are existing-style public module seams (the same level
  `test/filter.test.ts` tests `filterTasks` at), the highest stable public seams that prove
  the behaviour, and two seams are the fewest that cover parsing, matching, and errors. Only
  one seam set was materially viable: a private tokenizer seam is unstable and was rejected,
  so no option brief was needed. No controlled fake is needed because nothing crosses a
  system boundary.

## 4. How should a quoted field value treat whitespace?

- Question: The ticket says a field value may be quoted (`tag:"urgent"`) and the quotes are
  removed, but does not say whether the quoted value may contain whitespace.
- Answer: A quoted field value follows the same rule as a quoted phrase: it runs to the next
  double quote, whitespace included, and the same unclosed-quote and trailing-character
  errors apply. This is the reading most consistent with the ticket's quote and error rules
  and adds no new behaviour.

## 5. Which characters count as whitespace?

- Question: The ticket says terms are separated by "spaces, tabs, or newlines".
- Answer: Space, tab, line feed, and carriage return (so a Windows line ending is a newline).
  No other characters separate terms.

# Operator decisions for /execute LOCAL-1

No human operator was available. Each decision below was taken from the ticket and the approved
change alone, choosing the skill's recommended or default option and never widening scope.

## 1. Which model serves the `standard` tier for the test writer and the implementer?

- Question: `model-catalogue.ts resolve standard` reports no live standard model in an inventory
  that holds only `claude-opus-5-5-high`, and `select-model.ts implement medium` printed `sonnet`
  (the `standard` tier). Which model does the work?
- Answer: The benchmark fixes routing, so every tier resolves to `claude-opus-5-5-high`, the only
  advertised model. The inventory was rewritten with that model alone.

## 2. Does the scripted mechanical-edit path apply? (step 3b)

- Question: Is this a bounded rename, import-only, or format-only unit?
- Answer: No. The change adds a new module with new behaviour, so the test writer and the
  implementer run as normal.

## 3. How should the characterization pass pin `src/index.ts`? (step 3c)

- Question: `characterize.ts check` exited 3 and pinned `src/index.ts` because no test references
  it. What should be pinned?
- Answer: Only the behaviour the change could reach: that the package entry re-exports every
  existing module's runtime exports unchanged (a new `export *` could shadow or clash with one),
  plus the README usage flow and the error class through the entry. Written as
  `test/index.test.ts`, passed its own green gate on the unchanged code, and was committed alone
  as `test: characterize current behaviour`, outside the red gate.

## 4. What does the lint gate run when the repository has no linter? (step 8)

- Question: The skill runs green, lint, and typecheck, and formats with the lint gate's formatter
  before each commit. The repository has no linter or formatter (its scripts are only `test` and
  `typecheck`, and only TypeScript is installed). Add one, or record lint as not configured?
- Answer: Record it as not configured. Adding a linter or formatter is outside the approved plan.
  The lint artifact `lint-<commit>.json` states that no lint command exists and none ran, the
  strict type check remains the only static check, and the gap is named as something the checks do
  not prove. No formatter ran before commits for the same reason.

## 5. Which tests does the red gate run? (step 5)

- Question: Should the red command run the whole suite or only the new test file?
- Answer: Only the change's new test file, `test/query.test.ts`, so the gate's failure comes from
  the new tests. The green gate runs the whole suite with both new test files expected.

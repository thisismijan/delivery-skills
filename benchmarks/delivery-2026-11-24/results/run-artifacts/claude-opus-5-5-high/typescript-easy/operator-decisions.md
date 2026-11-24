# Operator decisions for LOCAL-1 (draft stage)

No human operator was available, so each question below was decided from the
ticket alone, taking the skill's recommended or default option without
widening scope.

## 1. Model tier resolution

- Question: the catalogue's `standard` tier does not list the only advertised
  model (`claude-opus-5-5-high`), so `model-catalogue.ts resolve standard`
  reports no live standard model. Treat that as a terminal capability failure?
- Answer: no. The benchmark fixes model routing, so every tier resolves to
  `claude-opus-5-5-high`. The inventory at
  `repo/.delivery/routing/model-inventory.json` lists that model only.

## 2. Test seam approval (step 5a)

- Question: approve these test seams for `Board.columnCounts()`?
  1. The public `Board` API, exercised by `bun test` in `test/board.test.ts`
     using the existing `makeBoard` helper from `test/helpers.ts`. It catches
     wrong order, missing empty columns, wrong ids, names, counts, limits, the
     `atLimit` rule (at, over after a lowered limit, and unlimited columns), stale
     results after task and column changes, and any event or state change made by
     the call. It misses nothing the ticket asks for at runtime. No system
     boundary is involved, so no fake is needed beyond the existing manual clock.
  2. The strict type check (`tsc --noEmit`), over a test that imports
     `Board` and the `ColumnCount` type from `src/index.ts`. It catches a
     `ColumnCount` that is not exported from the package entry point or whose
     shape differs from the ticket's interface. It misses runtime behaviour,
     which seam 1 covers.
- Answer: approved as proposed. This is the existing, highest stable public
  seam and the fewest seams that cover every acceptance criterion. No other
  materially different seam set was viable, so no option brief was needed.

## 3. Scope

- Question: add anything beyond the ticket (for example a per-column lookup,
  a "remaining capacity" field, or caching)?
- Answer: no. The change is exactly `columnCounts()` and the `ColumnCount`
  type, as the ticket specifies. Out-of-scope items stay out.

# Operator decisions for LOCAL-1 (execute stage)

## 4. Model tier resolution for the test writer and implementer

- Question: `select-model.ts implement medium` prints `sonnet` (the `standard`
  tier), and `model-catalogue.ts resolve standard` reports no live standard
  model because the inventory lists only `claude-opus-5-5-high`. Treat that as
  a terminal capability failure?
- Answer: no. The benchmark fixes model routing, so the `standard` tier (test
  writer and implementer) resolves to `claude-opus-5-5-high`. The inventory at
  `repo/.delivery/routing/model-inventory.json` was rewritten with that model
  only.

## 5. Lint gate in a repository with no linter

- Question: step 8 asks for green, lint, and typecheck. The repository defines
  no lint or format tool (its scripts are `test` and `typecheck` only, its dev
  dependencies are `typescript` and `@types/bun`, and there is no linter or
  formatter config). Add a linter, invent a lint command, or stop?
- Answer: none of those. Adding a linter would widen the scope, and the README
  names only `bun test` and the strict type check. The lint gate is recorded
  as not configured in
  `repo/.review/local-1-report-how-many-tasks-each-column/lint-e23b347ebbdbd817ad28580dc56a69f9222e3c4a.json`
  and passed to the holdout reviewer as evidence, with the strict type check
  (exit 0) as the only static check. The formatter-before-commit step had no
  formatter to run.

## 6. Board status sync

- Question: `board-status.ts sync ... in-progress` skipped because the
  repository has no confirmed board map. Move the ticket another way?
- Answer: no. The skill says to name the skip and continue, and never to move
  the ticket any other way.

# Operator decisions

## Step 5a - Test seam approval for LOCAL-1

**Question:** Approve the test seams for `LOCAL-1` ("Search tasks with a query string") before authoring the OpenSpec change artifacts.

Viable options considered:
- **Option A (Recommended):** Test at the public module API (`parseQuery`, `matchesQuery`, `searchTasks`, and `QuerySyntaxError`) exported by `src/query.ts` and re-exported from `src/index.ts`, using existing `makeBoard()` / `Task` test fixtures from `test/helpers.ts` with no new test-only seams and no mocks.
  - Catches: All parsing and normalization rules (`kind`, `key`, `value`, `negated`, term order, casing, `@`/`#` stripping, quoted phrases, quoted field values, unknown-key fallback), all matching and combination rules (same-key positive field OR, cross-key/text/negated AND, separate title/description matching, empty query matching all tasks, input-order preservation), all six `QuerySyntaxError` cases (and `TaskboardError` inheritance), and `src/index.ts` barrel re-exports.
  - Misses: Internal parser/matcher decomposition not visible through the public return values, and downstream web-client UI wiring outside this library.
  - System boundary fakes needed: None (pure in-memory computation).
- **Option B (Rejected):** Test only `searchTasks`. Misses direct verification of `parseQuery`'s returned `Query`/`QueryTerm` AST shape required by Acceptance Criterion 1 and Rule 1, and leaves `matchesQuery` unverified as an exported entry point.
- **Option C (Rejected):** Export and test internal tokenizer/combinator helpers. Couples tests to private implementation details and widens the public API beyond the ticket's interface.

**Decision:** Approved Option A (the recommended public module seam set: `parseQuery`, `matchesQuery`, `searchTasks`, and `QuerySyntaxError` via `src/query.ts` and `src/index.ts`). Scope stays strictly within `LOCAL-1`.

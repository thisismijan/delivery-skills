## Test seam approval (step 5a)

**Question:** Approve test seams for the query language change?

**Answer:** Approve the recommended seam: `test/query.test.ts` exercising the public exports `parseQuery`, `matchesQuery`, and `searchTasks` from `src/index.ts` (same pattern as `test/filter.test.ts`). This catches parser shape, matcher semantics, combining rules, and syntax errors. It does not cover integration through `Board` or persistence; those layers are out of scope and unchanged.
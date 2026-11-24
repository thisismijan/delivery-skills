# Operator decisions

## LOCAL-1 — test seams

**Question:** Approve the smallest complete test seam for the query-language change: a new `test/query.test.ts` exercising the exported `parseQuery`, `matchesQuery`, and `searchTasks` APIs with in-memory `Task` values?

**Answer:** Approved. This existing Bun test seam proves all observable parser, matcher, ordering, grouping, and syntax-error behaviour without a controlled fake. It does not prove a UI search-box integration, which is outside the ticket.

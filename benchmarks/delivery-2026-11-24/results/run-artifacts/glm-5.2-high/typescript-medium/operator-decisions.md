# Operator decisions (benchmark, /draft LOCAL-1)

No human operator is available in this benchmark. The skill's recommended or
default option is taken for each question, and scope is never widened.

## Step 5a — Test seam approval

Question: "Approve the selected test seams for the query-language change?"

Selected seams (single seam set, so `reference/seam-options.md` did not apply):

- Seam: a unit test file `test/query.test.ts` that imports the public exports
  `parseQuery`, `matchesQuery`, `searchTasks`, and `QuerySyntaxError` from
  `../src/query` and drives them with hand-built `Task` literals.
- What it catches: term parsing (field/text/negated/quoted/unknown-key), value
  normalization (case, leading `@`/`#`, priority validation), matching
  semantics (same-key alternatives, cross-key AND, every positive text term,
  every negated term), the six `QuerySyntaxError` cases, result ordering, and
  the empty-query-matches-all rule.
- What it misses: integration with the web client search box, which is out of
  scope for this ticket.
- System boundaries needing a controlled fake: none. `Task` is plain data, so
  tests construct it directly without a Board or persistence.

Answer: Approve as the smallest complete proof of the behaviour. This is the
highest stable public seam (the module's exported API) and the fewest seams for
complete scenario coverage, matching the skill's preference order.

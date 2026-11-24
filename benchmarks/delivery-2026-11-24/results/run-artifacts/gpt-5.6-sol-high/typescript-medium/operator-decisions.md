# Operator decisions

## LOCAL-1 test seam approval

Question: Approve the proposed test seam before OpenSpec authoring?

Answer: Approved. Use one public library API seam through `src/index.ts`, exercised by a focused `test/query.test.ts`. It proves ordered parsing, field normalization, matching and result ordering, grouped positive fields, negation, empty-query behavior, all six syntax failures, and the required public re-export. It does not test internal tokenizer structure or web-client integration, both of which are outside the ticket. No controlled fake is needed because parsing and matching are pure and `Task` values can be supplied directly.

# Operator decisions

## LOCAL-1 test seams

Question: Which test seams should prove the dependency behaviour without widening the change?

Answer: Use the existing public `Board` API seam for blocker links, cycle prevention, done-column moves, deletion cleanup, events, and work ordering; use the existing public persistence API seam (`toDocument`, `serializeBoard`, `migrateDocument`, `fromDocument`, and `parseBoard`) for schema-version and invalid-document behaviour. These stable public library seams cover all acceptance criteria without a fake or a new seam.

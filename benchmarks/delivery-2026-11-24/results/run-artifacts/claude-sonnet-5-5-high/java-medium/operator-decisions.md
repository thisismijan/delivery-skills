# Operator decisions for LOCAL-1 draft

1. Question: Does the operator approve the test seams (step 5a)?
   Answer: Yes, with the three seams in the design, all on the public API: the `FinePolicy`
   constructor, `FineCalculator` (both fine methods and both constructors), and `LoanService`
   (`returnCopy` and `outstandingFines`). These are the fewest seams that cover every scenario, and no
   fake is needed. Only one seam set was viable, so no choice between options was offered.

2. Question: Is a first-time OpenSpec setup acceptable, since the repository had no `openspec/` root?
   Answer: Yes. Ran `openspec init --tools none` to create only the OpenSpec structure and
   committed it with the change, so no host tool files were added.

3. Question: What should a cap with more than two decimal places return, given the rules say both
   "never exceeds the cap" and "scale of exactly 2"?
   Answer: The ticket does not define it, and such a cap is not a sensible amount of money. Took the
   smallest reading: the cap is returned rounded half up to 2 places. Recorded in the design with no
   scenario, so the scope is not widened.

4. Question: What happens when a null date is given to the new date-based fine method?
   Answer: It throws `NullPointerException`, matching the codebase's use of `Objects.requireNonNull`.
   Stated in the design only, with no scenario.

5. Question: Which model id goes in the model inventory?
   Answer: `claude-sonnet-5-5-high` as the only model, per the benchmark's routing rule. Model
   catalogue resolution was skipped and every tier was treated as resolved to this model.

6. Question: Should the approach challenger's gap be added to the spec or named as out of scope?
   Answer: Added as a scenario (outstanding fines apply the cap to each loan separately), because the
   loan service already calls the same fine method for outstanding fines. Tasks were regenerated.

# Operator decisions for LOCAL-1 build

7. Question: The repository configures no linter and no typecheck command. What are the lint and typecheck gates?
   Answer: Typecheck is `mvn -B -ntp clean test-compile`. Lint is `javac -Xlint:all,-serial -Werror` over
   main and test sources (script in the review directory). The `serial` category is excluded because it
   flags two existing exception classes this change does not touch, and fixing them would widen scope.

8. Question: The gate needs test file paths in the run output, but Maven prints only class names on success.
   Answer: The red gate uses `mvn test` directly with absolute test paths (compile errors name them). The green
   gate runs `mvn test` through a small script in the review directory that prints each expected test file path
   only when its surefire report was written by that run. The exit code is Maven's own.

9. Question: Is there a formatter to run before commits?
   Answer: None is configured for this repository, so none was run.

10. Question: Implementation model?
   Answer: The change's complexity signal is medium, so the selection is the standard tier, which is this model.

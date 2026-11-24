# Operator decisions (draft stage, LOCAL-1)

No human operator was available. Each decision below is the skill's recommended or default option, taken from the ticket alone.

1. **Question:** Is this a named invocation of the draft stage (step 0)?
   **Answer:** Yes. The benchmark prompt dispatches the draft stage for `LOCAL-1` by name, so no extra confirmation question is asked.

2. **Question:** Which model resolves each tier (assessor, analyst, challenger, explain-back reader, readiness reviewer)?
   **Answer:** The benchmark fixes routing, so every tier resolves to `claude-sonnet-5-5-high`, written as the only entry in `.delivery/routing/model-inventory.json`.

3. **Question (step 5a):** Do you approve the test seams?
   **Answer:** Approved: the public `LoanService` surface (with `Catalog` reads and the existing `MutableClock`), the highest existing seam, with no new seam. It catches every rule in the ticket, including expiry as observed through public calls. It does not catch internal bookkeeping errors that no public call can see, which is acceptable. No system boundary needs a fake beyond the clock the tests already control.

4. **Question:** The ticket does not say in what order several expired holds pass on when more than one copy of a book has an expired hold and the queue is shorter than the number of holds. What should happen?
   **Answer:** Process them in the order they expired (earliest `expiresOn` first, then copy id), one hand-over at a time. This matches rule 11 ("counts from when the previous hold ended") and the ordering rule for `holdsFor`, and adds no new behaviour for the single-copy case. It is written as its own requirement and scenario so it is tested.

5. **Question:** Should the change touch behaviour the ticket leaves unspecified (a member who already holds a copy of a book reserving it again; a repaired copy returning to the shelf while a queue exists; cancelling a reservation that became a hold)?
   **Answer:** No. Scope is never widened. These are recorded as non-goals in `design.md`, and the existing behaviour stays as it is.

6. **Question:** Should scripted verdicts (assessor and feasibility analyst) be accepted?
   **Answer:** Yes. The structure and feasibility scripts both returned `skip` verdicts (good, atomic, feasible at medium complexity), which the skill says to copy. The feasibility sketch is the ticket's own rules, so the design records the real approach.

7. **Question (step 7a):** The approach challenge found two edge cases (a book with no copies, and plain string ordering of copy ids such as c10 and c2).
   **Answer:** Add a scenario for each, regenerate the task list, and do not challenge again, as the skill says for the add-scenarios outcome.

8. **Question:** The repository had no OpenSpec folder. May it be initialised?
   **Answer:** Yes, with `openspec init --tools none`, because the skill requires an OpenSpec change folder and no host slash commands. It is committed with the change.

9. **Note:** The board sync was skipped by the script (no confirmed board map). It is named in the summary and no other status move is made.

# Operator decisions (build stage, LOCAL-1)

1. **Question:** Which model plays the test writer, the implementer and the holdout reviewer?
   **Answer:** Every tier resolves to `claude-sonnet-5-5-high`, the only entry in `.delivery/routing/model-inventory.json`. The implementation model rule gave `standard` for a medium complexity change.
2. **Question:** Which commands are the lint and typecheck gates, since the repository configures no linter or formatter?
   **Answer:** Typecheck is `mvn -o -B -q test-compile`. Lint is `javac -Xlint:all,-serial -Werror` over `src/main`, with the serial check off because every existing exception class omits `serialVersionUID`. No formatter exists, so no formatting step ran.
3. **Question:** The red gate failed by compile error because the new classes and the new status do not exist yet. Is that an acceptable red?
   **Answer:** Yes. The gate exited 1 and named both new test files, and the tests cannot compile without the implementation. Writing stubs is forbidden for the test writer.
4. **Question:** How can the green gate name test file paths when Maven prints class names?
   **Answer:** The command runs Maven and then prints a test file's path only when a fresh report for its class exists; the exit code stays Maven's.
5. **Question:** Plan drift lists `Catalog.java`, `CopyStatus.java` and `LoanService.java` as unplanned, though the design names them in prose. Stop?
   **Answer:** No. The skill says drift alone does not stop the run. The evidence goes to the holdout review as it is.
6. **Question:** The reservation duplicate check and the new not-allowed refusals can both apply. Which comes first?
   **Answer:** Duplicate first, as the approved design says.
7. **Question:** Board sync to `in-progress` was skipped by the script (no confirmed board map).
   **Answer:** Named here, no other status move made.
8. **Question:** Task list update came after the green gate. Same commit?
   **Answer:** A separate docs commit, so the gate evidence still names the source commit.

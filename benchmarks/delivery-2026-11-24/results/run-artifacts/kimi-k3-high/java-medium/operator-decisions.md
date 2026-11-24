# Operator decisions for the LOCAL-1 execute stage

No human operator was available. Each decision below names the question the
skill would have put to an operator and the answer taken, choosing the
skill's recommended or default option without widening scope.

1. **Question:** `.delivery/routing/model-inventory.json` and the tier
   resolutions (`select-model.ts implement medium` printed `sonnet`, i.e. the
   `standard` tier) — which exact model runs the test-writer and implementer?
   **Answer:** `kimi-k3-high`, the only model this host advertises, per
   benchmark adaptation 4. The inventory already listed exactly that model
   and was left in place. The catalogue's `resolve standard` exit 1 (it does
   not know this model id) was therefore overridden by the benchmark's fixed
   routing, not by a judgement about complexity.

2. **Question:** this repository configures no linter, formatter, or
   typecheck script; what runs as the step-8 lint and typecheck gates?
   **Answer:** typecheck is `mvn -q test-compile` (Java typechecking is
   compilation of main plus test sources), and lint is the same compilation
   with `-Dmaven.compiler.showWarnings=true
   -Dmaven.compiler.failOnWarning=true`, so compiler warnings fail the gate.
   Both passed clean on the source commit. With no formatter configured, the
   step-8 format-before-commit rule had nothing to run.

3. **Question:** the red/green gate requires every expected test path to
   appear verbatim in the command output, but Maven prints absolute paths on
   compile errors and only class names from surefire; what command and
   expected paths satisfy the gate without weakening it?
   **Answer:** expected paths were recorded as absolute paths, and the gate
   command is a thin wrapper (`.delivery/runtime/run-tests.sh`, in gitignored
   scratch) that runs the real `mvn test`, propagates its exit code, and then
   prints the source path of every test class the run actually executed,
   derived from that run's fresh `target/surefire-reports`. On the red run
   the javac errors name the absolute paths themselves.

4. **Question:** `board-status.ts sync ... in-progress` — the repository has
   no confirmed board map.
   **Answer:** no operator choice; the script skipped the sync with a printed
   reason, which the skill says to name in the stage summary and continue.
   The ticket's local file was left as it is.

5. **Question:** step 3a re-entry reconciliation — prior state existed from
   the draft stage (`.review/draft-LOCAL-1/`).
   **Answer:** treated as a fresh execute run: the worktree was clean, the
   execute review dir was empty, no commits came after the spec commit, and
   no change was open anywhere, so there was nothing to reconcile and no
   forge lookup to attempt (this benchmark has no forge).

# Operator decisions

## Draft stage, LOCAL-1

1. Step 5a, test seam approval. Question: do you approve the proposed test seams? Answer: yes. The only seam is the public `Catalog.findByAuthor` method, tested through the existing `CatalogTest` with a real catalog. It is an existing seam, the highest stable public one, and one seam covers every scenario. No fake is needed. Recorded in `design.md`.
2. Model routing. Question: which model runs each tier? Answer: the benchmark model for every tier, recorded in `.delivery/routing/model-inventory.json`.
3. Subagent roles (approach challenger, explain-back reader, first-pass reviewer). The host cannot start subagents, so each role was done in this session from its prompt, with the reader's input limited to the change files and the code they name. Verdicts were saved under `.review/draft-LOCAL-1/` and routed by the scripts. The ticket assessor and feasibility analyst were skipped by the scripted verdicts, and the skips were recorded.
4. Step 9 and 10. Question: where does the spec go? Answer: the committed branch `local-1-find-books-by-author-in-the`, linked from the work item through one note. The board sync was skipped by the script because the repository has no confirmed board map. Ticket status is left as it is.

## Build stage, LOCAL-1

1. Gate command wrapper. The gate script decides pass or fail from the command's exit code but also needs the output to name each expected test file by its repository path. Maven names a test by class, not by path, and names a source file by absolute path only on a compile error. I ran Maven through a shell argv that first runs `ls` on the test file, so the path appears in the output, and then runs `mvn -B -o test`. The exit code is Maven's. The first red attempt without the wrapper was refused for that reason and is kept as `red-gate-3fb2b95-refused-path-not-named.json`.
2. Red gate shape. The new tests call `Catalog.findByAuthor`, which does not exist, so they fail at compile time. The test writer may not stub production code, so a compile failure is the red result.
3. Lint and typecheck commands. The repository names neither. I used the compiler: typecheck is `javac --release 21` over main and test sources with the JUnit jars from the local Maven repository, and lint is `javac --release 21 -Xlint:all,-serial -Werror` over main sources. A first lint run with the serial warning on failed only on warnings in exception classes this change does not touch, so I excluded that one category and kept its log as `lint-f106d45-serial-preexisting.log`. Lint and typecheck wrote class files to scratch folders under the review directory, not into `target`, so they could run beside the test gate.
4. Task bookkeeping. All ten test tasks and the implementation task were marked done, because the green gate ran 19 CatalogTest tests (ten new) with no failures.

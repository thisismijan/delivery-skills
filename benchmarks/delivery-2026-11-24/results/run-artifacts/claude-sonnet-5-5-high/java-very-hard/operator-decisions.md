# Operator decisions for the draft stage of LOCAL-1

1. Question: Which model serves each tier? The catalogue's `resolve` command found no live `standard` model in the one-entry inventory.
   Answer: Treated every tier as resolved to the running model (`claude-sonnet-5-5-high`), as the benchmark instructs, and wrote it as the only entry in `.delivery/routing/model-inventory.json`.

2. Question: Approve the test seams (skill step 5a, explicit approval required in a single-step draft)?
   Answer: Approved the smallest complete set: the public `LoanService` API in the existing `LoanServiceTest`, and the same API driven by real threads in a new `LoanServiceConcurrencyTest`. Other seams (a CSV helper test, a test hook to force interleavings) were rejected and are recorded in `design.md` under Rejected alternatives. Only one seam set was viable, so no options brief was needed.

3. Question: The scripted feasibility verdict carries the whole ticket body as its approach sketch and lists no affected areas. Use it or dispatch the feasibility analyst?
   Answer: Followed the script. Its skip flag was true, so no analyst was dispatched. The approach is written in `design.md` from reading the code. The recorded complexity signal stays `medium`, with no frontier justification.

4. Question: The repository had no `openspec/` folder. Initialise it?
   Answer: Yes, with `openspec init --tools none`, and committed the generated `openspec/config.yaml` and placeholder files with the change, since the change needs them to validate.

5. Question: The approach challenger, explain-back reader and readiness reviewer cannot run as subagents.
   Answer: Ran each role myself from its prompt file, saved each verdict under `.review/draft-LOCAL-1/`, and routed each through `draft-route.ts`. All three returned `proceed` on the first attempt. Having read the ticket, I could not be a fully cold reader; I limited the explain-back and readiness checks to the change files and the code they name.

6. Question: Board status sync after the spec-ready note.
   Answer: Ran it as the skill says. It skipped, because the repository has no board map, and the ticket status was left unchanged.

# Operator decisions for the build stage of LOCAL-1

1. Question: Which model serves the `standard` tier for the test writer and the implementer? `model-catalogue.ts resolve standard` found no live standard model in the one-entry inventory.
   Answer: Treated every tier as resolved to the running model (`claude-sonnet-5-5-high`), as the benchmark instructs. `select-model.ts implement medium` printed `sonnet`, which maps to `standard`.

2. Question: Characterization pass, red zones, scripted mechanical edit and routing profiling.
   Answer: None applied. The change records no affected areas, the risk map is absent, the work is not a mechanical edit, and `routingProfiling` is `off`.

3. Question: The red gate cannot show a failing assertion, because the new tests reference methods and classes that do not exist yet and so do not compile.
   Answer: Accepted the compile failure as the red result. The gate script exited 1 and named both test files. Stubbing production code to get an assertion failure is forbidden for the test writer.

4. Question: The repository has no formatter or linter configured, so what are the lint and typecheck gates?
   Answer: Typecheck is a plain `javac --release 21` compile of main and test sources. Lint is the same compile with `-Xlint:all,-serial -Werror`; the serial check is left out because every existing exception class already lacks a serial version id. No tool or dependency was added.

5. Question: The green gate needs the output to name each expected test file by path, and the build tool prints only class names.
   Answer: The green command runs `mvn clean test`, then prints one line naming each expected test file only when its surefire report exists, and keeps the build tool's exit code. The clean step also removes stale compiled classes left by a local check that briefly removed the lock to prove the race tests fail without it.

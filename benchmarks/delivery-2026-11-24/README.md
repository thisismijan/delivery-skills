# Delivery benchmark: 8 models, 12 tickets, 2026-11-24

Each model ran the delivery workflow end to end on 12 tickets: easy, medium,
hard, and very hard changes to a Python, a TypeScript, and a Java project.
Claude Opus 5.5 was the orchestration layer. Every stage and every role inside
it ran on the model under test. Correctness was decided afterwards by hidden
acceptance tests the models never saw.

## After the red-gate fix

The original run below found that the red gate stopped five runs for good.
Their new tests could not import or compile, because the code they called did
not exist yet. The fix is in the same repository:
- The gate refuses tests that did not load, whatever the exit code.
- The test writer declares the new interface with not-implemented stubs.
- `/execute` allows one scaffold round.

The five runs were re-run from their approved drafts on the fixed skill, each
on its original model. All five passed the red gate on the first try, with no
retry. Each test writer declared the interface its tests called, and every
method only raised not-implemented. All five were approved, four on the first
review and GPT-5.6 Sol on its second. All five pass every hidden test, 80 of
80, as well as the project's suite and typecheck. No stub was left in the code.

The two quality judges re-scored the four affected tickets blind, with all
eight models' diffs. That pass replaces those tickets' earlier scores for
every model. Unchanged diffs scored within about one point of their first
judging. Each rerun ticket's cost is its original draft plus the new build and
review. The rerun material is in `red-gate-rerun/`.

| Rank (was) | Model | Score (was) | Hidden tests passed | Tickets fully correct | Approved by holdout review | Judged quality | Estimated cost | Cost per fully correct ticket |
|---|---|---|---|---|---|---|---|---|
| 1 (1) | Claude Sonnet 5.5 | 96.0 (95.9) | 164/164 (100%) | 12 of 12 | 12 of 12 | 8.7 | $10.69 | $0.89 |
| 2 (2) | Gemini 4 Neon | 95.0 (94.9) | 164/164 (100%) | 12 of 12 | 12 of 12 | 8.3 | $30.39 | $2.53 |
| 3 (8) | Claude Opus 5.5 | 95.0 (70.1) | 164/164 (100%) | 12 of 12 | 12 of 12 | 8.3 | $32.56 | $2.71 |
| 4 (3) | Kimi K3 | 92.5 (92.6) | 164/164 (100%) | 12 of 12 | 12 of 12 | 7.5 | $50.04 | $4.17 |
| 5 (6) | GPT-5.6 Sol | 91.8 (83.3) | 164/164 (100%) | 12 of 12 | 9 of 12 | 7.2 | $63.27 | $5.27 |
| 6 (4) | GLM 5.2 | 88.2 (88.1) | 163/164 (99%) | 11 of 12 | 12 of 12 | 6.2 | $31.79 | $2.89 |
| 7 (5) | Composer 2.5 | 88.0 (87.8) | 164/164 (100%) | 12 of 12 | 12 of 12 | 6.0 | $24.57 | $2.05 |
| 8 (7) | GPT-5.6 Terra | 83.6 (75.9) | 152/164 (93%) | 11 of 12 | 9 of 12 | 6.2 | $23.77 | $2.16 |

Opus 5.5 moves from last to a tie for second with Gemini 4 Neon. Without the
red-gate stops it is fully correct on all 12 tickets, approved on all 12, and
its judged quality is level with Gemini 4 Neon's. GPT-5.6 Sol is now fully
correct on all 12, but its review still ended three runs unapproved. GPT-5.6
Terra keeps one draft that failed validation. Sonnet 5.5 stays first and
cheapest.

`red-gate-rerun/replay-red-gates.txt` replays the 132 red gate reports
committed here through the fixed gate, by test language and by the old verdict:
- **Reports the old gate passed without loading the tests:** 51. Under the new
  gate each of these runs would get one scaffold round.
- **Java runs the old gate refused although their assertions really failed:**
  3. Maven names the test class rather than its file path.

The original ranking follows, unchanged.

## Original ranking

Score is 70% hidden-test pass rate and 30% judged code quality, both across all
12 tickets. A ticket where the run stopped before implementing counts as zero
hidden tests passed.

| Rank | Model | Score | Hidden tests passed | Tickets fully correct | Approved by holdout review | Judged quality (all runs / delivered runs) | Estimated cost | Cost per fully correct ticket | Tokens processed |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Claude Sonnet 5.5 | 95.9 | 164/164 (100%) | 12 of 12 | 12 of 12 | 8.6 / 8.6 | $10.69 | $0.89 | 43M |
| 2 | Gemini 4 Neon | 94.9 | 164/164 (100%) | 12 of 12 | 12 of 12 | 8.3 / 8.3 | $30.39 | $2.53 | 117M |
| 3 | Kimi K3 | 92.6 | 164/164 (100%) | 12 of 12 | 12 of 12 | 7.5 / 7.5 | $50.04 | $4.17 | 102M |
| 4 | GLM 5.2 | 88.1 | 163/164 (99%) | 11 of 12 | 12 of 12 | 6.2 / 6.2 | $31.79 | $2.89 | 104M |
| 5 | Composer 2.5 | 87.8 | 164/164 (100%) | 12 of 12 | 12 of 12 | 5.9 / 5.9 | $24.57 | $2.05 | 117M |
| 6 | GPT-5.6 Sol | 83.3 | 148/164 (90%) | 11 of 12 | 8 of 12 | 6.7 / 7.3 | $60.80 | $5.53 | 121M |
| 7 | GPT-5.6 Terra | 75.9 | 137/164 (84%) | 10 of 12 | 8 of 12 | 5.8 / 6.9 | $23.53 | $2.35 | 88M |
| 8 | Claude Opus 5.5 | 70.1 | 115/164 (70%) | 9 of 12 | 9 of 12 | 7.0 / 8.7 | $30.93 | $3.44 | 82M |

Total estimated cost of the 96 delivery runs: $262.74. This excludes the
orchestration, scoring, and judging.

### Hidden tests passed by difficulty

| Model | Easy | Medium | Hard | Very hard |
|---|---|---|---|---|
| Claude Sonnet 5.5 | 100% | 100% | 100% | 100% |
| Gemini 4 Neon | 100% | 100% | 100% | 100% |
| Kimi K3 | 100% | 100% | 100% | 100% |
| GLM 5.2 | 100% | 100% | 99% | 98% |
| Composer 2.5 | 100% | 100% | 100% | 100% |
| GPT-5.6 Sol | 100% | 100% | 86% | 100% |
| GPT-5.6 Terra | 100% | 66% | 87% | 100% |
| Claude Opus 5.5 | 100% | 66% | 67% | 67% |

### Tokens

| Model | Model calls | Uncached input + output | Cache reads | Output |
|---|---|---|---|---|
| Claude Sonnet 5.5 | 1,048 | 2.0M | 41M | 0.32M |
| Gemini 4 Neon | 2,136 | 2.9M | 114M | 0.39M |
| Kimi K3 | 2,278 | 2.9M | 99M | 0.98M |
| GLM 5.2 | 2,263 | 2.5M | 102M | 0.61M |
| Composer 2.5 | 2,407 | 2.3M | 115M | 0.27M |
| GPT-5.6 Sol | 2,621 | 2.3M | 118M | 0.27M |
| GPT-5.6 Terra | 2,071 | 1.9M | 86M | 0.24M |
| Claude Opus 5.5 | 1,633 | 2.3M | 79M | 0.36M |

## What stands out

- **Sonnet 5.5 is first on every axis but one.**
  - It passed every hidden test on every ticket, and all 12 changes were
    approved by the holdout review.
  - It cost the least, at about a third of most models, because it made half
    as many model calls.
  - Only Opus 5.5's delivered work was judged slightly better.
- **Opus 5.5 writes the best code but lost three tickets to the red gate.**
  - Its 9 delivered changes have the highest judged quality, 8.7.
  - All three Python tickets from medium up stopped at the red gate. The gate
    requires new tests to fail as tests, and its tests could not import a
    module that did not exist yet.
  - Opus followed the skill's "stop and escalate" literally.
- **The red gate is the benchmark's main failure point.** It stopped five
  runs: three Opus, one GPT-5.6 Terra, and one GPT-5.6 Sol on Java, where the
  tests would not compile. Models that got past it stubbed the module or kept
  collection errors from stopping the run. The skill does not say how to
  write a failing test for code that does not exist yet.
- **Gemini 4 Neon and Kimi K3 were fully correct.**
  - Neon's code was judged better (8.3 against 7.5) and cost $30, against
    Kimi's $50.
  - Kimi produced the most output tokens by far.
- **Composer 2.5 and GLM 5.2 were correct, with weaker code.**
  - Both passed nearly every hidden test, but their code was judged weakest,
    at 5.9 and 6.2.
  - Composer deleted existing assertions in one Java test file, which the skill
    forbids.
  - Composer's low per-token price is offset by the most model calls of any
    model, and cache reads priced at 40% of its input rate.
- **GPT-5.6 Sol and Terra had the most process failures.**
  - Their holdout reviews kept asking for fixes. Four Sol runs and two Terra
    runs ended without approval, even where the hidden tests passed.
  - Terra's draft of one ticket failed strict OpenSpec validation.
  - Sol was the most expensive model.

Runs that did not reach approval:

- GPT-5.6 Sol, typescript-hard: escalate-2
- GPT-5.6 Sol, java-medium: escalate-1
- GPT-5.6 Sol, java-hard: build-stopped-1
- GPT-5.6 Sol, java-very-hard: escalate-2
- GPT-5.6 Terra, python-medium: draft-stopped
- GPT-5.6 Terra, python-hard: build-stopped-1
- GPT-5.6 Terra, typescript-hard: escalate-2
- GPT-5.6 Terra, typescript-very-hard: escalate-2
- Claude Opus 5.5, python-medium: build-stopped-1
- Claude Opus 5.5, python-hard: build-stopped-1
- Claude Opus 5.5, python-very-hard: build-stopped-1

## How it ran

- **Projects.** Three small, realistic codebases written for the benchmark, in
  `projects/`:
  - `ledgerlite`, invoicing in Python;
  - `taskboard`, a task board in TypeScript on Bun;
  - `library-loans`, a library lending system in Java with Maven.
- **Tickets.** One per project at each difficulty, in the delivery workflow's
  ticket template.
- **Answer key.** In `answer-key/`. For each ticket it holds the hidden tests,
  a reference solution, and a check that the hidden tests fail before the
  change and pass with the reference.
- **Stages.** Each run went through four dispatches, all on the model under
  test:
  - the draft stage;
  - the build: execute steps 1 to 9 and the review packet;
  - the holdout review, in a fresh context that saw only what the skill gives
    the reviewer;
  - a fix round when the review router asked for one, with at most two
    reviews.
- **Orchestration.** Opus 5.5 routed each verdict with the skill's own
  `review-route.ts` and decided the next stage.
- **No forge.** There was no forge, so an approved change stops where the
  merge request would open.
- **Correctness.** The hidden tests ran on the committed branch, along with
  the project's suite and typecheck.
- **Quality.** Two judges outside the shortlist, Claude Opus 4.7 and Gemini 4
  Carbon, scored each ticket's eight diffs side by side, with shuffled labels
  and no model names. They scored design, tests, scope, and robustness from 1
  to 10. They agreed closely: correlation 0.88, mean difference 0.65 points.
- **Tokens and cost.** Estimated from the transcripts. Each model call
  re-reads the conversation so far: the part already sent counts as a cache
  read, new content as uncached input, and the model's text, visible reasoning,
  and tool calls as output. Tokens are characters divided by 4, plus an
  assumed 15,000-token system prompt per call. Prices are Cursor's published
  per-model rates (`harness/prices.json`).

## Limits

- **One run per model per ticket.** A close gap between models can be noise.
- **The orchestration is not the shipped conductor.** The delivery skill
  normally dispatches each role to its own subagent. Here the draft roles
  shared one context, as did the test writer and implementer. Only the holdout
  reviewer was isolated. Subagents cannot start subagents in this environment,
  so this was the closest faithful arrangement.
- **Possible bias.** Opus 5.5 wrote the projects, tickets, and hidden tests,
  which could favour Claude models. The quality judges are outside the
  shortlist to limit this.
- **Costs are estimates.** Billed token counts were not available. Hidden
  reasoning is not visible in transcripts, so output is under-counted for
  models that hide it.

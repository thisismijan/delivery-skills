# Eval hygiene

Rules for any paired evaluation that `workflows/improve.md` runs. A score only
counts when the judge could not tell the arms apart, did not share the worker's
blind spots, and was not steered by order or length. Every rule fails closed in
the generator and the evaluator, so a leak or a gap ends the run with a reason.

## Blinding

Judge-facing text is every prompt, case label, and artifact label a judge or
reviewer sees. Record it in the plan's `blinding` section (`judgePrompts`,
`judgePromptFiles`, `caseLabels`, `artifactLabels`); the generator copies it
into the evidence. `evalCases` ids and pairwise case ids are case labels and are
checked too.

Reject any of these in judge-facing text (`checkBlindingHygiene` and
`checkBlindingProblems` in `factory/scripts/blinding-hygiene.ts`):

- the words `eval`, `candidate`, `rubric`, and `judge`, in any case;
- unstripped branch metadata: `refs/heads/...` or `branch: ...`;
- commit metadata: a full 40 character SHA, or a short SHA after `commit`, `sha`,
  or `rev`;
- reviewer or author notes, such as `reviewer notes` or `author:`.

Label arms by a neutral token such as `A` and `B`. Strip metadata from outputs
before the judge reads them. Rewrite the text rather than weakening a check.

## Judge separation

A judge from the worker's family shares its training and prefers its style.
When the scoring is `scoredBy: "judge"`, record `judgeModel` and `workerModel`
(or `judgeVendor` and `workerVendor`) beside `selfTest`. The families come from
`factory/scripts/model-catalogue.ts` (`familyOf`). Same family is refused. Pick
the judge with:

```bash
bun "${FACTORY_ROOT}/scripts/model-catalogue.ts" second-family <tier> <inventory.json>
```

Set `strictHygiene: true` in the plan, or `requireCrossVendorJudge: true` on the
scoring, to make the judge model mandatory. The worker defaults to the plan's
`model`. A model with no catalogue family cannot prove separation and is refused.

## Order bias and verbosity

Judge each pair twice with the answers swapped and record it under
`pairwiseJudgments`: `caseId`, `orderABWinner`, `orderBAWinner`, and optionally
`baselineChars` and `candidateChars`. When the two orders disagree, the pair is
an order-flip tie, never a candidate win. The result lists them in
`pairwise.orderFlipTies`.

When the median candidate to baseline length ratio over the candidate wins is at
least 1.5, the result carries a `verbosityBiasWarning` and the evaluation fails.
Rerun with a length-controlled judgment or a shorter candidate.

## Negative control

Add a `negativeControl` arm beside `candidate` in every plan pair: a tree known
to be inert or known to be bad, with the same run count and fixed inputs. It
must not score. If its median utility beats the baseline or reaches the 0.90
bar, the eval is broken or gameable and the evaluation fails with that reason,
whatever the candidate scored. The result's `negativeControl` entry records the
ratio. The control tree must differ from the baseline and the candidate tree.

## Transcript adherence and contamination

Run the audit on each arm's exported transcripts after the arm finishes. It
reads the recorded tool events, so it costs the run nothing:

```bash
bun "${FACTORY_ROOT}/scripts/transcript-cost.ts" <transcript.json>... \
  --required-file <skill-or-reference-path> --strict-adherence \
  --arm <baseline|candidate|ablation|negative-control> \
  --own-root <arm-tree> --forbidden-root <other-arm-tree>
```

- **Adherence.** Each required path is reported as opened or unopened, with
  `adherenceRatio` (opened over required). A read or a shell file print counts.
  A path matches by equality or by a whole trailing path segment, so
  `skills/a/SKILL.md` never matches `skills/a-b/SKILL.md` or a bare `SKILL.md`.
  Unopened files fail the run only with `--strict-adherence`.
- **Contamination.** A read, search, or shell command that touches a
  `--forbidden-root`, or a path with a sibling arm's `baseline`, `candidate`,
  `ablation`, or `negative-control` segment outside the arm's own roots, is a
  violation with its path, tool, event index, and matched root. Any violation
  exits 1 and the arm's score does not count.

Without these flags the output and exit codes are the character-cost report.

## Never

- Tell a judge which arm is the candidate or which branch an output came from.
- Use a judge from the worker's family for a score that gates a candidate.
- Count a pair whose preference flips with the answer order as a win.
- Accept a candidate when the negative control passed.
- Score an arm whose transcript read another arm's artifacts.

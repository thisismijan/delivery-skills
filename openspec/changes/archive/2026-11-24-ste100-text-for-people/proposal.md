## Why

People review everything the delivery skills write: stage replies, questions,
tracker notes, merge-request descriptions, and review findings. Model output
is often long, passive, and full of hedges, so it is slow to review and easy
to misread. ASD-STE100, Simplified Technical English (STE), is a controlled
language that solves this problem for technical documents. It uses short
sentences, one meaning for each word, and active commands.

## What Changes

- `factory/reference/ste100.md` holds the pack's writing rules, adapted from
  the ASD-STE100 writing rules. It also holds a compact block of rules for
  subagent prompts.
- `factory/scripts/ste-check.ts` checks the rules that a script can decide:
  - sentence and paragraph length;
  - the passive voice with an agent, progressive tenses, and contractions;
  - phrasal verbs, a list of long words, and "and/or";
  - two instructions in one sentence.

  It prints JSON and exits 1 when it finds an issue.
- `RUNTIME.md` tells every stage to apply the rules and to check each body
  file before a note, a reply, or a merge-request description.
- `CONVENTIONS.md` adds the rule to the human-facing output rules.
- Six prompts whose text reaches people carry the compact block word for
  word:
  - `holdout-reviewer`, `first-pass-reviewer`, `ticket-assessor`,
    `feasibility-analyst`, and `groom-writer`;
  - the review lenses.

## Capabilities

### New Capabilities

- `ste-writing`: text for people follows Simplified Technical English rules,
  and a checker finds the problems that a script can decide.

### Modified Capabilities

None.

## Impact

New files `factory/reference/ste100.md`, `factory/scripts/ste-check.ts`, and
their tests. Changes to `RUNTIME.md`, `CONVENTIONS.md`, six prompts, and
`docs/reference.md`. No stage skill changes size. The checker is a required
self-check, not an adapter gate. A heuristic must not block a correct note.

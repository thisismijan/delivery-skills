# Proposal: Strict two-turn non-anchoring policy for structured choice widgets

## Why

Some hosts offer clickable structured choice widgets, which make a human decision faster to answer than a free-text reply. Standard widget patterns mark one option as recommended or pre-selected, which anchors the operator before they weigh the trade-offs. The human decision brief already withholds the recommendation until after the operator chooses, but it says nothing about widgets, so an agent on such a host can either skip the faster control or use it in a way that breaks the non-anchoring rule. The contract needs one rule that allows widgets while keeping two-turn non-anchoring on every host.

## What Changes

- Update `skills/delivery/reference/decision-brief.md` so the choose phase may use a host-native structured choice widget, and so no recommendation label, default or pre-selected option marker, visual highlight, preferential ordering, or leading confirmation wording appears in the widget or the surrounding prose before the operator submits a choice.
- State that a widget submission is the operator's pick and not the settled choice. The follow-up turn reveals the withheld recommendation, its assumptions, and what would change it, and offers keep or switch. The settled choice is recorded only after the operator answers keep or switch.
- State the fallback: a host whose widget forces a default, highlight, or recommended label gets a plain numbered list of options instead.
- Point `skills/delivery/reference/async-answers.md` at the same rule.
- Remove five pre-pick preference cues that conflict with the rule: the status entry's recommendation list, the work-item provider choice that recommends then asks for confirmation, auto's "name the option they should pick", discovery's recommend-one step before the pick, and improve's "Recommended: yes" install question.
- Describe the behaviour for operators in `docs/workflow.md`.
- Add the `human-decision-context` requirements that state the rule, and pin them in repository workflow-contract tests.

## Capabilities

### Modified Capabilities

- `human-decision-context`: structured choice widgets are permitted in the choose phase under strict two-turn non-anchoring, and a widget pick is confirmed by a reveal and a keep or switch answer before it is recorded.

## Impact

- Updates `skills/delivery/reference/decision-brief.md` and `skills/delivery/reference/async-answers.md`. Neither file has a size ceiling of its own; the ceilings in `factory/skill-size-ceilings.json` are unchanged and keep passing.
- Updates `skills/delivery/reference/entries.md`, `skills/delivery/reference/work-item-choice.md`, `skills/delivery/workflows/auto.md`, `skills/delivery/workflows/discovery.md`, and `skills/delivery/workflows/improve.md` (each reworded without growing, ceilings unchanged), and `docs/workflow.md`.
- Adds tests to `skills/delivery/checks/delivery-specs.test.ts` and `factory/scripts/workflow-contracts.test.ts`.
- The generic boundary holds: the new text names no host, vendor, or product.
- Out of scope: building custom widget components, changing the one-question-per-turn grilling loop in grooming, and changing how settled decisions are persisted in ledgers or decision logs.

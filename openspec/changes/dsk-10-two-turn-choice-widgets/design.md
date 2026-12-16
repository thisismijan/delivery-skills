# Design: Strict two-turn non-anchoring policy for structured choice widgets

## Context

`skills/delivery/reference/decision-brief.md` is the one place that defines how an escalated human decision is asked. It has two turns: a choose phase with options and trade-offs and no recommendation, then an after-they-choose turn that reveals the withheld recommendation and lets the operator change. `skills/delivery/reference/async-answers.md` repeats the two-turn shape for hosts where the operator replies later. Grooming and the conductor point at the brief by name, so a change to the brief reaches every stage.

The brief is silent on host-native structured choice widgets. Such widgets usually carry a recommended or default marker and a confirm-style prompt, which put the preferred answer in front of the operator before they choose.

## Goals / Non-Goals

**Goals:**
- Permit a host-native structured choice widget in the choose phase.
- Forbid every pre-pick signal of a preferred answer, in the widget and in the prose around it.
- Require the reveal turn after a widget submission, with keep or switch, before the choice is recorded.
- Pin the rule in repository checks without adding a size ceiling problem or a host name to generic files.

**Non-Goals:**
- Building widget components, changing grooming's one-question-per-turn loop, or changing where settled decisions are recorded.

## Decisions

### Decision 1: The rule lives in the decision brief reference, not in `SKILL.md`

The delivery `SKILL.md` already says to read and follow the brief before escalating, so the rule is loaded exactly when it applies. The reference has no ceiling, so the delivery `SKILL.md` and every ceilinged file stay unchanged. The alternative of adding the rule to each stage that asks was rejected because it would duplicate the rule and risk drift.

### Decision 2: The forbidden signals are listed by kind, not by product

The text forbids a recommendation label, a default or pre-selected option, a visual highlight, an ordering or wording that implies a preference, and leading confirmation wording such as a question to which "yes" accepts a hidden pick. It describes the widget as "a host-native structured choice widget" so it names no host. The generic boundary test keeps vendor and host names out.

### Decision 3: A widget pick is a pick, not a settlement

The follow-up turn reveals the recommendation, assumptions, and change conditions, and asks keep or switch. The settled choice is recorded only after that answer. This keeps the existing recording rule and adds only an ordering constraint, so no ledger or decision log format changes. The follow-up keep or switch question may itself be a widget, with neither answer marked as a default.

### Decision 4: Fallback to a plain list

When a host widget cannot present options without a default, highlight, or recommended label, the brief says to use a plain numbered list in the message. That keeps non-anchoring unconditional rather than best effort.

## Test seams

- **Seam A, the decision brief text read by `skills/delivery/checks/delivery-specs.test.ts` in its existing human decision context group.** This is the existing seam for the brief. It catches the brief losing widget permission, any forbidden signal, the reveal fields, the keep or switch ordering, the fallback, or the async-answers pointer. It misses how a host renders a widget, which only a live session shows.
- **Seam B, `factory/scripts/workflow-contracts.test.ts`.** It already pins conductor and groom wording about the brief. It catches the conductor, grooming, and async answers texts drifting from the two-turn rule, and that the skill-size ceilings still hold with the brief loaded by reference. It does not prove an agent follows the text.

No fake is needed; both seams read repository files.

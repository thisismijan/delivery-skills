# Spec Delta

## Purpose

Allow a host-native structured choice widget to carry a human decision while keeping the two-turn non-anchoring rule on every host.

## ADDED Requirements

### Requirement: Structured choice widgets are permitted in the choose phase
When an escalated human decision is asked on a host that offers a native structured choice widget, the delivery system SHALL permit that widget in the choose phase to present the viable options and carry the one final question.

#### Scenario: A host offers a structured choice widget
- **GIVEN** an escalated human decision on a host that offers structured choice widgets
- **WHEN** the choose phase renders the options
- **THEN** the workflow permits a structured choice widget that names every viable option and asks exactly one final question

### Requirement: No pre-pick signal of a preferred option
Before the operator submits a choice, the delivery system SHALL NOT show a recommendation label, a default or pre-selected option marker, a visual highlight, an ordering or wording that implies a preference, or leading confirmation wording, either inside a structured widget or in the surrounding prose.

#### Scenario: Options carry no preference signal
- **GIVEN** a choose phase that renders options in a structured widget
- **WHEN** the widget and the surrounding prose are written
- **THEN** no option is labelled recommended, default, or suggested, no option is pre-selected or highlighted, and the options are described with the same fields

#### Scenario: The question does not lead
- **GIVEN** a choose phase that asks its final question
- **WHEN** the question is worded
- **THEN** it names every option and is not a confirmation of one option that "yes" would accept

#### Scenario: The widget cannot be neutral
- **GIVEN** a host widget that forces a default, a highlight, or a recommended label
- **WHEN** the choose phase renders the options
- **THEN** the workflow uses a plain numbered list of options instead of that widget

### Requirement: A widget pick is revealed and confirmed before it is recorded
After the operator submits a choice through a structured widget, the delivery system SHALL send a follow-up turn that reveals the withheld recommendation, its key assumptions, and the evidence that would change it, and that offers keep or switch. It SHALL record the settled choice only after the operator answers keep or switch.

#### Scenario: The follow-up reveals the withheld judgment
- **GIVEN** an operator who submitted a choice through a structured widget
- **WHEN** the follow-up turn runs
- **THEN** it reveals the recommendation, its assumptions, and the change conditions, and offers keep or switch

#### Scenario: The choice is not recorded before keep or switch
- **GIVEN** a follow-up turn that has offered keep or switch
- **WHEN** the operator has not yet answered
- **THEN** the settled choice is not recorded

#### Scenario: Keep or switch settles the choice
- **GIVEN** a follow-up turn that has offered keep or switch
- **WHEN** the operator answers keep or switch
- **THEN** the choice standing after that answer is recorded as the settled choice

### Requirement: Repository checks pin the strict two-turn widget rule
The repository workflow-contract and skill-size checks SHALL verify the structured widget permission, the forbidden pre-pick signals, and the post-pick reveal with keep or switch, and SHALL pass every skill-size byte ceiling.

#### Scenario: The rule is pinned by the checks
- **GIVEN** the repository workflow-contract and skill-size suites
- **WHEN** they run
- **THEN** they fail if the decision brief loses widget permission, any forbidden pre-pick signal, the reveal fields, or the keep or switch ordering, and they pass every skill-size ceiling

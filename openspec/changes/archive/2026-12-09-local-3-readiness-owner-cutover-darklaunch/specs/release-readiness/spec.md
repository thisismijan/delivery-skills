## ADDED Requirements

### Requirement: The readiness brief SHALL name an operational owner with unilateral rollback authority

The readiness rollout plan and brief SHALL name an operational owner who monitors the release, owns the runbooks, and holds unilateral authority to trigger rollback without a meeting. When no owner is recorded in the repository's runbooks or by the operator, the brief SHALL say the owner is to be confirmed and list it as a step only a person can do. The stage SHALL NOT trigger rollback itself.

#### Scenario: Brief names the owner and the authority
- **WHEN** a readiness brief is written for a release with a recorded owner
- **THEN** it names who monitors the release and owns the runbooks
- **AND** it states that owner has unilateral rollback authority without a meeting

#### Scenario: No recorded owner is not invented
- **WHEN** neither the runbooks nor the operator name an owner
- **THEN** the brief says the owner is to be confirmed
- **AND** it lists naming the owner as a step only a person can do

### Requirement: The readiness brief SHALL specify in-flight cutover handling for stateful or one-way changes

For a stateful or one-way change, the rollout plan and brief SHALL state how in-flight requests, jobs, or records are handled across the cutover window. A stateless two-way change SHALL omit the section.

#### Scenario: Stateful change states cutover handling
- **WHEN** a readiness brief is written for a stateful or one-way change
- **THEN** it states how in-flight requests, jobs, or records are handled across the cutover
- **AND** it states the trigger and steps for rollback alongside it

#### Scenario: Stateless two-way change omits cutover
- **WHEN** a readiness brief is written for a stateless two-way change
- **THEN** it has no in-flight cutover section

### Requirement: Discovery baselines SHALL flow into the watch list and the post-merge Signals table

Readiness SHALL read the discovery one-pager's baseline metrics when the ledger links one and carry each value onto the matching watch-list row as its baseline. A signal with no discovery baseline SHALL be marked as a pre-deploy baseline to record before rollout. Post-merge verification SHALL carry the baseline into the `Before` column of the Signals table and SHALL record a signal it cannot read as unread, never as healthy.

#### Scenario: Baseline carried into the watch list
- **WHEN** the linked discovery one-pager records a baseline for a signal
- **THEN** the readiness watch list row for that signal shows the baseline value

#### Scenario: Missing baseline is marked for recording
- **WHEN** discovery recorded no baseline for a watched signal
- **THEN** the watch list marks a pre-deploy baseline to record before rollout
- **AND** no number is guessed

#### Scenario: Post-merge Signals table uses the baseline
- **WHEN** post-merge verification compares a watched signal before and after deploy
- **THEN** the `Before` cell carries the readiness baseline, or says unread when it cannot be read

### Requirement: Post-merge verification SHALL support optional dark-launch verification

For a high-risk or non-deterministic behaviour that was dark launched, post-merge verification SHALL compare the dark-launch outputs with live behaviour on the same inputs and the same rubric, SHALL NOT act on dark-launch outputs, and SHALL state the evidence required to widen exposure or reduce human review. It SHALL recommend only and SHALL NOT roll back, deploy, or change a flag. The wording SHALL use "dark launch" and SHALL NOT use "shadow mode".

#### Scenario: Both behaviours graded on one rubric
- **WHEN** a dark-launched change is verified
- **THEN** dark-launch and live outputs are graded on the same rubric and reported side by side
- **AND** no dark-launch output is acted on

#### Scenario: Evidence to widen exposure is stated
- **WHEN** the dark-launch comparison is reported
- **THEN** the report states the sample size, score, and failure count required to widen exposure or reduce human review
- **AND** says whether the evidence so far meets them

#### Scenario: No rubric is inconclusive
- **WHEN** a dark launch has no rubric to grade against
- **THEN** the result is inconclusive

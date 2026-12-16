# Spec Delta

## Purpose

Export deterministic, schema-validated, read-only snapshots of run status, pinned review summaries, and release-readiness briefs from disk files, and guide visual artifact surfaces to present them without becoming a source of truth.

## ADDED Requirements

### Requirement: The view exporter prints a schema-validated snapshot without writing
For `status`, `review`, and `readiness`, the exporter SHALL read the run ledger under `.delivery/runs/` and the pinned artifacts under `.review/`, print one JSON snapshot that validates against its schema, and write no file. Identical files SHALL give byte-identical output.

#### Scenario: A status snapshot lists the run and its keys
- **GIVEN** a repository with one run ledger that has a Keys table
- **WHEN** the exporter runs the status view
- **THEN** it prints a snapshot that validates against the status schema and lists each key with its title, stage, change, blockers, and status

#### Scenario: A review snapshot reports both pinned passes
- **GIVEN** a merge request with a max-pass and an approach-pass pinned at the expected head
- **WHEN** the exporter runs the review view for that head
- **THEN** it prints a snapshot that validates against the review schema, marks both passes current, and reports the same decision the Stage 3 readiness helper gives for those files

#### Scenario: A readiness snapshot reports the pinned brief
- **GIVEN** a readiness brief pinned at the expected head
- **WHEN** the exporter runs the readiness view for that head
- **THEN** it prints a snapshot that validates against the readiness schema with the GO or NO-GO the brief states and the brief's sections

#### Scenario: The export changes nothing on disk
- **GIVEN** a repository with delivery and review artifacts
- **WHEN** the exporter runs any view
- **THEN** every file and directory under the repository is unchanged afterward

#### Scenario: Equal files give equal output
- **GIVEN** the same files
- **WHEN** the exporter runs the same view twice
- **THEN** both outputs are byte-identical

### Requirement: Missing, malformed, or head-mismatched evidence is marked and never given a verdict
When review or readiness evidence is absent, unreadable, malformed, or pinned to a different head, the exporter SHALL mark it `missing`, `malformed`, or `stale`, SHALL leave the verdict `null`, and SHALL exit non-zero. Unusable input SHALL fail closed with no snapshot.

#### Scenario: Absent review artifacts are marked missing
- **GIVEN** a merge request with no pinned review artifacts
- **WHEN** the exporter runs the review view
- **THEN** both passes are `missing`, the decision is `null`, and the exit code is 3

#### Scenario: A pass pinned to another head is stale
- **GIVEN** review artifacts whose marker names a head other than the expected head, or that are pinned only at an older head folder
- **WHEN** the exporter runs the review view
- **THEN** the affected pass is `stale`, older heads are listed, the decision is `null`, and the exit code is 3

#### Scenario: A malformed pass is marked malformed
- **GIVEN** a pinned pass with no valid trailing marker or no verdict line, or a file that is a symbolic link or too large
- **WHEN** the exporter runs the review view
- **THEN** that pass is `malformed`, the decision is `null`, and the exit code is 3

#### Scenario: A blocking review is reported as written
- **GIVEN** current passes where the max-pass verdict is BLOCK
- **WHEN** the exporter runs the review view
- **THEN** both passes are current, the decision is stay-draft with the helper's reason, and the exit code is 0

#### Scenario: Readiness evidence that is missing, stale, or malformed gives no verdict
- **GIVEN** no readiness brief, a brief whose commit stamp does not match the expected head, or a brief with no verdict line
- **WHEN** the exporter runs the readiness view
- **THEN** the brief is `missing`, `stale`, or `malformed`, the verdict is `null`, and the exit code is 3

#### Scenario: Unusable input fails closed
- **GIVEN** no run ledger, two run ledgers without a run id, an invalid head or merge request number, or an unresolvable head
- **WHEN** the exporter runs
- **THEN** it prints nothing on standard output, says why on standard error, and exits 1

### Requirement: Exported text never carries a likely secret
Free text copied from a ledger or brief into a snapshot SHALL be replaced by a fixed withheld marker when it looks like it carries a secret.

#### Scenario: A secret-looking stop line is withheld
- **GIVEN** a ledger stop line that contains a credential assignment
- **WHEN** the exporter runs the status view
- **THEN** the snapshot shows the withheld marker and not the line

### Requirement: Presentation guidance keeps disk files authoritative and stays vendor-neutral
Generic delivery references SHALL tell a visual artifact surface to build each view from the exporter's snapshot, to keep disk files as the only source of truth, to show missing, stale, and malformed evidence as such, and never to invent or upgrade a verdict. The guidance SHALL name no host, vendor, forge, or tracker.

#### Scenario: The guidance states the source-of-truth and fail-closed rules
- **GIVEN** the generic artifact view reference
- **WHEN** it is read
- **THEN** it names the exporter command, says disk files stay authoritative and the view is a derived copy, says evidence that is not current is shown as it is, and forbids a view from inventing or upgrading a verdict

#### Scenario: The guidance is reachable and within the boundary
- **GIVEN** the delivery help reference and the generic boundary
- **WHEN** the generic boundary and skill-size checks run
- **THEN** the help reference points at the guidance, no host product name appears in a generic file, and every skill-size byte ceiling passes

### Requirement: Repository checks pin the exporter and the guidance
The repository tests SHALL fail when the exporter loses a view, an evidence state, the read-only guarantee, the fail-closed exits, or when the guidance loses a rule.

#### Scenario: The behaviour is pinned by the checks
- **GIVEN** the repository test suites
- **WHEN** they run
- **THEN** they fail if the exporter writes a file, invents a verdict from non-current evidence, or the guidance loses a rule, and they pass every skill-size ceiling

### Requirement: The readiness brief comes from a file the operator or host saved
No workflow writes the readiness brief to disk. The `readiness` view SHALL read a brief that the operator or host saved at `.review/mr-<iid>/<full-head-sha>/readiness.md`, and SHALL mark the evidence `missing` when none was saved.

#### Scenario: No saved brief gives a missing readiness snapshot
- **GIVEN** no file at `.review/mr-<iid>/<full-head-sha>/readiness.md`
- **WHEN** the exporter runs the readiness view for that head
- **THEN** it marks the readiness evidence `missing`, leaves the verdict `null`, and exits 3

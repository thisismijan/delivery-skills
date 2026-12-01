## ADDED Requirements

### Requirement: A session-tool read SHALL return a markdown-rendered Jira description as written

When a session tool returns a Jira issue whose description it rendered as markdown (`appliedContentFormat` is `markdown`), normalization SHALL undo markdown backslash escapes of ASCII punctuation in the description before returning the work item, so the body holds the text its author wrote. It SHALL leave backslashes inside code spans and fenced code blocks unchanged. A description not reported as markdown SHALL be returned unchanged.

#### Scenario: Escaped checkbox lines read as checkboxes
- **WHEN** a markdown-rendered description holds `\- \[ \] Given ...` and `* \[x\] Given ...`
- **THEN** the work item body holds `- [ ] Given ...` and `* [x] Given ...`

#### Scenario: Code keeps its backslashes
- **WHEN** a markdown-rendered description holds a code span or fenced block containing backslashes
- **THEN** those backslashes are unchanged in the work item body

#### Scenario: A description not rendered as markdown is unchanged
- **WHEN** the payload does not report the description as markdown
- **THEN** the work item body equals the description, backslashes included

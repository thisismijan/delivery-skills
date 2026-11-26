## ADDED Requirements

### Requirement: The retro surfaces papercut counts without inventing tokens

When papercuts exist for the run's keys, the retro SHALL report the count and the top friction groups by `scriptOrSkill` and `severity`. It SHALL NOT invent a token or cost figure from papercuts. When no papercuts exist, the retro SHALL say so in one line.

#### Scenario: Papercuts are summarised

- **WHEN** a run has papercut reports under the state root
- **THEN** the retro shows their count and top groups by scriptOrSkill
- **AND** does not present those counts as token savings

#### Scenario: No papercuts

- **WHEN** a run has no papercut reports
- **THEN** the retro states that no papercuts were filed

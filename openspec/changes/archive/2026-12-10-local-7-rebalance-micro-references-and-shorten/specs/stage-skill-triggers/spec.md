## ADDED Requirements

### Requirement: Skill frontmatter descriptions stay within the always-on pack budget
All eight skills in the pack (`address-comments`, `code-review-max`, `delivery`, `draft`, `execute`, `groom`, `mr-review`, and `openspec-archive`) SHALL carry concise frontmatter `description` values that satisfy every portable-metadata, trigger (`Use when`), and non-trigger (`Not for`) rule while keeping each individual description at or below 280 characters and the combined description length across all eight skills at or below 1,600 characters.

#### Scenario: Pack-wide description budget and contracts pass
- **GIVEN** the frontmatter `description` values of all eight `skills/*/SKILL.md` files in the pack
- **WHEN** the skill metadata and workflow contract tests run
- **THEN** every skill passes `skillMetadataIssues` and its trigger and non-trigger contract rules, each description is at most 280 characters, and the total description character count across all eight skills is at most 1,600 characters

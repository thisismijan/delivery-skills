# Codex skill overlay

Generic `SKILL.md` files keep only portable frontmatter (`name` and
`description`). Codex discovers skills from `~/.agents/skills/<name>/SKILL.md`
(and repository `.agents/skills/<name>/SKILL.md`), loading `SKILL.md` when a
skill is invoked explicitly or matched by description.

Map the host invocation input to "the skill arguments" in the generic skills.
Keep Codex-specific custom agent TOML configuration and hook definitions in
this adapter rather than in core files.

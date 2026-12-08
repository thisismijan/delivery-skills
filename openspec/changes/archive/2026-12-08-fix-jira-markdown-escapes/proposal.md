# Proposal

## Why

`/draft` could not assess any Jira story whose acceptance criteria were written
as checkboxes. The session tool returns a description rendered as markdown with
every markdown character escaped, so a checkbox line reads `\- \[ \]`, and a
`- [ ]` list the author wrote reads `* \[ \]`. `verify-ticket.ts` accepts only a
literal `- [ ]` line, so a well-formed ticket routed to `clarify` ("Missing
acceptance criteria"), or to a split for a different reason first. MDF-6976 in
the modernisation-dark-factory repository hit both on 2026-12-01.

## What Changes

- When the session tool reports a Jira description rendered as markdown,
  normalization undoes markdown backslash escapes before the work item is
  returned, leaving code spans and fenced blocks untouched.
- The ticket verifier counts a checkbox line written with any markdown bullet
  marker (`-`, `*` or `+`).

## Capabilities

### Modified Capabilities

- `jira-work-items`: a session-tool read returns the description as its author
  wrote it.
- `cost-efficient-routing`: the structural ticket check accepts every markdown
  bullet marker on a checkbox line.

## Impact

`factory/scripts/mcp-normalize.ts`, `factory/scripts/verify-ticket.ts` and their
tests. No other provider's read changes: the unescape runs only for a Jira-shaped
payload that says it was rendered as markdown.

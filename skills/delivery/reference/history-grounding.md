# History-first grounding (`/why`)

Before you propose a plan or a hypothesis about code that looks surprising, trace why it exists. The record often holds a trade-off or constraint that the code alone hides. Use read-only sources, in this order, and stop when the question is answered:

1. **Specs and archived changes:** `openspec/specs/` and `openspec/changes/archive/` (`proposal.md`, `design.md`), newest first. Read only the ones that share the area's domain terms.
2. **Commit history:** `git log` and `git blame` on the touched paths and symbols, when read-only shell is available. Without shell, use the change descriptions or notes in your context.
3. **Change discussion:** the discussion and review rationale of past change requests that touched the area, read from the forge with read-only access. Without forge access, use only the discussion notes in your context. Never fetch with a write-capable tool.

## What to record

- Cite each source by path, commit, or change request, and quote the authors' stated reason.
- Name past trade-offs, rejected options, and constraints explicitly. Mark your own inference as inference.
- If the record is silent or you cannot reach a source, say so. Do not guess a rationale.

## How to use it

- Do not recommend undoing a decision that the record shows was intentional unless you state what changed since. Surface the conflict to the operator instead.
- Do not form a hypothesis that history already disproved. Cite the disproof.

## Boundaries

- This protocol grants no tool. Read-only agents keep `Read`, `Grep`, and `Glob` and take discussion history only from context. Never add a write tool to an explorer or debugger to reach history.
- Reading history never edits files, commits, posts a comment, or changes forge or tracker state.

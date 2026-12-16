# When the operator answers asynchronously

Read this before you ask the operator anything in a session where they reply
in a later follow-up instead of at once, as in a cloud agent.

When you ask the operator anything there:

- Ask every question whose answer does not depend on another answer in one
  numbered list. Do not drip one question per turn.
- A real choice uses the **Human decision brief** choose phase: options,
  context, and trade-offs, with no recommendation. After the operator answers,
  send one follow-up that reveals the withheld recommendation for each choice
  and offers a change. A structured choice widget follows the same two turns
  (see `decision-brief.md`): no preference signal before the pick, keep or
  switch after.
- End the turn after asking. The reply resumes the run from the ledger.

A stage's own questions, such as groom's grilling, keep that stage's style.

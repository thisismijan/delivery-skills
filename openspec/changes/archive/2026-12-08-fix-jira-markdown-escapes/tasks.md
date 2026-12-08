## 1. Tests first

- [x] 1.1 Test: a markdown-rendered Jira description has its escapes undone, except in code (`factory/scripts/mcp-normalize.test.ts`)
- [x] 1.2 Test: a Jira description not rendered as markdown keeps its backslashes (`factory/scripts/mcp-normalize.test.ts`)
- [x] 1.3 Test: a criterion written with any markdown bullet marker counts (`factory/scripts/verify-ticket.test.ts`)

## 2. Implementation

- [x] 2.1 Undo markdown backslash escapes outside code for a markdown-rendered Jira description (`factory/scripts/mcp-normalize.ts`)
- [x] 2.2 Accept `-`, `*` and `+` bullet markers on checkbox lines (`factory/scripts/verify-ticket.ts`)

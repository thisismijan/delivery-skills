# Design: Guard native host PR tools and reconcile single-MR handoff

## Context

`commandFromPayload` in `factory/scripts/commit-guard.ts` turns any non-shell tool call into the text `<tool name> <encoded input>` and `evaluateCommand` matches that text against CLI, API, and MCP patterns. A native host pull request tool carries its verb in a structured `action` field and its target state in a `status` field. Text patterns written for `gh`, `glab`, and MCP tool names never match them, so a close through that tool is allowed today. A text pattern on the encoded input would also match the words in a pull request description, such as a body that quotes a merge command.

The Cursor adapter already installs the guard on `preToolUse`, which covers native tools, so no hook registration changes.

The same tool records the pull request it creates with the host. Execute's re-entry reference already says to look up an open change with `forge-provider.ts find` and never open a duplicate, but the rule is prose, and a host that registers the change itself gives a second source of truth that the prose does not reconcile.

## Goals / Non-Goals

**Goals:**
- Deny close, malformed, unknown, and auto-merge native payloads with the human-owned reason.
- Allow create, update, CI status, and an `open` status when the text carries no attribution.
- Make the "update, never duplicate" decision a script with a fixed answer set.

**Non-Goals:**
- Allowing auto-merge, changing `forge-provider.ts land`, or adding a forge provider.
- Teaching the guard about other native tools. Only the pull request tool is named.
- Reading the host's registration store. The caller passes the registered refs in.

## Decisions

### Decision 1: Decide the native tool structurally, before the text patterns

`commit-guard.ts` exports `nativePullRequestDecision(toolName: string, toolInput: unknown): GuardResult | undefined` and `evaluatePayload(raw: string): GuardResult`. `undefined` means the tool is not the native pull request tool. A tool is native when its name, lower-cased with every character that is not a letter or digit removed, ends in `managepullrequest`. Any host or server prefix and any separator style match, and a name such as `ManagePullRequestLabels` does not.

`commandFromPayload` keeps its `Payload` shape and gains an optional `verdict` on the ok branch. For a native tool it sets `verdict` to the structural decision, so the hook entry point and `evaluatePayload` use that verdict and skip the text patterns. Skipping them is deliberate: the description text is judged for attribution only, never as a command. Every other tool takes the existing path unchanged.

The decision, in order:
1. The input is a JSON string or an object (the existing decoding rule). Anything else is denied.
2. The `action` must be a string. A missing, non-string, or unknown action is denied. Known actions are `create_pr`, `update_pr`, `get_ci_status`, and `set_pr_status`.
3. Keys compare in a normal form: lower case with every character that is not a letter or digit removed, so `auto_merge`, `autoMerge`, and `Auto-Merge` are one key. The scan walks the whole input, nested objects and arrays included, to a depth of six. A payload nested deeper is denied because the guard cannot read it.
4. In that scan, a key that contains `automerge` or starts with `merge` or `enablemerge` is denied when set (any value but `false`, `null`, or an empty string), except the settings keys that start with `mergecommit`, `mergemessage`, `mergetitle`, `mergemethod`, or `mergestrategy`. A key that starts with `close` or `abandon` is denied when set. A `status`, `state`, or `stateevent` key is denied unless it holds the string `open`. A second spelling of one key that disagrees with the first is therefore denied. `set_pr_status` also requires the exact `status` key to be the string `open`, so a missing status is denied for that action only.
5. For `create_pr` and `update_pr`, a title or body that credits an AI or tool is denied with the existing attribution reason, using the same credit patterns as shell commits.
6. Otherwise allow.

Every denial in steps 1 to 4 uses the existing human-owned merge and close reason, so callers match one reason for every merge or close boundary.

- **Alternative rejected:** add text patterns for `ManagePullRequest` and `closed` to `REFUSALS`. It mis-fires on descriptions that quote a command, cannot see a missing or non-string status, and cannot tell an `open` status from a close.
- **Alternative rejected:** deny every `set_pr_status`. The ticket names close and malformed payloads as the denials, and an explicit `open` is not a merge or close.

### Decision 2: Reconciliation is a pure function with a thin command line

`factory/scripts/change-publication.ts` (new) exports `reconcileChangePublication(input): PublicationDecision` and the zod `ReconcileInput`. The input is `{ sourceBranch, registered, find }` where `find` is the `ForgeFindResult` that `forge-provider.ts find` prints and `registered` lists the change refs or URLs the host reports as already registered for the branch (default empty). The result is `{ action: "create" }`, `{ action: "update", ref, draft }`, or `{ action: "escalate", reason }`.

Open changes are those in `find` with state `open` and source branch equal to `sourceBranch`. Rules, in order:
1. More than one open change: `escalate`.
2. A `registered` entry that is neither the open change's ref nor its URL: `escalate`. Entries compare after trimming spaces, dropping a leading `#` or `!`, and dropping trailing slashes. The script has no flag for a native host: a host without native registration passes an empty list, so the rule holds on every host and the script has one failure path fewer. This covers a registered change that is closed, merged, or missing, and a registered change that differs from the open one.
3. Exactly one open change: `update` with its ref and draft flag.
4. None: `create`.

`create` is therefore reachable only when no open and no registered change exists. The command line is `change-publication.ts reconcile <input.json>`. It prints the decision as JSON and exits 0 for `create` and `update`, 3 for `escalate`, 1 for unreadable or invalid input, and 2 for a usage error. `update` means push the branch, record the ref, refresh the description with the host's own change update tool when it has one, post the notes once as after a create, and leave the draft state to Stage 3. It never calls `create`.

### Decision 3: Workflow text stays host-neutral and small

`skills/execute/reference/re-entry.md` gains the reconcile step beside the existing find step. It says that step 3a only records the answer and pushes nothing, because the holdout review has not approved yet. It says that at step 11 the agent runs `find` again after the push, writes `reconcile-input.json`, and follows the three answers. `skills/execute/SKILL.md` step 11 gains one sentence that runs the command before "create the draft change" and points at the reference. Both name no product. The Cursor adapter README says that its native pull request tool records the change it creates, so the agent lists the returned URL under `registered`. `skills/execute/SKILL.md` has a size ceiling, so the sentence is short and the ceilings are raised in the same change.

## Test seams

- **Seam A, `evaluatePayload` and `commandFromPayload` in `native-pr-guard.test.ts`, plus the real guard command with each protocol.** This is the existing guard seam. It catches a wrong verdict, a wrong reason, a missed attribution, and a broken protocol output. It misses how a real host builds the payload, which only a live session shows; the payload shapes come from the host tool's documented fields.
- **Seam B, `reconcileChangePublication` and the `change-publication.ts reconcile` command in `change-publication.test.ts`.** It catches the decision table and exit codes with real files. It misses the forge lookup itself, which `forge-provider.ts find` already covers.
- **Seam C, the workflow text checks in `change-publication.test.ts`.** It catches the workflow text or the reference docs losing the exact reconcile command. It does not prove an agent follows the text.

No fake is needed. Seam B takes forge results as data, so tests build `ForgeChange` objects directly.

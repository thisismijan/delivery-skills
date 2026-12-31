# Permissive autonomy

Read this reference when a frozen run contract sets `autonomy: "permissive"`,
when `/address-comments` or Stage 3 considers resolving a review thread, or when
an unattended auto run meets a pause.

## Opting in

`strict` is the default. A contract without `autonomy`, or with
`autonomy: "strict"`, keeps every thread with a person and keeps every pause a
pause. Only the operator's plan approval opts in: the freeze input sets
`"autonomy": "permissive"` and adds `thread-resolve` to `permittedWrites`.
`sdlc-constitution.ts freeze` refuses `thread-resolve` without permissive
autonomy. Changing autonomy later is a scope change: a new plan version, a
recorded reason, and a new approval.

## Gated thread resolution

The factory resolves a thread only with:

```
bun "${FACTORY_ROOT}/scripts/forge-provider.ts" resolve-thread "<resolve-input.json>"
```

The input names `ref`, `discussionId`, `headRevision`, `ticketKey`,
`runContractPath`, `evidencePath`, and `"approved": true` (a dry run sets
`"dryRun": true` instead). The evidence file, written under `.review/` by the
coordinator, is version 1 and records the thread, the head, the `addressed`
reply (`kind` of `fix`, `answer`, or `dispute`, its `revision`, `noteId`, and
`at`), and each later review pass (`reviewer` of `code-review-max` or
`mr-review`, `headRevision`, `verdict`, `blockingFindings`,
`safetyFloorViolations`, `at`).

The gate reads the change and its threads fresh from the forge and resolves
only when every check holds at one head:

1. The contract checks for `address-comments` and the ticket, sets
   `autonomy: "permissive"`, and permits `thread-resolve`.
2. The change is open and its head equals `headRevision`; threads were read at
   that head.
3. The thread exists, is unresolved, and holds the addressing reply at that
   head. A reply that disputes the comment never resolves; a person decides.
4. A `code-review-max` pass and an `mr-review` pass ran at that head after the
   reply, both `ready`, with zero blocking findings and zero safety-floor
   violations.
5. No person other than the operator or a factory author replied after the fix.

Any missing, stale, malformed, or contrary evidence stops with plain reasons
and resolves nothing (exit `1`). Session tools never resolve threads, and raw
shell or API resolution stays blocked by the mutation guard. After a
`resolved` result, append a ledger Decision
`resolved thread <discussionId> on !<iid> at <head>` linking the evidence file.

## Unattended continuation

Under permissive autonomy, auto may continue past a reversible, non-blocking
pause it would otherwise ask about (for example a waiting thread already
verified above), appending a Decision naming the pause and why it was safe to
pass. It still stops fail-closed, exactly as under `strict`, on:

- a failed deterministic gate (Commandment 7);
- a Commandment 10 safety floor: security, auth, crypto, validation, data
  protection, or a red zone without its recorded approval;
- an unapproved merge: `land` still needs a person's approval on the forge;
- any human-owned action, a needs-validation acknowledgement, or a risk
  acceptance.

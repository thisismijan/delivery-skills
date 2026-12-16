# Design: Multi-repo workspace resolution and natural-language entry routing

## Context

`skills/delivery/SKILL.md` has two entry-time weaknesses for desktop sessions:

- Phase 1 step 1 says "confirm cwd is a git repo the operator intends", which is a prose instruction with no script behind it. Every repository-scoped command after it (`git rev-parse --show-toplevel`, `work-item-config.ts check`, the ledger) assumes the session directory is the repository.
- Phase 0 is a table of anchored patterns. Text that matches no row is a "full epic", so "what is the status of the run" starts grooming.

`factory/scripts/next-action.ts` already parses the Phase 0 table out of `SKILL.md` to learn the known verbs, and it owns the stop rules (`selectNextAction`). The conductor file is exactly at its recorded byte ceiling (`factory/skill-size-ceilings.json`), so new rules must live in a reference file and in scripts.

## Goals / Non-Goals

**Goals:**
- Resolve the target repository by script, with one question, before any repository-scoped check.
- Route clear plain-language requests onto canonical argument strings so the existing table, `next-action.ts`, and stop rules apply unchanged.
- Fail closed: ambiguous, incomplete, or mutating plain language never selects a stage.
- Net size of `SKILL.md` goes down. No ceiling rises.

**Non-Goals:**
- Cloning, a new lifecycle stage, an approval path other than the slash verb, or a language model in the routing path.
- Routing plain language to draft, execute, groom, address, archive, retro, improve, auto, init, or any other mutating entry.

## Decisions

### Decision 1: Workspace resolution is a script with two operations

`factory/scripts/workspace-repos.ts`:

- `discover <cwd>`: walk up from `<cwd>` for a `.git` directory or file (a linked work tree has a file). Found at `<cwd>` itself, or found above `<cwd>` while `<cwd>` holds no repository: print `{"state":"repo","repoRoot":...}`, exit 0, no question. Found above `<cwd>` while `<cwd>` holds other repositories (a workspace under a dotfiles repository): list the enclosing repository first, then those repositories, and ask once as for the not found case. A `.git` file whose `gitdir:` target does not exist (a pruned or moved linked work tree) is not a repository: walking up to one prints `{"state":"stop","reason":...}` and exits 1, and the scan never lists one. Not found: scan beneath `<cwd>` for repositories and print `{"state":"choose" | "none", "workspace", "candidates", "truncated", "question"}`, exit 3. A directory that is a work tree is always that repository; to work in a nested or sibling repository the operator names its path.
- `resolve <cwd> [<pick> [<listId>]]`: with no `<pick>` and `<cwd>` inside a work tree, print `{"state":"repo","repoRoot":...}` and exit 0. With a `<pick>`, the pick always decides, even inside a work tree, so the operator can name a sibling repository after the pack-clone warning. It selects when `<pick>` is a candidate number, a candidate name, or the path of a directory inside a git work tree, in which case the work tree's root is selected. A leading `~` expands to `$HOME` and a relative path resolves against `<cwd>`. Anything else prints `{"state":"stop","reason":...}` and exits 1. It never asks again. `discover` prints a `listId` (the first 12 hex characters of a SHA-256 over the candidate paths); a numeric pick requires the same `listId` from the current scan, so an answer that arrives in a later follow-up, after the workspace changed, stops instead of selecting a different repository than the one shown. A name or a path is stable and needs no `listId`.

The scan lists a directory as a candidate when it directly holds `.git`, whether that is a directory (a clone) or a file (a linked work tree, the layout of a folder of per-task worktrees). It looks at most two levels below `<cwd>`, never descends into a candidate, skips names that start with a dot and `node_modules`, `vendor`, `dist`, `build`, and `target`, never follows symbolic links (it uses `lstat`), sorts by path, and stops at 25 candidates with `truncated: true`. Each candidate carries `path`, `name` (relative to the workspace), and `hasDeliveryState` (a `.delivery` directory exists) as a hint. The printed object also carries `listId`: the first 12 hex characters of the SHA-256 of the candidate absolute paths, in the printed (sorted) order, joined with a newline. A numeric pick when `<cwd>` is inside a work tree has no list shown, so it stops. A usage error (unknown operation or a missing `<cwd>`) exits 2. Nothing is written, and nothing is cloned. Even one candidate needs an answer, because the repository confirmation before a mutating stage is not optional.

The question is built by the script so every host shows the same text. It never contains a dash used as punctuation.

- **Alternative rejected:** a `git rev-parse` subprocess. A walk-up for `.git` needs no `git` binary, which matters on a host whose `PATH` omits it, and it handles linked work trees.
- **Alternative rejected:** treating a repository root that contains nested repositories as a workspace root. It cannot be told apart from a repository that vendors clones, and asking would put a question in front of every normal session.
- **Alternative rejected:** a persisted "last chosen repository". It is hidden state; the conductor keeps the answer for the session only.

### Decision 2: Entry routing is a deterministic closed grammar in front of the Phase 0 table, and short input that it cannot place fails closed

`factory/scripts/entry-route.ts` exports `routeEntry(text)` and has a CLI (`entry-route.ts "<args>"`) that prints one JSON object. Exit 0 for `canonical`, `natural`, and `prose`; exit 3 for `clarify`; exit 2 for usage.

1. **Canonical check.** It reads the Phase 0 table from `SKILL.md` (through helpers exported from `next-action.ts`), takes only the backticked patterns that start with `^` (the same rule `next-action.ts` uses, so the example literals `ABC-1234` and `740` are never patterns), compiles them, and tests the raw arguments after an optional level word. A match is `{"route":"canonical","args":<unchanged>,"entry":<row entry name>}`. Empty arguments are canonical help. The check runs on the raw text, never on text with politeness words removed, so "please execute DSK-9" is not canonical. Deriving the check from the table keeps one source of truth.
2. **Prose guard.** More than 20 tokens, or more than one line, is `prose`. Pasted epics and long ideas never reach the grammar.
3. **Closed grammar.** Short single-line text is lower-cased. "merge request" and "pull request" become `mr` and `pr` before splitting, and punctuation is removed. Each token is stripped of surrounding punctuation first (`DSK-9.`, `"740"`, `(DSK-9)`). Keys (`^[a-z][a-z0-9]+-\d+$`, case-insensitive, upper-cased in the output) and change numbers (`!740`, `#740`, `740`) become slots. A level word (`min`, `standard`, `max`) in the first position or right after the first trigger or verb word is found with the same `splitLevel` the conductor uses, set aside, and put back in front of the mapped args and of every offered option, so "max review 740" and "review max 740" route to `max review 740`; a level word anywhere else is an unknown word, and two level words make a `clarify` that carries `splitLevel`'s message rather than a thrown error. Politeness prefixes (please, kindly, can you, could you, would you, i want to, i'd like to, i need to, let's, go ahead and, help me, just) are removed from the front. Each real intent has a trigger set, an allowed-word set, and slot rules. A token is accepted when it is a slot, a filler word, or in the allowed set of the single triggered intent; any other token is an unknown word.

   - **Filler (accepted for every intent):** please, kindly, can, could, would, will, you, we, i, me, us, my, our, the, a, an, to, for, of, on, about, with, at, in, is, are, it, its, this, that, now, just, so, what, whats, how, show, give, tell, see, get, check, run, do, does, if, then, up, mr, pr, change, number, no, iid, request, current, latest, and, or.
   - **status:** triggers status, progress, catch, where. Also allowed: going, doing, stand, standing, state, delivery, report, overall.
   - **sessions:** triggers sessions, session. Also allowed: all, active, running, list.
   - **help:** triggers help, commands. Also allowed: available, list, usage.
   - **doctor:** triggers doctor, diagnose, diagnosis, diagnostics, health. Also allowed: readiness, ready, install, installation, setup, environment, runtime, delivery, host.
   - **review:** trigger review. Also allowed: code.
   - **ship:** triggers ship, release, shippable, and ready or readiness when a change number is present and no doctor trigger is. Also allowed: ready, readiness.
   - **Ambiguous word:** ready or readiness with no change number and no doctor trigger names no intent on its own and clarifies between `doctor` and `ship <N>`.

   | Intent | Triggers | Slots | Canonical args |
   |--------|----------|-------|----------------|
   | status | status, progress, catch (up), where | at most one key | `status [KEY]` |
   | sessions | sessions, session | none, or the word all | `sessions [all]` |
   | help | help, commands | none | `help` |
   | doctor | doctor, diagnose, diagnosis, diagnostics, health | none | `doctor` |
   | review | review | exactly one number, at most one key | `review <iid> [KEY]` |
   | ship | ship, release; or ready or readiness together with a number | exactly one number | `ship <iid>` |

4. **Decision rule, with a fail-closed default for short input.**
   - **Exactly one real intent**, every token allowed, slots satisfied: `natural` with the mapped canonical args. The mapped string is re-checked against the Phase 0 table, and a mapping that does not match a row throws, so a grammar bug can never invent an entry.
   - **Two or more real intents, a missing or extra slot, an unknown word, or readiness with neither a number nor a diagnosis word:** `clarify`.
   - **A leading mutating verb.** When the first token after the politeness prefix is draft, execute, build, groom, discover, triage, address, archive, retro, improve, auto, init, verify, merge, land, or close, and the text holds a key or number, `clarify`. When `<verb> <first key or number>` matches a Phase 0 row (`build` counts as `execute`), the question gives that exact command, because typing the slash verb is the approval of the stage. Otherwise the question says that plain language cannot start or approve that step and lists `help`. A stage word that is not the first token is an ordinary unknown word, so "is the draft for DSK-9 done" clarifies rather than being read as a request to draft. With no key or number the text is `prose` only for the verbs that can start an idea (build, draft, discover, groom, improve, execute, triage), so "build a login page" still starts a full epic. For the other verbs (merge, land, close, verify, archive, retro, address, init, auto) no idea can follow, so the text clarifies with the same "plain language cannot start or approve that step" question. The script builds this list from the Phase 0 table, as every verb that is not a routed entry, plus merge, land, and close, so a verb added later is refused by default.
   - **No intent and no leading mutating verb.** Text that holds a key or a change number, or that is a question (ends with `?` or starts with what, where, how, is, are, did, does, do, can, could, or should), is `clarify`; anything else is `prose`. The options are the canonical commands that could apply: for a key, the bare key (resume from the ledger) and `status <KEY>`; for a number, `review <N>` and `ship <N>`; for a question, `status` and `help`. This is the reversal of the fail-open default: a synonym the trigger lists miss ("check DSK-9", "resume DSK-9", "any updates on 740") is asked about, never sent to the full-epic entry.
5. **Clarify output.** One `question` string plus `options`, the canonical commands that could apply, plus `groom <text>` whenever the text may have been an idea. Options are bullets of backticked commands, never numbers, so a reply of `1` is never mistaken for a list position. The conductor asks the question and ends the turn. A reply that is a full canonical command or a fresh request goes through the same entry check; it is an answer to the question, not a new Phase 0 entry otherwise, and a reply that matches none of the offered commands is asked about again only through the same fail-closed check. The conductor never retries on its own.

"Readiness diagnosis" maps to `doctor` (the installed-runtime diagnosis). "Release readiness" and "is change N ready" map to `ship N`. A bare "readiness" with no number and no diagnosis word could be either, so it clarifies.

Stop rules come from the existing path. `entry-route.ts` never calls `next-action.ts` and never carries a stop rule of its own: the conductor feeds the mapped args to the same Phase 0 handling and `next-action.ts`, so the routed request and the slash command are the same input. Resume is deliberately not a natural route: a bare key can continue a stage, so the operator types the key.

- **Alternative rejected:** a model-based classifier. The ticket asks for deterministic routing, and a classifier cannot be unit-tested for fail-closed behaviour.
- **Alternative rejected:** a regex per phrase in `SKILL.md`. It would add bytes to the file that is at its ceiling and would duplicate the grammar.
- **Alternative rejected:** treating any short text that holds none of the trigger words as prose. A synonym would silently start grooming, which is the failure the ticket forbids.

### Decision 3: The conductor gets two pointers and a net size reduction

`SKILL.md` gains one sentence in Phase 0 (run `entry-route.ts` first and obey its route) and rewrites Phase 1 step 1 (run `workspace-repos.ts discover`, exempting help only). Both point at new sections of `reference/entries.md`: **Natural-language entries** (the grammar, the clarify rules, why a mutating verb is never routed) and **Workspace resolution** (the question flow, the ask-once rule, the repository hand-off). Bytes added to `SKILL.md` are paid for by removing text that another section of the same file already states (for example the final Hard rules bullet that restates the Factory capability row, and the wording of the replaced step 1 itself), and the ceiling for `skills/delivery/SKILL.md` is lowered with `skill-size.ts raise` afterwards (it records the smaller size). No ceiling rises. `reference/entries.md` is not part of any cold-start budget or ceiling, and it is read only for non-help entries.

Doctor and init are repository-scoped (doctor checks the process directory and init bootstraps the target repository), so only help is exempt from resolution. The existing warning when the directory looks like the pack's own clone stays in step 1 and applies to the resolved repository root.

Two ordering rules live in `reference/entries.md` where the conductor already looks for them. **Routing checks** (which read a work item's type from the repository's tracker) start with "resolve the repository first", so no tracker read happens before the answer. **Workspace resolution** says that after the answer every later command, including each stage command the conductor invokes, runs with `<repoRoot>` as its working directory (`cd <repoRoot> &&` on a host that does not keep the directory between calls), and that each stage dispatch names `<repoRoot>`. The conductor keeps the answer for the session and never asks again. After `resolve` prints `repo`, the conductor runs the original arguments through entry routing and Phase 0 again, in `<repoRoot>`; the reply to the repository question goes to `resolve` with the saved `listId` and never to Phase 0. The stage skills are not changed and still read their repository from the process working directory, so a host that cannot run a stage command with `<repoRoot>` as its working directory stops with that fact and never runs the stage against the workspace folder.

### Decision 4: Helpers are exported, not copied

`next-action.ts` exports `skillRoot`, `readSkill`, `section`, `cells`, and `knownVerbs` (they are currently module-private; `knownVerbs` supplies the verb set `splitLevel` needs). `entry-route.ts` imports them, so the Phase 0 table has one parser.

## Interfaces

New files (marked new): `factory/scripts/workspace-repos.ts` (new), `factory/scripts/entry-route.ts` (new), `factory/scripts/workspace-repos.test.ts` (new), `factory/scripts/entry-route.test.ts` (new), `factory/scripts/entry-routing-contract.test.ts` (new).

- `discoverWorkspace(cwd: string): WorkspaceDiscovery` and `resolveWorkspace(cwd: string, pick?: string, listId?: string): WorkspaceResolution`, both exported from `workspace-repos.ts`. Their JSON forms are the CLI output above: `state` is `repo`, `choose`, `none`, or `stop`. CLI exit codes are 0 for `repo`, 3 for `choose` and `none`, 1 for `stop`, and 2 for usage.
- `routeEntry(text: string): EntryRoute`, exported from `entry-route.ts`. `route` is `canonical`, `natural`, `clarify`, or `prose`. `natural` and `canonical` carry `args` and `entry`; `clarify` carries `question` and `options`. The CLI exit codes are in Decision 2.
- The five helpers exported from `next-action.ts` are `skillRoot`, `readSkill`, `section`, `cells`, and `knownVerbs`.

## Documentation

`docs/reference.md` gets a short section naming both scripts, their exit codes, and the clarify behaviour. Generic files (`skills/`, `factory/reference/`) carry no host or vendor product names.

## Test seams

- **Seam A: `routeEntry` and the `entry-route.ts` CLI** (`factory/scripts/entry-route.test.ts`). Highest stable seam for the routing rules. It catches a wrong or missing mapping, a guess on ambiguity, a mutating word being routed, canonical input being altered, the table check drifting from the table, and that every routed string selects the same `selectNextAction` result as its slash command for every ledger status. It misses how the conductor model reads the instructions.
- **Seam B: `discoverWorkspace` and `resolveWorkspace` plus the `workspace-repos.ts` CLI against temporary directory trees** (`factory/scripts/workspace-repos.test.ts`). Real directories with `git init` or a `.git` marker directory or file (linked work tree layout), symbolic links, and a before and after listing proving nothing was written. It catches wrong candidate selection, depth, skip, cap, ordering, answer validation, and exit codes. It misses a real host collecting the answer.
- **Seam C: the conductor contract** (assertions in `factory/scripts/entry-routing-contract.test.ts` over `SKILL.md`, `reference/entries.md`, and the ceilings file). It catches a conductor that stops pointing at either script, ordering resolution after the work-item check, resolution being exempted for doctor, the pack-clone warning disappearing, routing checks running before resolution, the working-directory hand-off being dropped, the byte ceiling being exceeded, and a missing reference section. The existing `skill-size` and `generic-boundary` suites run unchanged in the same gate and prove the ceiling and boundary directly. It cannot prove the model obeys the pointer, which only a live session shows.

Each scenario maps to a test in one seam, and `tasks.md` lists them in the same order.

## Held-out check

The trigger, filler, and allowed-word lists were written from the spec scenarios, and `entry-route.test.ts` uses those same phrases. To test the lists against other wording, `entry-route-heldout.test.ts` holds 22 phrases written after the vocabulary was fixed. The vocabulary was not changed afterwards. Result: 10 phrases map to the right entry, 12 clarify, and none map to a wrong entry. A clarify is the safe outcome, so the misses cost the operator one extra reply and nothing else. A second set of 11 ambiguous, mutating, and off-topic phrases is never routed. The misses are listed in the change description under "What the checks do not prove".

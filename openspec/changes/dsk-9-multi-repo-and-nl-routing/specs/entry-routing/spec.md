# Spec Delta

## Purpose

Let an operator ask for a lifecycle action in plain language and reach the same canonical entry, with the same stop rules, as the matching slash command, without ever guessing a stage.

## ADDED Requirements

### Requirement: Clear plain-language requests route to the canonical entry
Entry routing SHALL map a short, single-intent, plain-language request onto the canonical arguments of the matching Phase 0 entry: `status [KEY]`, `sessions`, `help`, `doctor` (installed-runtime readiness diagnosis), `review <iid> [KEY]`, or `ship <iid>` (release readiness). The mapped string SHALL match a Phase 0 table row, so every stop rule applies as for the slash command.

#### Scenario: Status, review, and readiness diagnosis requests route to their entries
- **GIVEN** the requests "what is the status of the run", "please review merge request 740 for DSK-9", and "run the readiness diagnosis"
- **WHEN** entry routing classifies each
- **THEN** it routes them to `status`, `review 740 DSK-9`, and `doctor`, and each routed string matches the Phase 0 row of the same entry

#### Scenario: A level word is carried through
- **GIVEN** the requests "max please review 740" and "min what is the status"
- **WHEN** entry routing classifies each
- **THEN** they route to `max review 740` and `min status`, so the operator's level reaches the canonical entry

#### Scenario: Punctuation and letter case do not hide a key
- **GIVEN** the requests "what is the status of DSK-9?", "please execute dsk-9", and "close DSK-9."
- **WHEN** entry routing classifies each
- **THEN** the first routes to `status DSK-9`, the second clarifies with `execute DSK-9` as the command to type, and the third clarifies that plain language cannot start that step

#### Scenario: A level word after the verb is honoured and two levels clarify
- **GIVEN** the requests "please review max 740" and "max min review 740"
- **WHEN** entry routing classifies each
- **THEN** the first routes to `max review 740` and the second clarifies with the message "Name one delivery level, not two.", without throwing

#### Scenario: Offered options keep the level
- **GIVEN** the requests "max check DSK-9" and "max please execute DSK-9"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification and every one of its options starts with `max`

#### Scenario: Merge request wording is not a mutating word
- **GIVEN** the requests "status of merge request 740" and "is merge request 740 ready"
- **WHEN** entry routing classifies each
- **THEN** the first returns a clarification because a status request takes a key rather than a number, and the second routes to `ship 740`

#### Scenario: Release readiness of a change number routes to ship
- **GIVEN** the requests "is MR !740 ready to ship" and "release readiness for change 740"
- **WHEN** entry routing classifies each
- **THEN** both route to `ship 740`

#### Scenario: A routed request selects the same next action as its slash command
- **GIVEN** a plain-language request and the slash command it maps to
- **WHEN** next-action selection runs on the routed string and on the slash command for the same ledger status
- **THEN** both produce an identical result for every ledger status in the next-step table

### Requirement: Ambiguous or incomplete requests fail closed with one question
Entry routing SHALL route nothing and SHALL return one clarification question, with the canonical commands that could apply, when a short request names two intents, lacks or carries the wrong key or number, holds an unknown word, or could mean either kind of readiness. It SHALL also clarify, never treat as prose, a short request that names no intent but holds a key or number or is a question.

#### Scenario: A request without its change number is not guessed
- **GIVEN** the requests "review it" and "can we ship"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification that asks for the change number and routes nothing

#### Scenario: Two intents or two numbers are not guessed
- **GIVEN** the requests "review 740 and ship it" and "review 740 and 741"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification that names the competing readings and routes nothing

#### Scenario: A synonym the vocabulary lacks is asked about, not sent to grooming
- **GIVEN** the requests "check DSK-9", "resume DSK-9", "any updates on 740", and "how is it going?"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification whose options are the canonical commands that could apply, such as `DSK-9` and `status DSK-9` for a key, `review 740` and `ship 740` for a number, and `status` and `help` for the question, and none routes

#### Scenario: Unknown words and readiness without a target are not guessed
- **GIVEN** the requests "review the checkout flow" and "check readiness"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification and routes nothing, and the first offers starting from an idea as an alternative

### Requirement: Plain language never starts a mutating stage
Entry routing SHALL NOT map plain language onto a mutating stage entry. A short request whose first word, after politeness words, is a stage or merge verb SHALL return a clarification. It SHALL give the exact slash command to type when the verb and its key or number form a Phase 0 entry, and otherwise say that plain language cannot start that step. A stage word that is not first SHALL NOT be read as a request.

#### Scenario: A request to build a ticket asks for the slash command
- **GIVEN** the requests "please execute DSK-9" and "draft DSK-9 for me"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification that names the exact command to type and routes nothing

#### Scenario: A merge or close request is never routed or given a command
- **GIVEN** the requests "merge 740" and "close DSK-9"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification that says plain language cannot start that step, names no invented command, and routes nothing

#### Scenario: Stage verbs that cannot start an idea clarify even without a target
- **GIVEN** the requests "merge it", "land the change", and "close the ticket"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification and none is reported as prose

#### Scenario: A status question that mentions a stage word is not a stage request
- **GIVEN** the requests "is the draft for DSK-9 done" and "did the build for 740 pass"
- **WHEN** entry routing classifies each
- **THEN** each returns a clarification and routes nothing, the first offers `DSK-9` and `status DSK-9`, the second offers `review 740` and `ship 740`, and neither offers a draft or execute command

### Requirement: Canonical input and ordinary prose pass through unchanged
Entry routing SHALL pass input that already matches a Phase 0 row through unchanged, and SHALL pass long or multi-line prose, and short prose that names no lifecycle intent, through to the existing prose handling without a clarification.

#### Scenario: Clarification options are commands, not numbered choices
- **GIVEN** any clarification
- **WHEN** its options are read
- **THEN** each option is a canonical command or `groom <text>`, and no option is a bare number

#### Scenario: Slash-style arguments and prose are untouched
- **GIVEN** the arguments "review 740", "DSK-9", an empty argument, a pasted multi-line epic, and the short idea "add dark mode to the settings page"
- **WHEN** entry routing classifies each
- **THEN** the first three report a canonical entry with their arguments unchanged, and the last two report prose with no question

#### Scenario: Example literals in the entry table never make text canonical
- **GIVEN** the entry table's example values `ABC-1234` and `740` and the request "please review merge request 740 for DSK-9"
- **WHEN** entry routing classifies the request
- **THEN** it routes by the grammar to `review 740 DSK-9` and is not reported as canonical

### Requirement: The conductor stays within its size ceiling and generic boundary
The delivery conductor instructions SHALL name entry routing and its clarification rule without exceeding the recorded size ceiling for the conductor file, SHALL keep the grammar and question formats in the entry reference and factory scripts, and SHALL contain no host or vendor product names.

#### Scenario: The conductor points at routing and stays within its ceiling
- **GIVEN** the conductor instructions, the entry reference, and the recorded ceilings
- **WHEN** the size and generic-boundary checks run
- **THEN** both pass, the conductor instructions name entry routing, and the entry reference documents the natural-language entries

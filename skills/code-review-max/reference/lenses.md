# Review lenses

Every review-lens and focused-pass subagent reads this file with its brief. It holds each lens's checks, the candidate format, and the report contract.

## The four lenses

1. **Correctness and security**
   - Trace changed control and data flow.
   - Check boundary validation, authentication and authorization, secrets,
     injection, unsafe defaults, and contract compatibility.
   - When a diff touches cryptography, TLS, PKI, or KMS:
     - Check algorithm agility: flag a newly hardcoded classical-only algorithm
       where negotiation or a versioned envelope applies.
     - Check fixed key, signature, and ciphertext size caps: PQC keys,
       signatures, and ciphertexts are much larger than classical ECC or RSA.
       Flag DB columns, header limits, and wire-format size fields that assume
       classical sizes.
     - Check long-lived confidentiality migration paths: data encrypted today
       must remain confidential through the PQC transition. Flag a missing
       key-rotation or re-encryption path for long-lived ciphertext.
   - Apply the crypto checks only to diffs that touch cryptographic code or
     configuration. Do not raise speculative findings on non-crypto diffs.
2. **Tests and specification**
   - Map every acceptance criterion and changed behaviour to an executed test.
   - Check that tests would fail on the likely incorrect implementations.
   - Look for skipped, deleted, weakened, tautological, or implementation-coupled
     tests.
3. **Reliability and operations**
   - Check failure paths, retries, idempotency, partial completion, concurrency,
     resource cleanup, migrations, rollout compatibility, observability, and
     rollback.
4. **Repository standards and blast radius**
   - Apply the repository's actual rules.
   - Trace callers and consumers outside the diff.
   - For each non-trivial blast-radius claim, name the one fact the change is
     safe because of, and grade it on the confidence ladder: 1 `asserted`
     (prose only), 2 `grep-static` (search or type inference only), 3
     `unit-tested`, 4 `integration-tested`, 5 `reproduced-live`. Cite the
     evidence for the rung.
   - Look where grep stops: dynamic dispatch, reflection or metaprogramming,
     string-keyed registries or dependency injection, config, environment, and
     route tables, serialization and wire contracts, SQL and migrations, and
     cross-repo or external callers.
   - A safety fact that rests only on rung 1 or 2, or on an unchecked blind
     spot, is not a finding. Send it as a needs-validation candidate, as
     `reference/needs-validation.md` says. Never assign it a severity.
   - Check types, browser/server boundaries, generated artifacts, configuration,
     CI selection, and dependency changes.
   - Check whether the diff adds a dependency, abstraction, wrapper, option,
     conversion, configuration knob, or duplicated capability when an existing
     repository or platform capability already satisfies the requirement.
     Report it only when the extra machinery has a concrete cost such as a
     larger public surface, additional failure path, duplicated logic, or
     operational burden. Never trade away validation, security, accessibility,
     data-loss protection, required error handling, or accepted boundary
     behaviour merely to reduce code.

## Text for people

Every sentence that a person reads (findings, questions, summaries) follows the pack's Simplified Technical English rules, adapted from ASD-STE100:
- Write one topic in each sentence. Keep an instruction to 20 words or fewer and any other sentence to 25 or fewer. Use a list instead of a long sentence.
- Write each instruction as a command. Write one instruction in each sentence.
- Use the active voice and simple tenses: present, past, and future. Do not use verb forms that end in -ing.
- Use one term for one thing. Put technical names, file paths, and commands in backticks.
- Do not use contractions, phrasal verbs such as "carry out" or "set up", or "and/or".
- Keep "the" and "a". Do not remove words to make a sentence shorter.

## Candidate format

Each candidate finding must contain:

- Severity: `Critical`, `High`, `Medium`, or `Low`, by the Severity rules in the brief.
- `path:line` at the head SHA.
- The concrete bad behaviour.
- A reproducible input, sequence, or failure condition.
- Evidence from code, a test, or a command.
- The smallest reasonable fix direction.
- Which requirement or repository rule it violates.

Return `NO FINDINGS` when there are none. Do not include praise, style
preferences, or speculative future requirements.

## Report contract

Every lens report ends with the line `Examined files:` followed by one
`- <path>` line per file, or `Examined files: none`. A `NO FINDINGS` report
carries it too. A path is copied exactly as the brief's changed-path list
writes it. A file counts as examined only when the lens read the changed lines
in the pinned diff or the file at the head. For a deleted file, which has no
head copy, that means reading its removed lines in the pinned diff. Naming a
path from the brief or a diff header is not reading. A lens never lists a
binary file.

# Proposal

## Why

`factory/scripts/diff-scan.ts`, `factory/scripts/review-fanout.ts`,
`factory/scripts/ticket-feasibility.ts`, `factory/scripts/fast-dispatch.ts`,
and `factory/scripts/shadow-route.ts` classify auth, data, contract, config,
and infra changes as sensitive, but miss cryptography, TLS, PKI, X.509, KMS,
and post-quantum primitives outside auth-named paths. The December 2026
post-quantum cryptography joint statement highlights accelerating migration to
NIST PQC standards, making crypto-agility and cryptographic surface detection
critical.

## What Changes

- A dedicated `crypto` surface joins the existing surfaces in `diff-scan.ts`,
  with path rules for cryptography, TLS, SSL, PKI, X.509, certificates, KMS,
  cipher, keygen, and key-exchange directories and file extensions (.pem, .crt,
  .key, .p12, .jks, .keystore, .truststore), and line rules for cryptographic
  APIs, algorithms (RSA, ECDSA, ECDH, Ed25519, ML-KEM, ML-DSA, SLH-DSA, and
  other PQC primitives), and TLS cipher suites.
- `review-fanout.ts` treats `crypto` as a sensitive surface, forcing full
  review and all readiness lenses when a diff marks it.
- `ticket-feasibility.ts` adds patterns for cryptography, TLS, PKI, X.509,
  KMS, cipher, encryption, key exchange, and post-quantum, returning
  `needs_human` at `high` complexity unless an approach confirmation is
  recorded.
- `fast-dispatch.ts` adds `crypto` to `FAST_SAFETY_FLOORS` so fast-tier
  dispatch is blocked on the crypto safety floor.
- `shadow-route.ts` adds `crypto` to `ALWAYS_FRONTIER_DOMAINS` so tasks in
  the crypto domain are always routed to the frontier model.
- `task-profile.ts` adds `crypto` to the domains enum.
- `feasibility-analyst.md` adds cryptography, TLS, PKI, X.509, KMS, cipher,
  encryption, key exchange, and post-quantum to the escalation rules.
- `skills/code-review-max/reference/lenses.md` adds targeted checks for
  algorithm agility, fixed cryptographic size caps, and long-lived
  confidentiality migration paths to Lens 1, scoped to crypto-touching diffs.
- `skills/delivery/workflows/release-readiness.md` adds a Crypto surface row
  to Step 2 and targeted checks to the Security and Compatibility lenses in
  Step 3.

## Capabilities

### Modified Capabilities

- `diff-surface-scan`: adds the `crypto` surface with dedicated path and line
  rules for cryptography, TLS, PKI, KMS, ciphers, and PQC primitives.
- `cost-efficient-routing`: adds `crypto` to safety floors and always-frontier
  domains so cryptographic work stays on the frontier model.

## Impact

`factory/scripts/diff-scan.ts`, `factory/scripts/review-fanout.ts`,
`factory/scripts/ticket-feasibility.ts`, `factory/scripts/fast-dispatch.ts`,
`factory/scripts/shadow-route.ts`, `factory/scripts/task-profile.ts`,
`factory/agents/feasibility-analyst.md`,
`skills/code-review-max/reference/lenses.md`,
`skills/delivery/workflows/release-readiness.md`,
`factory/reference/model-evaluation.md`, `factory/reference/fast-models.md`,
`skills/delivery/reference/orchestration.md`, `README.md`, and their tests.

# Design

## Option A — Dedicated crypto surface and safety floor (operator-approved)

### How it works

Add `"crypto"` as a first-class surface in `SURFACES` between `"auth"` and
`"infra"`. Path rules match directories and file extensions associated with
cryptographic code (crypto, tls, ssl, pki, x509, certs, kms, cipher, keygen,
key-exchange, key-management; .pem, .crt, .cer, .key, .p12, .pfx, .jks,
.keystore, .truststore). Line rules match Node.js, Python, and Java
cryptographic APIs and named algorithms including PQC (ML-KEM, ML-DSA,
SLH-DSA, Kyber, Dilithium, SPHINCS+, FALCON, etc.) and cipher-suite tokens.

The `crypto` surface is added to `SENSITIVE_SURFACES` in `review-fanout.ts`
and the `surfaces` enum in `ReviewFanoutInput`, so any diff touching crypto
forces full review and all readiness lenses.

`ticket-feasibility.ts` gains patterns for cryptography, TLS, PKI, X.509,
KMS, cipher, encryption, key exchange, and post-quantum, escalating to
`needs_human` at `high` complexity.

`fast-dispatch.ts` adds `crypto` to `FAST_SAFETY_FLOORS` and
`shadow-route.ts` adds `crypto` to `ALWAYS_FRONTIER_DOMAINS`, blocking
fast-tier dispatch and ensuring frontier-model routing for crypto tasks.
`task-profile.ts` adds `crypto` to the domains enum.

`feasibility-analyst.md` lists the new sensitive terms in its skip and
escalation rules.

Lens 1 (Correctness and security) in `lenses.md` gains targeted crypto checks:
algorithm agility, fixed cryptographic size caps (PQC keys and signatures are
much larger than classical), and long-lived confidentiality migration paths.
These checks fire only when a diff touches cryptographic code.

Release readiness Step 2 gains a Crypto surface row and Step 3 gains targeted
Security and Compatibility checks for cryptographic size assumptions and
migration paths.

### Pros

- Dedicated surface gives precise control without inflating auth surface.
- PQC-specific checks catch real migration risks early.
- Scoped checks avoid false positives on non-crypto code.

### Cons

- More regex patterns to maintain.

### Risks and consequences

- False positives: mitigated by anchoring patterns on crypto-specific API names
  and algorithm identifiers rather than generic terms like "key" or "hash".

## Rejected alternatives

### Extend the auth surface

Rejected because auth and crypto are distinct concerns: a TLS configuration
change is not an authentication change, and conflating them would mask the
crypto signal in auth noise.

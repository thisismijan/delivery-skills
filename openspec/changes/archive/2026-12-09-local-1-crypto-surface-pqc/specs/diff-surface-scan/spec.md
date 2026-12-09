# diff-surface-scan — crypto surface delta

## Purpose

Extends the diff-surface-scan capability with a dedicated `crypto` surface
that marks diffs touching cryptography, TLS, PKI, X.509, KMS, ciphers, and
post-quantum primitives.

## ADDED Requirements

### Requirement: The scan marks a crypto surface from paths and changed lines

The diff scan SHALL mark a Crypto surface from changed paths under
cryptography, TLS, SSL, PKI, X.509, certificates, KMS, cipher, keygen, or
key-exchange directories, and from files with cryptographic extensions (.pem,
.crt, .cer, .key, .p12, .pfx, .jks, .keystore, .truststore). It SHALL also
mark Crypto from added or removed lines that reference cryptographic APIs,
algorithms (including PQC: ML-KEM, ML-DSA, SLH-DSA), or TLS cipher suites.

#### Scenario: A file under a crypto directory marks Crypto
- **WHEN** the diff adds a file under `src/crypto/`
- **THEN** the scan marks Crypto with that path as evidence

#### Scenario: A PEM file marks Crypto
- **WHEN** the diff changes a `.pem` file
- **THEN** the scan marks Crypto

#### Scenario: A KMS path marks Crypto
- **WHEN** the diff changes a file under `lib/kms/`
- **THEN** the scan marks Crypto

#### Scenario: A cryptographic API call marks Crypto
- **WHEN** an added line contains `createCipheriv`, `SSLContext`,
  `KeyPairGenerator`, or a named algorithm like `ML_KEM`
- **THEN** the scan marks Crypto for that path

#### Scenario: A casual use of key or hash does not mark Crypto
- **WHEN** an added line uses `key` as a variable name or `Map` as a hash map
- **THEN** the scan does not mark Crypto

### Requirement: Crypto forces full review and readiness lenses

The `crypto` surface SHALL be a sensitive surface in `review-fanout.ts`. Any
diff marking `crypto` SHALL receive a full review with all four lenses and
all readiness lenses.

#### Scenario: A crypto diff forces full review
- **WHEN** a diff marks the crypto surface
- **THEN** `planReviewFanout` returns mode `full` with all lenses
- **AND** `planReadinessFanout` returns mode `full` with all lenses

### Requirement: Crypto blocks fast-tier dispatch

The `crypto` safety floor in `fast-dispatch.ts` SHALL block fast-tier dispatch
for tasks in the crypto domain, and `shadow-route.ts` SHALL route crypto tasks
to the frontier model.

#### Scenario: A crypto task is blocked from fast dispatch
- **GIVEN** a task profile with `domains: ["crypto"]`
- **WHEN** `namedSafetyFloor` is called
- **THEN** it returns `"crypto"`
- **AND** `evaluateFastDispatch` returns `allowed: false`

### Requirement: Crypto tickets escalate to needs_human

`ticket-feasibility.ts` SHALL return `needs_human` at `high` complexity for
tickets naming cryptography, TLS, PKI, X.509, KMS, cipher, encryption, key
exchange, or post-quantum in What to build or Acceptance criteria, unless an
approach confirmation is recorded.

#### Scenario: A ticket naming TLS escalates
- **WHEN** What to build says "Configure TLS for the endpoint"
- **THEN** `inspectTicketFeasibility` returns `needs_human` at `high` complexity

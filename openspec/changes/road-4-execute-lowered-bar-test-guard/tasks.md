## 1. Tests

- [x] 1.1 Prove Deleting existing assertions in a Java, Python, Go, or TypeScript test file fails closed.
- [x] 1.2 Prove Refactoring a test that replaces assertions in place passes.
- [x] 1.3 Prove Pre-approved exemption in spec design allows an intentional test removal.
- [x] 1.4 Prove Implementer self-exempting in `design.md` during build is refused.

## 2. Implementation

- [x] 2.1 Expand multi-language assertion-removal detection in `factory/scripts/diff-scan.ts`.
- [x] 2.2 Implement `factory/scripts/bar-guard.ts` with spec-baseline exemption checking and structured JSON reporting.
- [x] 2.3 Wire `bar-guard.ts` into `skills/execute/SKILL.md` (Step 9), `skills/execute/reference/execution-edge-cases.md`, and trajectory/workflow contract tests.

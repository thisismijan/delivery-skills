# OpenSpec spec-tool provider

Selected with `./install.sh --skills-dir <path> --provider openspec`.

File-based plans, tasks, and evidence stay in the generic core. Archiving a
completed change (`/openspec-archive`) runs natively via the built-in
pure-TypeScript `factory/scripts/spec-archive.ts` script with zero external
`openspec` CLI prerequisite, while remaining 100% compatible with existing
`openspec/` layouts.

This optional provider covers an external `openspec` CLI when installed on
`PATH`. Generic install does not assume the CLI is present; Doctor reports live
CLI readiness if you also use external CLI commands. This overlay does not
advertise forge or tracker capabilities.

The **target** repository needs its own `openspec/` tree when draft authors a
change. Archive only after a human merges. The bundled
`skills/openspec-archive` skill must not run as a substitute during execute.

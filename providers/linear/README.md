# Linear tracker provider

Selected with `./install.sh --skills-dir <path> --provider linear`.

This package advertises `tracker.item` using the declarative `provider.json` v2
contract. It does not provide forge or review. Pair it with a forge provider
such as GitHub or GitLab:

```bash
./install.sh --skills-dir <path> --provider github --provider linear
```

Setup installs `linear-tracker` into `${DELIVERY_BIN_DIR:-$HOME/.local/bin}`.
Add that directory to `PATH`. Installing the package does not infer Linear from
credentials or issue keys.

## Protocol

`linear-tracker` takes `list`, `read`, `create`, `link`, `note`, `statuses`, or
`transition` and a version-1 JSON envelope on stdin. It talks to Linear's
GraphQL API (`https://api.linear.app/graphql`) over HTTPS with zero third-party
dependencies.

- `create`, `link`, `note`, and `transition` require `approved: true`, or
  `dryRun: true` (which returns a schema-valid preview with zero HTTP
  mutations).
- `delete`, `close`, `cancel`, `archive`, and arbitrary mutation operations are
  refused immediately without contacting the Linear API.
- `statuses` reads the team's active `workflowStates` ordered by stage type and
  position (excluding `canceled`) for `board-status.ts propose`.
- `transition` advances workflow states forward only and refuses backward moves
  or moves to `canceled`.
- `create` embeds an audit marker and reuses an existing issue with the same
  audit id when content matches, refusing conflicting replays.
- `note` keeps one tagged comment per audit id (`delivery-audit-id:`).
- `link` manages `blocks` issue relations between approved issue identifiers.

## Configuration

Machine-wide, in the environment:

- `LINEAR_API_KEY`, or
- `LINEAR_TOKEN_FILE` pointing to a file containing the API key, or
- `~/linear-token` (dedicated file, `chmod 600`; legacy `~/token` is never read)

Doctor and installer probe presence without ever printing secret values.

Per repository, recorded in `.delivery/work-items.json` by `/delivery init`:

- Required: `team` (Linear team key, e.g. `--setting team=ENG`)
- Optional: `project`, `cycle`, `assignee`

```bash
bun "<skills-dir>/_factory/scripts/doctor.ts"
bun "<skills-dir>/_factory/scripts/delivery-init.ts" --work-items linear --setting team=ENG
```

Changing a recorded setting requires `--replace`.

## Session tools

If the host exposes Linear MCP session tools, `/delivery doctor` records them
using the Linear catalogue in `factory/scripts/mcp-catalogues.ts`. Destructive,
close, archive, cancel, and unrestricted `update_issue` tools are explicitly
forbidden. Board state moves run only through `linear-tracker` and
`board-status.ts`.
